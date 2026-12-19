/**
 * Reading a witness's on-chain registration, and the POA exit-halt clock that
 * governs when its consensus bond can be unstaked.
 *
 * ## Why this exists
 *
 * A consensus bond CANNOT be unstaked while the witness is still electable.
 * `TxConsensusUnstake.ExecuteTx` checks `PoaExitHaltActive` BEFORE the 5-epoch
 * maturity, and holds the bond while EITHER is true:
 *
 *   - the witness is announced, `witness.enabled: true` and fresh; or
 *   - there has been ANY announcement in the last `PoaExitHaltBlocks` —
 *     **including the one that sets `enabled: false`**.
 *
 * So disabling is necessary but not sufficient: the node has to go
 * announcement-SILENT for a full window. That second rule is the one that
 * surprises people, and it is why `silentUntil` below counts from the last
 * announcement rather than from the moment the toggle is flipped.
 */

import { GQL_PROXY_VSC, gqlUpstreamHeaders, currentGqlUrl, vscNetworkId } from '../../../client';

/** Witness registration as the node reports it. */
export type WitnessState = {
	account: string;
	/** `true` while the witness can still be elected. Null when the account
	 *  has never announced — it is not a witness at all. */
	enabled: boolean | null;
	/** Hive block height of the registration or its last update, i.e. the most
	 *  recent announcement. The exit-halt's silence window counts from here. */
	height: number | null;
	/** False when the account has no witness registration at all. */
	registered: boolean;
};

/**
 * `PoaExitHaltBlocks` — how long the chain must see NO announcement from a
 * witness before its bond is released. Mainnet 86,400 blocks ≈ 3 days at
 * Hive's 3s blocks; testnet 7,200 ≈ 6 hours.
 *
 * Mirrors the node's own constant. It is not exposed over GraphQL, so it is
 * duplicated here; if consensus ever changes it this is the line to update,
 * and the only cost of being stale is that the estimate below is off.
 */
export const POA_EXIT_HALT_BLOCKS = 86_400;
export const POA_EXIT_HALT_BLOCKS_TESTNET = 7_200;

/** Hive's block interval, for turning a block count into wall-clock time. */
const HIVE_BLOCK_SECONDS = 3;

export function poaExitHaltBlocks(): number {
	return vscNetworkId === 'vsc-testnet' ? POA_EXIT_HALT_BLOCKS_TESTNET : POA_EXIT_HALT_BLOCKS;
}

/** The silence window as wall-clock milliseconds. */
export function poaExitHaltMs(): number {
	return poaExitHaltBlocks() * HIVE_BLOCK_SECONDS * 1000;
}

async function vscQuery<T>(query: string, variables: Record<string, unknown>): Promise<T | null> {
	try {
		const res = await fetch(GQL_PROXY_VSC, {
			method: 'POST',
			headers: gqlUpstreamHeaders(currentGqlUrl),
			body: JSON.stringify({ query, variables })
		});
		if (!res.ok) {
			console.error(`VSC query HTTP ${res.status}`);
			return null;
		}
		const json = await res.json();
		if (json.errors?.length) {
			console.error('VSC query errors:', json.errors);
			return null;
		}
		return (json.data ?? null) as T | null;
	} catch (err) {
		console.error('VSC query failed', err);
		return null;
	}
}

/**
 * Read `account`'s witness registration.
 *
 * Returns null when the read itself FAILED, which the caller must not confuse
 * with "not a witness": every gate built on this fails CLOSED, matching the
 * node, because treating an unreadable registry as "not electable" would offer
 * an unstake the chain goes on to refuse.
 */
export async function fetchWitnessState(account: string): Promise<WitnessState | null> {
	if (!account) return null;
	const first = await readWitness(account);
	if (first !== undefined) return first;
	return notRegisteredFallback(account);
}

type WitnessRow = { account: string | null; enabled: boolean | null; height: number | null } | null;

/** One `getWitness` read: the state, or undefined when the read failed. */
async function readWitness(account: string): Promise<WitnessState | undefined> {
	const data = await vscQuery<{ getWitness: WitnessRow }>(
		`query WitnessState($account: String!) {
			getWitness(account: $account) {
				account
				enabled
				height
			}
		}`,
		{ account }
	);
	if (!data) return undefined;
	const w = data.getWitness;
	if (!w) return { account, enabled: null, height: null, registered: false };
	return {
		account,
		enabled: w.enabled ?? null,
		height: w.height != null ? Number(w.height) : null,
		registered: true
	};
}

