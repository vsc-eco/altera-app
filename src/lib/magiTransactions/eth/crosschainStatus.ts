/**
 * Where an Ethereum-paid deposit or swap has got to — the pure half.
 *
 * ## Why this exists
 *
 * A deposit paid from Ethereum is invisible for about half an hour: Ethereum
 * finality (~13-15 min), then the operator proves the header and the bridge
 * maps it (~10-20 min), and only then does anything appear on Magi. Until
 * 2026-12 the wallet showed nothing at all in that window — not the Ethereum
 * transaction, not the swap it paid for — so the screen that sent it looked
 * exactly like a screen that had failed, and people sent it again
 * ([[pendingDeposits.ts]] is the guard that came out of that).
 *
 * This module turns the three things the frontend CAN read — the Ethereum
 * receipt, the bridge's `map` transaction on Magi, and that map's own output
 * logs — into one state per deposit:
 *
 *   No deposit yet → Sent on Ethereum → Waiting for Ethereum finality →
 *   Processing on Magi → (Sending to Hive) → Finished
 *
 * with the exits `Failed on Ethereum`, `Swap failed → refunding to Ethereum`
 * and `Refunded`.
 *
 * ## Why these functions are pure
 *
 * Every one of them takes data and returns data: no fetch, no store, no DOM.
 * The fixture in `crosschainStatus.test.ts` is a real mainnet deposit
 * (`0xe580b0dd…`, 4 USDC → 96.360 HIVE to `hive:hivefourfold`, 2026-12-28)
 * captured field for field, so the matching rules below are tested against
 * what the chain actually served rather than against what it ought to serve.
 * The I/O lives in `crosschainDiscovery.ts`.
 */
import { decodeAbiParameters, type Hex } from 'viem';

/** `Deposit(address indexed sender, address indexed token, uint256 amount, string recipient)` */
export const DEPOSIT_TOPIC = '0xef519b7eb82aaf6ac376a6df2d793843ebfd593de5f1a0601d3cc6ab49ebb395';

/** An Ethereum log, in the shape JSON-RPC serves it. */
export type EthLog = {
	address: string;
	topics: string[];
	data: string;
	/** Block-wide index. NOT what the bridge's `log_index` means — see
	 *  `depositLogPosition`. */
	logIndex?: string | number;
	blockNumber?: string | number;
	transactionHash?: string;
	transactionIndex?: string | number;
};

export type DecodedDeposit = {
	/** Lower-cased Ethereum address that paid. */
	sender: string;
	/** Lower-cased ERC-20 address, or the zero address for ETH. */
	token: string;
	/** Smallest units of `token`: wei for ETH, 6 places for USDC. */
	amount: bigint;
	/** The instruction string the depositor attached. */
	recipient: string;
};

/** The zero address, which the Deposit event uses to mean "this is ETH". */
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** An indexed address topic is left-padded to 32 bytes. */
function addressFromTopic(topic: string | undefined): string {
	if (typeof topic !== 'string' || topic.length < 42) return '';
	return ('0x' + topic.slice(-40)).toLowerCase();
}

/**
 * A Deposit log → who paid, in what, how much, and the instruction string.
 * Returns null for any log that is not a Deposit, so a caller can pass a whole
 * receipt's logs through it.
 */
export function decodeDepositLog(log: EthLog | null | undefined): DecodedDeposit | null {
	if (!log || !Array.isArray(log.topics)) return null;
	if ((log.topics[0] ?? '').toLowerCase() !== DEPOSIT_TOPIC) return null;
	const sender = addressFromTopic(log.topics[1]);
	const token = addressFromTopic(log.topics[2]);
	if (!sender) return null;
	try {
		const [amount, recipient] = decodeAbiParameters(
			[{ type: 'uint256' }, { type: 'string' }],
			(log.data ?? '0x') as Hex
		) as [bigint, string];
		return { sender, token: token || ZERO_ADDRESS, amount, recipient };
	} catch {
		// A truncated or re-encoded log is not worth a thrown error on a status
		// poll; the row falls back to what the local store knows.
		return null;
	}
}

export type RecipientKind = 'credit' | 'swap' | 'reserve';

export type RecipientInstruction = {
	kind: RecipientKind;
	/** The Magi account being credited or paid out to ('' when unreadable). */
	receiver: string;
	/** `asset_out` of a swap, lower-cased. */
	assetOut?: string;
	/** `min_amount_out`, in the output asset's smallest units. */
	minOut?: bigint;
	/** `destination_chain`, upper-cased: HIVE for a payout that leaves Magi. */
	destChain?: string;
	beneficiary?: string;
	refBps?: number;
	/** The string as given, for the detail view. */
	raw: string;
};

