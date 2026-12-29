/**
 * The rows for deposits and swaps paid from Ethereum, with where each one is.
 *
 * ## The hole this fills
 *
 * Between signing on Ethereum and the credit landing on Magi — about half an
 * hour — the transaction list showed NOTHING. Not the Ethereum transaction,
 * not the swap it paid for ([[altera-evm-swap-deposit-invisible]]). People
 * read an empty list as a failure and sent it again; one wallet sent 24
 * USDC→HIVE swaps in a day that way, each copy losing the proving fee.
 *
 * These rows cover exactly that window, and keep covering it afterwards when
 * nothing else does: a swap whose payout went to Hive leaves the sender's Magi
 * account untouched, so no node query finds it for them.
 *
 * ## Where a row comes from
 *
 * 1. `pendingEvmDeposits` — what THIS browser sent. Instant, and the only
 *    source that can say "no deposit yet" (the wallet is still signing).
 * 2. A log scan by sender, for a connected EVM wallet: its deposits, including
 *    ones sent from another device.
 * 3. A log scan of the window, for a Hive account: deposits whose instruction
 *    names it. `recipient` is not an indexed topic, so this reads the window
 *    and decodes it — the contracts see tens of deposits a day, so the window
 *    is small, not the filter.
 *
 * All three are merged by `(block, tx index, log position)`: one Ethereum
 * deposit is one row, whoever found it.
 *
 * ## Cost
 *
 * The page's poll budget is already spent ([[altera-transactions-polling-cost]]),
 * so: the SCANS run on their own slow interval (once a mount, then every
 * `SCAN_EVERY_MS`), a row that is FINAL is never fetched again and is cached in
 * localStorage, and the per-row status refresh only runs for rows that can
 * still change.
 */
import { browser } from '$app/environment';
import { derived, get, writable } from 'svelte/store';
import {
	ETH_RECEIVER_SCAN_BLOCKS,
	ETH_SENDER_SCAN_BLOCKS,
	EVM_DEPOSIT_ETA_MINUTES
} from '$lib/constants';
import {
	CROSSCHAIN_STATUS_ENABLED,
	completeSighting,
	fetchBridgeLogs,
	fetchBlockTimeMs,
	fetchEthSide,
	fetchFinalizedBlock,
	fetchHeadBlock,
	findMapForDeposit,
	scanDepositLogs,
	sightingFromLog,
	sightingsFromReceipt,
	type DepositSighting
} from '$lib/magiTransactions/eth/crosschainDiscovery';
import {
	deriveState,
	isFinalState,
	logsForDeposit,
	payoutOf,
	type CrosschainState,
	type EthSide,
	type LedgerActionLike
} from '$lib/magiTransactions/eth/crosschainStatus';
import {
	pendingEvmDeposits,
	type PendingEvmDeposit
} from '$lib/magiTransactions/eth/pendingDeposits';

/** One Ethereum-paid deposit or swap, and where it is. */
export type CrosschainRow = {
	/** `block:txIndex:logPos` once it is on chain, `local:<hash>` before. */
	key: string;
	txHash: string;
	blockNumber: number | null;
	txIndex: number | null;
	logPos: number | null;
	/** The Ethereum address that paid. Never a Magi account: the row's `From`
	 *  is empty and this belongs in the detail view. */
	sender: string;
	/** What was paid in: 'eth' | 'usdc'. */
	asset: string;
	/** Smallest units of `asset`. */
	amount: bigint;
	/** The Magi (or Hive) account it credits or pays out to. */
	receiver: string;
	kind: 'credit' | 'swap';
	assetOut?: string;
	minOut?: bigint;
	destChain?: string;
	state: CrosschainState;
	slow: boolean;
	reason?: string;
	mapTxId?: string;
	payout?: LedgerActionLike | null;
	/** Epoch ms, for sorting beside the other rows. */
	timestampMs: number;
};

export const crosschainStore = writable<CrosschainRow[]>([]);

/** The rows that can still change on their own. */
export const crosschainPending = derived(crosschainStore, (rows) =>
	rows.filter((r) => !isFinalState(r.state))
);

/** How often the log scans run. The per-row status refresh is far cheaper and
 *  runs on the page's own tick. */
export const SCAN_EVERY_MS = 5 * 60 * 1000;
/** How often one row's status is refreshed, at most. */
export const ROW_REFRESH_MS = 20 * 1000;