/**
 * The node answers `getWitness` for an account that never announced with an
 * error, not null: the lookup returns Mongo's "no documents" and the GraphQL
 * error filter turns that into "internal error" (go-vsc-node witnesses.go
 * GetWitnessAtHeight, gql/errors.go). Read alone, that looks like an outage.
 *
 * So a failed read is checked against the same collection: `witnessNodes` (every
 * account that announced in the last 86,400 blocks). If that answers and the
 * account is not in it, `getWitness` is asked once more. "No document" is the
 * same answer every time, an outage that breaks one read of a collection and not
 * the read beside it is not, so a second failure is read as "never announced".
 * That is safe for the unstake gate too: the node only holds a bond for an
 * account with a POA seat (common_types IsPoaExitHalted), a seat comes from an
 * election, and only an announced witness, which always has a record, is a
 * candidate. Anything else stays a failed read (null), which fails closed.
 */
async function notRegisteredFallback(account: string): Promise<WitnessState | null> {
	const head = await fetchHeadHeight();
	if (head == null) return null;
	const data = await vscQuery<{ witnessNodes: { account: string }[] | null }>(
		`query RecentWitnesses($height: Uint64!) { witnessNodes(height: $height) { account } }`,
		{ height: head }
	);
	if (!data?.witnessNodes) return null;
	if (data.witnessNodes.some((w) => w.account === account)) return null;
	const again = await readWitness(account);
	if (again !== undefined) return again;
	return { account, enabled: null, height: null, registered: false };
}

/** The chain's current head height, for measuring the silence window. */
export async function fetchHeadHeight(): Promise<number | null> {
	const data = await vscQuery<{ localNodeInfo: { last_processed_block: number | null } | null }>(
		`query NodeHeadHeight { localNodeInfo { last_processed_block } }`,
		{}
	);
	const h = data?.localNodeInfo?.last_processed_block;
	return h == null ? null : Number(h);
}

export type ExitHaltEstimate = {
	/** Blocks still to pass before the silence window has elapsed. 0 once it
	 *  has. Null when head or announce height is unknown. */
	blocksRemaining: number | null;
	/** Earliest wall-clock time the window can elapse, assuming the node makes
	 *  no further announcement from now on. */
	silentUntil: Date | null;
	/** True once the account has been announcement-silent for a full window. */
	windowElapsed: boolean;
};

/**
 * How much longer the witness must stay silent.
 *
 * This is an ESTIMATE and deliberately framed as the earliest possible date.
 * The real release is `max(ExitHeight + window, lastAnnounce + window)` and
 * `ExitHeight` is only stamped at the first election the seat is absent from —
 * an election that has not happened yet at the moment the toggle is flipped,
 * and whose height no GraphQL field exposes. So the number here can only ever
 * be a floor: the bond is never released BEFORE it, and may be released after.
 */
export function estimateExitHalt(
	witness: Pick<WitnessState, 'height'> | null,
	head: number | null
): ExitHaltEstimate {
	const announce = witness?.height ?? null;
	if (announce == null || head == null) {
		return { blocksRemaining: null, silentUntil: null, windowElapsed: false };
	}
	const window = poaExitHaltBlocks();
	const release = announce + window;
	const remaining = Math.max(0, release - head);
	return {
		blocksRemaining: remaining,
		silentUntil: new Date(Date.now() + remaining * HIVE_BLOCK_SECONDS * 1000),
		windowElapsed: remaining === 0
	};
}

/**
 * Can this account's consensus bond be unstaked right now?
 *
 * Fails closed on an unreadable registry, as the node does.
 */
export function unstakeBlockedReason(
	witness: WitnessState | null,
	halt: ExitHaltEstimate
): string | null {
	if (!witness) {
		return "Couldn't read your witness registration, so the unstake can't be checked up front. It may be refused on chain.";
	}
	// Never announced: no seat, no halt — the ordinary 5-epoch maturity applies.
	if (!witness.registered) return null;
	if (witness.enabled !== false) {
		return 'Your witness is still enabled, so your seat is an electable committee candidate and the chain will refuse the unstake. Disable it first.';
	}
	if (!halt.windowElapsed) {
		return 'Your witness is disabled, but the node has announced too recently. The chain holds the bond until it has seen no announcement from you for a full exit-halt window.';
	}
	return null;
}