/**
 * The instruction string a depositor attached: either a plain Magi account, or
 * an `&`-joined instruction.
 *
 * `to_reserve=1` is the operator topping up its own gas reserve — not a user's
 * transaction, and the caller drops it.
 */
export function parseRecipient(input: string | null | undefined): RecipientInstruction {
	const raw = (input ?? '').trim();
	if (!raw) return { kind: 'credit', receiver: '', raw };
	if (!raw.includes('=')) return { kind: 'credit', receiver: raw, raw };

	const params = new Map<string, string>();
	for (const part of raw.split('&')) {
		const eq = part.indexOf('=');
		if (eq <= 0) continue;
		params.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim());
	}
	const swapTo = params.get('swap_to') ?? '';
	const depositTo = params.get('deposit_to') ?? '';
	const reserve = params.get('to_reserve');
	const kind: RecipientKind = reserve === '1' ? 'reserve' : swapTo ? 'swap' : 'credit';
	const minOutRaw = params.get('min_amount_out');
	let minOut: bigint | undefined;
	if (minOutRaw && /^\d+$/.test(minOutRaw)) minOut = BigInt(minOutRaw);
	const refBpsRaw = params.get('ref_bps');
	return {
		kind,
		receiver: swapTo || depositTo || '',
		assetOut: params.get('asset_out')?.toLowerCase() || undefined,
		minOut,
		destChain: params.get('destination_chain')?.toUpperCase() || undefined,
		beneficiary: params.get('beneficiary') || undefined,
		refBps: refBpsRaw && /^\d+$/.test(refBpsRaw) ? Number(refBpsRaw) : undefined,
		raw
	};
}

/** A receipt, in the shape JSON-RPC serves it. */
export type EthReceipt = {
	blockNumber?: string | number;
	transactionIndex?: string | number;
	transactionHash?: string;
	status?: string | number;
	logs?: EthLog[];
};

/** Hex or decimal, from a node that may serve either. */
export function toNumber(value: string | number | null | undefined): number | null {
	if (value == null) return null;
	if (typeof value === 'number') return Number.isFinite(value) ? value : null;
	const text = value.trim();
	if (!text) return null;
	const n = text.startsWith('0x') || text.startsWith('0X') ? Number(BigInt(text)) : Number(text);
	return Number.isFinite(n) ? n : null;
}

/**
 * Which log of the receipt this is — the number the bridge means by
 * `log_index`.
 *
 * 🪤 NOT the log's own `logIndex` field. That one counts every log in the
 * BLOCK: in the mainnet fixture the Deposit log is `logIndex` 148 and the
 * bridge recorded `log_index: 1`, because it is the second log of its own
 * receipt. Matching on the wrong one silently finds no map and leaves every
 * deposit stuck on "Processing on Magi" forever.
 */
export function depositLogPosition(receipt: EthReceipt | null | undefined, log: EthLog): number {
	const logs = receipt?.logs ?? [];
	const key = (l: EthLog) =>
		`${(l.address ?? '').toLowerCase()}|${(l.topics ?? []).join(',').toLowerCase()}|${(l.data ?? '').toLowerCase()}`;
	const wanted = key(log);
	for (let i = 0; i < logs.length; i++) {
		const candidate = logs[i];
		if (!candidate) continue;
		if (
			toNumber(candidate.logIndex) != null &&
			toNumber(candidate.logIndex) === toNumber(log.logIndex)
		) {
			return i;
		}
		if (key(candidate) === wanted) return i;
	}
	return -1;
}

/** The bits of a Magi transaction this module reads. */
export type MapTxLike = {
	id: string;
	status?: string | null;
	anchr_height?: number | null;
	anchr_ts?: string | null;
	ops?: Array<{ data?: unknown } | null> | null;
	ledger_actions?: Array<LedgerActionLike | null> | null;
	output?: Array<{ id?: string | null; index?: number | null } | null> | null;
};

export type LedgerActionLike = {
	id?: string | null;
	status?: string | null;
	type?: string | null;
	asset?: string | null;
	amount?: number | null;
	to?: string | null;
};

/** The `map` call's own coordinates on Ethereum, as the bridge recorded them. */
export type MapCoords = { blockNumber: number; txIndex: number; logPos?: number | null };

type OpData = { action?: string; payload?: unknown; contract_id?: string };

function opData(op: { data?: unknown } | null | undefined): OpData | null {
	const data = op?.data;
	if (!data || typeof data !== 'object') return null;
	return data as OpData;
}