/** v2: v1 rows were dated by when the scan ran, not by their block. */
const FINAL_CACHE_KEY = 'altera-crosschain-final-v2';

type CachedRow = Omit<CrosschainRow, 'amount' | 'minOut'> & {
	amount: string;
	minOut?: string;
};

function toCache(row: CrosschainRow): CachedRow {
	return { ...row, amount: row.amount.toString(), minOut: row.minOut?.toString() };
}

function fromCache(row: CachedRow): CrosschainRow | null {
	try {
		return {
			...row,
			amount: BigInt(row.amount ?? '0'),
			minOut: row.minOut != null ? BigInt(row.minOut) : undefined
		};
	} catch {
		return null;
	}
}

/** Final rows survive a reload, so history never rescans Ethereum for them. */
export function readFinalCache(): CrosschainRow[] {
	if (!browser) return [];
	try {
		const raw = localStorage.getItem(FINAL_CACHE_KEY);
		const parsed: unknown = raw ? JSON.parse(raw) : [];
		if (!Array.isArray(parsed)) return [];
		return parsed.map((r) => fromCache(r as CachedRow)).filter((r): r is CrosschainRow => !!r);
	} catch {
		return [];
	}
}

function writeFinalCache(rows: CrosschainRow[]) {
	if (!browser) return;
	try {
		const final = rows.filter((r) => isFinalState(r.state)).slice(0, 200);
		localStorage.setItem(FINAL_CACHE_KEY, JSON.stringify(final.map(toCache)));
	} catch {
		/* private window or quota: the cache is an optimisation */
	}
}

/** The key one Ethereum deposit is known by, wherever it was found. */
export function rowKey(d: {
	blockNumber?: number | null;
	txIndex?: number | null;
	logPos?: number | null;
	txHash?: string;
}): string {
	if (d.blockNumber == null) return `local:${(d.txHash ?? '').toLowerCase()}`;
	return `${d.blockNumber}:${d.txIndex ?? 0}:${d.logPos ?? 0}`;
}

/** A row for something this browser sent but Ethereum has not confirmed. */
export function rowFromPending(entry: PendingEvmDeposit): CrosschainRow {
	return {
		key: `local:${entry.txHash.toLowerCase()}`,
		txHash: entry.txHash,
		blockNumber: null,
		txIndex: null,
		logPos: null,
		sender: entry.wallet,
		asset: entry.asset,
		amount: BigInt(Math.max(0, Math.round(entry.net || entry.amount || 0))),
		receiver: entry.to ?? '',
		kind: entry.kind === 'swap' ? 'swap' : 'credit',
		state: entry.txHash ? 'sent' : 'no-deposit',
		slow: false,
		timestampMs: entry.sentAt
	};
}

/** A row for a deposit seen on Ethereum. */
export function rowFromSighting(s: DepositSighting): CrosschainRow {
	return {
		key: rowKey(s),
		txHash: s.txHash,
		blockNumber: s.blockNumber,
		txIndex: s.txIndex,
		logPos: s.logPos >= 0 ? s.logPos : null,
		sender: s.sender,
		asset: s.asset,
		amount: s.amount,
		receiver: s.instruction.receiver,
		kind: s.instruction.kind === 'swap' ? 'swap' : 'credit',
		assetOut: s.instruction.assetOut,
		minOut: s.instruction.minOut,
		destChain: s.instruction.destChain,
		state: 'processing',
		slow: false,
		timestampMs: s.timestamp ?? Date.now()
	};
}

/**
 * How far along a state is. A deposit only ever moves FORWARD, so this is what
 * decides a merge; the exits outrank the whole happy path, because a refund or
 * a revert is read from newer data than the step it replaces.
 */
const STATE_RANK: Record<CrosschainState, number> = {
	'no-deposit': 0,
	sent: 1,
	'awaiting-finality': 2,
	processing: 3,
	'sending-to-hive': 4,
	finished: 5,
	'eth-failed': 6,
	refunding: 6,
	refunded: 7
};

/**
 * Merge rows that describe the same deposit, newest first.
 *
 * Two rules, both learned the hard way against mainnet:
 *
 * 1. A local entry (`local:<hash>`) and the chain's own row are the SAME
 *    deposit once the transaction is mined, so the local one is dropped by
 *    hash rather than left as a ghost beside it.
 * 2. A merge must never drag a row BACKWARDS. The log scan rebuilds a row from
 *    the Ethereum side alone, where every deposit looks like "Processing on
 *    Magi" — and it ran every five minutes over the top of rows that were
 *    already finished, so a settled swap went back to "Processing" (and kept
 *    showing the payout it had supposedly not received yet). The row that
 *    knows more wins, field by field.
 */
export function mergeRows(...lists: CrosschainRow[][]): CrosschainRow[] {
	const byKey = new Map<string, CrosschainRow>();
	for (const list of lists) {
		for (const row of list) {
			const held = byKey.get(row.key);
			if (!held) {
				byKey.set(row.key, row);
				continue;
			}
			const merged = { ...held, ...row };
			const ahead = STATE_RANK[held.state] > STATE_RANK[row.state] ? held : row;
			merged.state = ahead.state;
			merged.slow = ahead.slow;
			merged.reason = ahead.reason ?? held.reason ?? row.reason;
			// What was found stays found: a source that does not know about the
			// map says nothing about it, it does not deny it.
			merged.mapTxId = row.mapTxId ?? held.mapTxId;
			merged.payout = row.payout ?? held.payout ?? null;
			byKey.set(row.key, merged);
		}
	}
	const onChainHashes = new Set(
		[...byKey.values()].filter((r) => r.blockNumber != null).map((r) => r.txHash.toLowerCase())
	);
	return [...byKey.values()]
		.filter((r) => r.blockNumber != null || !onChainHashes.has(r.txHash.toLowerCase()))
		.sort((a, b) => b.timestampMs - a.timestampMs);
}

/** Whether this row is for `did` or for the wallet that signed it. */
export function rowBelongsTo(row: CrosschainRow, did: string, wallet?: string | null): boolean {
	const account = (did ?? '').toLowerCase();
	const addr = (wallet ?? '').toLowerCase();
	return (
		(!!account && row.receiver.toLowerCase() === account) ||
		(!!addr && row.sender.toLowerCase() === addr)
	);
}

let lastScanAt = 0;
let scanning = false;

/**
 * Rescan Ethereum for this account's deposits. Slow and rare by design — the
 * per-row refresh below is what runs often.
 */
export async function scanForDeposits(
	did: string,
	wallet: string | null | undefined,
	opts: { force?: boolean; now?: number; signal?: AbortSignal } = {}
): Promise<CrosschainRow[]> {
	if (!CROSSCHAIN_STATUS_ENABLED || !browser) return [];
	const now = opts.now ?? Date.now();
	if (scanning || (!opts.force && now - lastScanAt < SCAN_EVERY_MS)) return get(crosschainStore);
	scanning = true;
	try {
		const head = await fetchHeadBlock(opts.signal);
		if (head == null) return get(crosschainStore);
		const found: DepositSighting[] = [];
		if (wallet) {
			const logs = await scanDepositLogs(
				{ fromBlock: Math.max(0, head - ETH_SENDER_SCAN_BLOCKS), toBlock: head },
				{ sender: wallet, signal: opts.signal }
			);
			for (const log of logs) {
				const s = sightingFromLog(log);
				if (s) found.push(s);
			}
		}
		// Deposits TO this account, from anyone — including a wallet this
		// browser has never seen.
		const logs = await scanDepositLogs(
			{ fromBlock: Math.max(0, head - ETH_RECEIVER_SCAN_BLOCKS), toBlock: head },
			{ signal: opts.signal }
		);
		for (const log of logs) {
			const s = sightingFromLog(log);
			if (!s) continue;
			if (s.instruction.kind === 'reserve') continue; // the operator's own gas top-up
			if (s.instruction.receiver.toLowerCase() === (did ?? '').toLowerCase()) found.push(s);
		}
		lastScanAt = now;
		const rows = await Promise.all(
			found.map(async (s) => {
				const full = await completeSighting(s, opts.signal);
				const mined = await fetchBlockTimeMs(full.blockNumber, opts.signal);
				// No endpoint answered: 12 s a block off the head beats `Date.now()`,
				// which would park a week-old deposit at the top of the list.
				const timestamp = mined ?? now - Math.max(0, head - full.blockNumber) * 12_000;
				return rowFromSighting({ ...full, timestamp });
			})
		);
		const merged = mergeRows(get(crosschainStore), rows).filter((r) =>
			rowBelongsTo(r, did, wallet)
		);
		crosschainStore.set(merged);
		return merged;
	} catch (err) {
		console.warn('crosschain: the deposit scan failed', err);
		return get(crosschainStore);
	} finally {
		scanning = false;
	}
}