/** `ops[0].data.payload` is a JSON STRING on the node, an object on some mocks. */
export function mapPayload(tx: MapTxLike | null | undefined): Record<string, unknown> | null {
	const data = opData(tx?.ops?.[0]);
	if (!data || data.action !== 'map') return null;
	const payload = data.payload;
	if (payload && typeof payload === 'object') return payload as Record<string, unknown>;
	if (typeof payload !== 'string') return null;
	try {
		const parsed: unknown = JSON.parse(payload);
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/**
 * Whether this bridge transaction is the map of that Ethereum deposit.
 *
 * Only a CONFIRMED map counts. The bridge re-maps a deposit it has already
 * processed now and then — the retry FAILS with "deposit already processed",
 * and in the fixture there is exactly such a FAILED map carrying a different
 * deposit's coordinates. Treating one as the answer would show a deposit as
 * finished that the bridge never credited.
 */
export function matchMap(tx: MapTxLike | null | undefined, coords: MapCoords): boolean {
	if (!tx || (tx.status ?? '').toUpperCase() !== 'CONFIRMED') return false;
	const payload = mapPayload(tx);
	const txData = payload?.tx_data;
	if (!txData || typeof txData !== 'object') return false;
	const d = txData as Record<string, unknown>;
	if (toNumber(d.block_height as number) !== coords.blockNumber) return false;
	if (toNumber(d.tx_index as number) !== coords.txIndex) return false;
	// A deposit sent straight to the vault has no log at all, and the bridge
	// records no log_index for it; then block and index are the whole identity.
	if (coords.logPos == null || d.log_index == null) return true;
	return toNumber(d.log_index as number) === coords.logPos;
}

/**
 * The bridge's own output logs for one map transaction.
 *
 * `findContractOutput` cannot answer this — its result type carries only `ret`
 * and `ok` — so the caller fetches the output DAG by CID and passes the parsed
 * JSON here. A block's output holds one entry per contract that ran in it;
 * inside the bridge's entry, `results[i]` lines up with `inputs[i]`, and
 * `inputs` names the transactions.
 */
export function readBridgeLogs(dag: unknown, mapTxId: string, bridgeId: string): string[] {
	// `getDagByCID` serves a JSON STRING, not an object (checked against mainnet
	// 2026-12-28); a caller that has already parsed it passes the object.
	let node: unknown = dag;
	if (typeof node === 'string') {
		try {
			node = JSON.parse(node);
		} catch {
			return [];
		}
	}
	const entries = Array.isArray(node) ? node : [node];
	for (const entry of entries) {
		if (!entry || typeof entry !== 'object') continue;
		const record = entry as Record<string, unknown>;
		if (typeof record.contract_id === 'string' && record.contract_id !== bridgeId) continue;
		const inputs = record.inputs;
		const results = record.results;
		if (!Array.isArray(inputs) || !Array.isArray(results)) continue;
		const position = inputs.findIndex((input) => {
			if (typeof input === 'string') return input === mapTxId || input.startsWith(`${mapTxId}:`);
			if (input && typeof input === 'object') {
				const id = (input as Record<string, unknown>).id;
				return typeof id === 'string' && (id === mapTxId || id.startsWith(`${mapTxId}:`));
			}
			return false;
		});
		if (position < 0) continue;
		const result = results[position];
		const logs =
			result && typeof result === 'object' ? (result as Record<string, unknown>).logs : null;
		if (Array.isArray(logs)) return logs.filter((l): l is string => typeof l === 'string');
	}
	return [];
}

/** `map|t=hive:x|f=0x…|a=4000000|as=usdc` → `{ tag: 'map', t: 'hive:x', … }`. */
export function parseBridgeLog(line: string): { tag: string; fields: Record<string, string> } {
	const parts = String(line ?? '').split('|');
	const tag = (parts.shift() ?? '').trim();
	const fields: Record<string, string> = {};
	for (const part of parts) {
		const eq = part.indexOf('=');
		if (eq <= 0) continue;
		fields[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
	}
	return { tag, fields };
}

/** The bridge logs that belong to one Ethereum deposit (`bn`/`ti` match). */
export function logsForDeposit(logs: readonly string[], coords: MapCoords): string[] {
	return logs.filter((line) => {
		const { fields } = parseBridgeLog(line);
		if (fields.bn == null && fields.ti == null) return true;
		const bn = toNumber(fields.bn);
		const ti = toNumber(fields.ti);
		if (bn != null && bn !== coords.blockNumber) return false;
		if (ti != null && ti !== coords.txIndex) return false;
		return true;
	});
}

export type CrosschainState =
	| 'no-deposit'
	| 'sent'
	| 'eth-failed'
	| 'awaiting-finality'
	| 'processing'
	| 'sending-to-hive'
	| 'finished'
	| 'refunding'
	| 'refunded';

export type EthSide = {
	txHash?: string | null;
	/** null until the transaction is mined. */
	blockNumber?: number | null;
	txIndex?: number | null;
	/** From the receipt: `0x1` is success, `0x0` is a reverted transaction. */
	status?: 'success' | 'failed' | null;
};

export type DeriveInput = {
	/** null when the wallet has not broadcast anything yet. */
	eth: EthSide | null;
	/** Head of Ethereum's finalized chain, from `eth_getBlockByNumber`. */
	finalizedBlock?: number | null;
	/** The CONFIRMED map, once `matchMap` has found it. */
	map?: MapTxLike | null;
	/** The bridge's output logs for this deposit. */
	bridgeLogs?: readonly string[];
	/** Whether a `gassettle` for the refund's nonce has been seen. */
	refundSettled?: boolean;
	/** When the deposit was sent, epoch ms, for the slow-path note. */
	sentAt?: number | null;
	now?: number;
};

export type DerivedStatus = {
	state: CrosschainState;
	/** True once it has been waiting far longer than the bridge normally takes.
	 *  The UI says "taking longer than usual" and NEVER suggests resending: a
	 *  resend is a second deposit, and that is the mistake this whole feature
	 *  exists to stop. */
	slow: boolean;
	/** `r=` from a `swapfail` log, for the refund message. */
	reason?: string;
	/** The Hive payout, when the map made one. */
	payout?: LedgerActionLike | null;
};

/** Longer than this on the Magi side and the row says so (minutes). */
export const SLOW_AFTER_MINUTES = 60;

/** The withdraw this map paid out, if any. */
export function payoutOf(map: MapTxLike | null | undefined): LedgerActionLike | null {
	const actions = (map?.ledger_actions ?? []).filter((a): a is LedgerActionLike => !!a);
	return actions.find((a) => (a.type ?? '').toLowerCase() === 'withdraw') ?? actions[0] ?? null;
}

/**
 * One deposit's state, from everything known about it.
 *
 * The order of the checks is the point: a failed Ethereum transaction is final
 * whatever Magi says, a refund outranks the map that triggered it, and "no map
 * yet" means two different things either side of Ethereum finality.
 */
export function deriveState(input: DeriveInput): DerivedStatus {
	const now = input.now ?? Date.now();
	const minutesWaiting =
		input.sentAt != null ? Math.max(0, Math.floor((now - input.sentAt) / 60_000)) : 0;
	const eth = input.eth;

	if (!eth || !eth.txHash) return { state: 'no-deposit', slow: false };
	if (eth.status === 'failed') return { state: 'eth-failed', slow: false };
	if (eth.blockNumber == null) return { state: 'sent', slow: false };

	const logs = input.bridgeLogs ?? [];
	const tags = logs.map((line) => parseBridgeLog(line).tag);
	if (tags.includes('swapfail') || tags.includes('maprefund')) {
		const failed = logs.find((line) => parseBridgeLog(line).tag === 'swapfail');
		const reason = failed ? parseBridgeLog(failed).fields.r : undefined;
		return {
			state: input.refundSettled ? 'refunded' : 'refunding',
			slow: false,
			reason: reason || undefined
		};
	}

	if (input.map) {
		const payout = payoutOf(input.map);
		const status = (payout?.status ?? '').toLowerCase();
		if (payout && status && status !== 'complete' && status !== 'completed') {
			return { state: 'sending-to-hive', slow: minutesWaiting > SLOW_AFTER_MINUTES, payout };
		}
		// A credit log, a completed payout, or a swap that stayed on Magi: the
		// map is CONFIRMED and nothing says it failed, so it is done.
		return { state: 'finished', slow: false, payout };
	}

	const finalized = input.finalizedBlock;
	if (finalized != null && eth.blockNumber > finalized) {
		return { state: 'awaiting-finality', slow: false };
	}
	return { state: 'processing', slow: minutesWaiting > SLOW_AFTER_MINUTES };
}

/** Whether nothing more can happen to this row on its own. */
export function isFinalState(state: CrosschainState): boolean {
	return state === 'finished' || state === 'eth-failed' || state === 'refunded';
}

/** What the row says, in the user's words. */
export const STATE_LABELS: Record<CrosschainState, string> = {
	'no-deposit': 'No deposit yet',
	sent: 'Sent on Ethereum',
	'eth-failed': 'Failed on Ethereum',
	'awaiting-finality': 'Waiting for Ethereum finality',
	processing: 'Processing on Magi',
	'sending-to-hive': 'Sending to Hive',
	finished: 'Finished',
	refunding: 'Swap failed - refunding to Ethereum',
	refunded: 'Refunded'
};

/** The steps a row walks, in order, for the stepper. */
export const STATE_SEQUENCE: CrosschainState[] = [
	'no-deposit',
	'sent',
	'awaiting-finality',
	'processing',
	'sending-to-hive',
	'finished'
];