const lastRefreshAt = new Map<string, number>();

/**
 * Bring one row up to date: Ethereum receipt, finality, the bridge's map and
 * its logs. Only ever called for a row that is not final.
 */
export async function refreshRow(
	row: CrosschainRow,
	ctx: { finalizedBlock?: number | null; signal?: AbortSignal; now?: number }
): Promise<CrosschainRow> {
	const now = ctx.now ?? Date.now();
	if (now - (lastRefreshAt.get(row.key) ?? 0) < ROW_REFRESH_MS) return row;
	lastRefreshAt.set(row.key, now);

	let blockNumber = row.blockNumber;
	let txIndex = row.txIndex;
	let logPos = row.logPos;
	let timestampMs = row.timestampMs;
	let ethSide: EthSide = {
		txHash: row.txHash,
		blockNumber,
		txIndex,
		status: blockNumber != null ? 'success' : null
	};
	if (row.txHash && (blockNumber == null || row.state === 'sent')) {
		const { side, receipt } = await fetchEthSide(row.txHash, ctx.signal);
		ethSide = { ...side, txIndex: side.txIndex ?? txIndex };
		blockNumber = side.blockNumber ?? blockNumber;
		txIndex = side.txIndex ?? txIndex;
		if (logPos == null && receipt) {
			const mine = sightingsFromReceipt(receipt)[0];
			if (mine) logPos = mine.logPos;
		}
		// It has just been mined: the block says when, which is what the list
		// sorts on. Until then the row keeps the moment this browser sent it.
		if (row.blockNumber == null && blockNumber != null) {
			timestampMs = (await fetchBlockTimeMs(blockNumber, ctx.signal)) ?? timestampMs;
		}
	}

	let map = null;
	let bridgeLogs: string[] = [];
	if (blockNumber != null && txIndex != null && ethSide.status !== 'failed') {
		map = await findMapForDeposit(
			{ blockNumber, txIndex, logPos },
			{ ethTimeMs: timestampMs, signal: ctx.signal }
		);
		if (map) {
			const logs = await fetchBridgeLogs(map, ctx.signal);
			bridgeLogs = logsForDeposit(logs, { blockNumber, txIndex, logPos });
		}
	}

	const derived = deriveState({
		eth: ethSide,
		finalizedBlock: ctx.finalizedBlock,
		map,
		bridgeLogs,
		sentAt: timestampMs,
		now
	});
	return {
		...row,
		key: rowKey({ blockNumber, txIndex, logPos, txHash: row.txHash }),
		blockNumber,
		txIndex,
		logPos,
		timestampMs,
		state: derived.state,
		slow: derived.slow,
		reason: derived.reason,
		mapTxId: map?.id ?? row.mapTxId,
		payout: derived.payout ?? payoutOf(map) ?? row.payout ?? null
	};
}

/**
 * One tick: fold in what this browser sent, refresh what can still change,
 * and leave everything final alone.
 */
export async function refreshCrosschainRows(
	did: string,
	wallet: string | null | undefined,
	opts: { signal?: AbortSignal; now?: number } = {}
): Promise<CrosschainRow[]> {
	if (!CROSSCHAIN_STATUS_ENABLED || !browser) return [];
	const now = opts.now ?? Date.now();
	const local = get(pendingEvmDeposits)
		.map(rowFromPending)
		.filter((r) => rowBelongsTo(r, did, wallet));
	const current = mergeRows(readFinalCache(), get(crosschainStore), local).filter((r) =>
		rowBelongsTo(r, did, wallet)
	);
	const unfinished = current.filter((r) => !isFinalState(r.state));
	const finalizedBlock = unfinished.length > 0 ? await fetchFinalizedBlock(opts.signal) : null;
	const refreshed = await Promise.all(
		current.map((row) =>
			isFinalState(row.state) ? row : refreshRow(row, { finalizedBlock, signal: opts.signal, now })
		)
	);
	const merged = mergeRows(refreshed);
	crosschainStore.set(merged);
	writeFinalCache(merged);
	return merged;
}

/** Minutes the bridge usually takes, for the row's "about N minutes left". */
export const CROSSCHAIN_ETA_MINUTES = EVM_DEPOSIT_ETA_MINUTES;

/** Drop everything: the page moved to another account. */
export function clearCrosschainRows() {
	crosschainStore.set([]);
	lastScanAt = 0;
	lastRefreshAt.clear();
}
