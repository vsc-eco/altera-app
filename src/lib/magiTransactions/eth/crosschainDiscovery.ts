/**
 * Where an Ethereum-paid deposit or swap has got to — the half that fetches.
 *
 * Three sources, none of them new: Ethereum JSON-RPC (the deposit's own logs,
 * its receipt and the finalized head), the Magi node (the bridge's `map`
 * transaction and its ledger actions), and the map's output DAG (the bridge's
 * own logs). `crosschainStatus.ts` holds every rule applied to what comes
 * back, and is tested against a real deposit; this file only gets it.
 *
 * ## What it costs
 *
 * The transactions page already spends 5-6 requests a tick and polls fast only
 * while something is unconfirmed ([[altera-transactions-polling-cost]]). So:
 *
 * - a FINAL row is never fetched again — `finalCache` keeps it for the tab,
 *   and the caller persists it;
 * - a map, once found, is never looked up again (the id is enough);
 * - a DAG is immutable, so one fetch per CID for the life of the tab;
 * - the log scans run on a wide interval of their own, not per tick.
 */
import { DagByCIDStore, GetBridgeMapsStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import {
	ETH_LOG_CHUNK_BLOCKS,
	ETH_READ_RPC_URLS,
	EVM_BRIDGE_CONTRACT_ID,
	EVM_BRIDGE_ENABLED,
	EVM_VAULT_ADDRESS,
	MAGI_DEPOSIT_ADDRESSES,
	USDC_TOKEN_ADDRESS
} from '$lib/constants';
import {
	confirmSpendCoords,
	decodeVaultSpend,
	spendKey,
	type EthTxLike,
	type OpLike,
	type VaultSpend
} from './ethPayout';
import {
	DEPOSIT_TOPIC,
	ZERO_ADDRESS,
	decodeDepositLog,
	depositLogPosition,
	matchMap,
	parseRecipient,
	readBridgeLogs,
	toNumber,
	type EthLog,
	type EthReceipt,
	type EthSide,
	type MapCoords,
	type MapTxLike,
	type RecipientInstruction
} from './crosschainStatus';

/** Whether this network has the addresses the scans need. */
export const CROSSCHAIN_STATUS_ENABLED = MAGI_DEPOSIT_ADDRESSES.length > 0 && EVM_BRIDGE_ENABLED;

/** One Ethereum deposit, as the chain shows it. */
export type DepositSighting = {
	txHash: string;
	blockNumber: number;
	txIndex: number;
	/** Position of the Deposit log INSIDE its receipt — the bridge's
	 *  `log_index`. -1 when it came from a log scan and the receipt has not
	 *  been read yet. */
	logPos: number;
	sender: string;
	/** 'eth' | 'usdc' | '' when the token is not one the bridge maps. */
	asset: string;
	amount: bigint;
	instruction: RecipientInstruction;
	/** Block time, epoch ms, when known. */
	timestamp?: number;
};

/** Which asset an ERC-20 address is to the bridge. */
export function assetForToken(token: string): string {
	const addr = (token || '').toLowerCase();
	if (!addr || addr === ZERO_ADDRESS) return 'eth';
	if (addr === USDC_TOKEN_ADDRESS.toLowerCase()) return 'usdc';
	return '';
}

// ── Ethereum JSON-RPC ──────────────────────────────────────────────────────

let rpcCursor = 0;

/**
 * One JSON-RPC call, over whichever endpoint answers.
 *
 * Public endpoints rate-limit (429) and refuse ranges they consider too wide,
 * so a failure moves to the NEXT endpoint rather than retrying the same one;
 * the cursor stays there, so a poller does not re-discover a dead endpoint
 * every tick.
 */
export async function ethRpc<T>(
	method: string,
	params: unknown[],
	opts: { urls?: string[]; signal?: AbortSignal } = {}
): Promise<T | null> {
	const urls = opts.urls ?? ETH_READ_RPC_URLS;
	if (urls.length === 0) return null;
	let lastError: unknown = null;
	for (let attempt = 0; attempt < urls.length; attempt++) {
		const url = urls[(rpcCursor + attempt) % urls.length];
		try {
			const res = await fetch(url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
				signal: opts.signal
			});
			if (!res.ok) throw new Error(`${url} answered ${res.status}`);
			const json = await res.json();
			if (json?.error) throw new Error(json.error?.message ?? 'rpc error');
			rpcCursor = (rpcCursor + attempt) % urls.length;
			return (json?.result ?? null) as T | null;
		} catch (err) {
			lastError = err;
		}
	}
	console.warn(`crosschain: no Ethereum endpoint answered ${method}`, lastError);
	return null;
}

/** The head of Ethereum's finalized chain; null when no endpoint answered. */
export async function fetchFinalizedBlock(signal?: AbortSignal): Promise<number | null> {
	const block = await ethRpc<{ number?: string }>('eth_getBlockByNumber', ['finalized', false], {
		signal
	});
	return toNumber(block?.number);
}

/** The current head, for sizing a scan window. */
export async function fetchHeadBlock(signal?: AbortSignal): Promise<number | null> {
	return toNumber(await ethRpc<string>('eth_blockNumber', [], { signal }));
}

/** Block times, epoch ms, by block number. A mined block's time never changes. */
const blockTimeCache = new Map<number, number>();

/**
 * When a block was mined, epoch ms.
 *
 * A scan finds deposits that are hours or days old, and the row has to sort
 * beside Hive transactions of the same age, so "now" is never the answer:
 * dating a sighting by the moment it was FOUND put every deposit at the top of
 * the transaction list, above transactions that came after it.
 */
export async function fetchBlockTimeMs(
	blockNumber: number | null | undefined,
	signal?: AbortSignal
): Promise<number | null> {
	if (blockNumber == null) return null;
	const held = blockTimeCache.get(blockNumber);
	if (held != null) return held;
	const block = await ethRpc<{ timestamp?: string }>(
		'eth_getBlockByNumber',
		['0x' + blockNumber.toString(16), false],
		{ signal }
	);
	const seconds = toNumber(block?.timestamp);
	if (seconds == null) return null;
	const ms = seconds * 1000;
	blockTimeCache.set(blockNumber, ms);
	return ms;
}

/** A transaction's receipt, or null while it is still pending. */
export async function fetchReceipt(
	txHash: string,
	signal?: AbortSignal
): Promise<EthReceipt | null> {
	return await ethRpc<EthReceipt>('eth_getTransactionReceipt', [txHash], { signal });
}

/**
 * The Ethereum side of one transaction: mined or not, and whether it reverted.
 *
 * A transaction the endpoint has never heard of comes back as `sent` rather
 * than as missing — a just-broadcast hash is unknown to a load-balanced RPC
 * for a few seconds, and calling that "failed" would be a lie on the screen
 * where it matters most.
 */
export async function fetchEthSide(
	txHash: string,
	signal?: AbortSignal
): Promise<{ side: EthSide; receipt: EthReceipt | null }> {
	const receipt = await fetchReceipt(txHash, signal);
	if (!receipt) return { side: { txHash, blockNumber: null }, receipt: null };
	const status = toNumber(receipt.status);
	return {
		side: {
			txHash,
			blockNumber: toNumber(receipt.blockNumber),
			txIndex: toNumber(receipt.transactionIndex),
			status: status === 0 ? 'failed' : 'success'
		},
		receipt
	};
}

/** Every bridge deposit inside one receipt. */
export function sightingsFromReceipt(receipt: EthReceipt | null): DepositSighting[] {
	const blockNumber = toNumber(receipt?.blockNumber);
	const txIndex = toNumber(receipt?.transactionIndex);
	if (!receipt || blockNumber == null || txIndex == null) return [];
	const out: DepositSighting[] = [];
	for (const log of receipt.logs ?? []) {
		const decoded = decodeDepositLog(log);
		if (!decoded) continue;
		out.push({
			txHash: receipt.transactionHash ?? log.transactionHash ?? '',
			blockNumber,
			txIndex,
			logPos: depositLogPosition(receipt, log),
			sender: decoded.sender,
			asset: assetForToken(decoded.token),
			amount: decoded.amount,
			instruction: parseRecipient(decoded.recipient)
		});
	}
	return out;
}

/** 32-byte topic for an address. */
export function addressTopic(address: string): string {
	return '0x' + address.toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

/**
 * Deposit logs in a block range, optionally only those a wallet sent.
 *
 * Chunked: a free endpoint refuses a wide `eth_getLogs`, and a refusal of one
 * chunk must not lose the others, so a failed chunk is skipped rather than
 * thrown. `recipient` is not indexed, which is why a scan for deposits TO
 * someone reads the whole window and decodes it (the contracts see tens of
 * deposits a day, so the window is small, not the filter).
 */
export async function scanDepositLogs(
	range: { fromBlock: number; toBlock: number },
	opts: { sender?: string; signal?: AbortSignal; chunk?: number } = {}
): Promise<EthLog[]> {
	if (!CROSSCHAIN_STATUS_ENABLED) return [];
	const chunk = opts.chunk ?? ETH_LOG_CHUNK_BLOCKS;
	const topics: (string | null)[] = [DEPOSIT_TOPIC];
	if (opts.sender) topics.push(addressTopic(opts.sender));
	const out: EthLog[] = [];
	for (let from = range.fromBlock; from <= range.toBlock; from += chunk) {
		if (opts.signal?.aborted) break;
		const to = Math.min(from + chunk - 1, range.toBlock);
		const logs = await ethRpc<EthLog[]>(
			'eth_getLogs',
			[
				{
					address: MAGI_DEPOSIT_ADDRESSES,
					topics,
					fromBlock: '0x' + from.toString(16),
					toBlock: '0x' + to.toString(16)
				}
			],
			{ signal: opts.signal }
		);
		if (Array.isArray(logs)) out.push(...logs);
	}
	return out;
}

/**
 * A scanned log → a sighting.
 *
 * `logPos` is -1 here on purpose: a log found by scanning carries its
 * BLOCK-wide `logIndex`, which is not what the bridge records. The receipt is
 * what says which log of its own transaction it is, and it is fetched only
 * when the row needs to match a map.
 */
export function sightingFromLog(log: EthLog): DepositSighting | null {
	const decoded = decodeDepositLog(log);
	const blockNumber = toNumber(log.blockNumber);
	const txIndex = toNumber(log.transactionIndex);
	if (!decoded || blockNumber == null) return null;
	return {
		txHash: log.transactionHash ?? '',
		blockNumber,
		txIndex: txIndex ?? -1,
		logPos: -1,
		sender: decoded.sender,
		asset: assetForToken(decoded.token),
		amount: decoded.amount,
		instruction: parseRecipient(decoded.recipient)
	};
}

/** Fills in `txIndex` and `logPos` from the receipt, which only it knows. */
export async function completeSighting(
	sighting: DepositSighting,
	signal?: AbortSignal
): Promise<DepositSighting> {
	if (sighting.logPos >= 0 && sighting.txIndex >= 0) return sighting;
	if (!sighting.txHash) return sighting;
	const receipt = await fetchReceipt(sighting.txHash, signal);
	const fromReceipt = sightingsFromReceipt(receipt).find(
		(s) => s.sender === sighting.sender && s.amount === sighting.amount
	);
	return fromReceipt ? { ...sighting, ...fromReceipt } : sighting;
}

// ── Magi ───────────────────────────────────────────────────────────────────

/** How many bridge transactions one page asks for (the node caps `limit` at 100). */
const MAP_PAGE = 50;
/** How far back to page before giving up on finding a deposit's map. */
const MAP_MAX_PAGES = 8;
/**
 * The map is always AFTER its deposit, so a page older than this much before
 * the Ethereum block cannot hold it. Generous: proving can lag.
 */
const MAP_LOOKBACK_MS = 3 * 60 * 60 * 1000;

/** Maps already found, by `block:index:log` — a map never changes. */
const mapCache = new Map<string, MapTxLike>();

function coordKey(coords: MapCoords): string {
	return `${coords.blockNumber}:${coords.txIndex}:${coords.logPos ?? 'x'}`;
}

/**
 * The bridge's CONFIRMED `map` for one Ethereum deposit, or null if it has not
 * made one yet.
 *
 * Pages the bridge's own transactions newest-first and stops once they are
 * older than the deposit: the bridge also runs `sendHome`, `addBlocks`,
 * `confirmSpend` and FAILED re-maps, all of which `matchMap` rejects.
 */
export async function findMapForDeposit(
	coords: MapCoords,
	opts: { ethTimeMs?: number | null; signal?: AbortSignal } = {}
): Promise<MapTxLike | null> {
	if (!CROSSCHAIN_STATUS_ENABLED) return null;
	const key = coordKey(coords);
	const cached = mapCache.get(key);
	if (cached) return cached;
	const floor = opts.ethTimeMs != null ? opts.ethTimeMs - MAP_LOOKBACK_MS : null;
	for (let page = 0; page < MAP_MAX_PAGES; page++) {
		if (opts.signal?.aborted) return null;
		let rows: unknown[] = [];
		try {
			const res = await queryOnce(new GetBridgeMapsStore(), {
				variables: {
					contract: EVM_BRIDGE_CONTRACT_ID,
					limit: MAP_PAGE,
					offset: page * MAP_PAGE
				},
				policy: 'NetworkOnly'
			});
			rows = (res.data?.findTransaction ?? []).filter((t) => t != null);
		} catch (err) {
			console.warn('crosschain: the node did not answer the bridge query', err);
			return null;
		}
		if (rows.length === 0) return null;
		for (const row of rows as MapTxLike[]) {
			if (matchMap(row, coords)) {
				mapCache.set(key, row);
				return row;
			}
		}
		// Past the deposit: whatever is older cannot be its map.
		const oldest = rows[rows.length - 1] as MapTxLike;
		const oldestMs = oldest?.anchr_ts ? Date.parse(`${oldest.anchr_ts}Z`) : NaN;
		if (floor != null && Number.isFinite(oldestMs) && oldestMs < floor) return null;
	}
	return null;
}

/** DAG nodes are content-addressed, so one fetch per CID per tab. */
const dagCache = new Map<string, Promise<unknown>>();

function fetchDag(cid: string): Promise<unknown> {
	const cached = dagCache.get(cid);
	if (cached) return cached;
	const pending = queryOnce(new DagByCIDStore(), {
		variables: { cid0: cid },
		policy: 'CacheOrNetwork'
	})
		.then((res) => res.data?.d0 ?? null)
		.catch((err) => {
			console.warn('crosschain: could not read a contract output', err);
			dagCache.delete(cid);
			return null;
		});
	dagCache.set(cid, pending);
	return pending;
}

/**
 * The bridge's own logs for one map transaction.
 *
 * A block's output is one DAG per contract that ran in it, so this walks the
 * map's outputs until it finds the bridge's. An EMPTY list is a real answer
 * and not a failure: a deposit routed into a swap writes no bridge log at all
 * — the trade is in the pools' outputs — which is why the state of such a row
 * comes from the map and its payout instead (mainnet, 2026-12-28).
 */
export async function fetchBridgeLogs(
	map: MapTxLike | null | undefined,
	signal?: AbortSignal
): Promise<string[]> {
	const outputs = (map?.output ?? []).filter((o) => o?.id);
	if (!map || outputs.length === 0) return [];
	for (const output of outputs) {
		if (signal?.aborted) return [];
		const dag = await fetchDag(output!.id as string);
		const logs = readBridgeLogs(dag, map.id, EVM_BRIDGE_CONTRACT_ID);
		if (logs.length > 0) return logs;
	}
	return [];
}

// ── Outbound: the vault's own spends ───────────────────────────────────────

/**
 * Vault spends already read, by `block:txIndex`. An Ethereum transaction that
 * is mined never changes, and neither does the bridge's record of it.
 */
const spendCache = new Map<string, VaultSpend | null>();

/** One transaction by its place in a block — how `confirmSpend` names it. */
export async function fetchTxByBlockIndex(
	blockNumber: number,
	txIndex: number,
	signal?: AbortSignal
): Promise<EthTxLike | null> {
	return await ethRpc<EthTxLike>(
		'eth_getTransactionByBlockNumberAndIndex',
		['0x' + blockNumber.toString(16), '0x' + txIndex.toString(16)],
		{ signal }
	);
}

/**
 * Every payout the bridge has proved since `sinceMs`, newest first.
 *
 * The bridge announces a spend as `confirmSpend`, carrying only the Ethereum
 * `(block_height, tx_index)` — not who was paid. So each one costs one
 * Ethereum read, which is why the result is cached by those coordinates and
 * the paging stops as soon as a page is older than the oldest row that could
 * still be waiting. On mainnet the bridge proves a handful a day, so a page or
 * two covers everything a transaction list shows as pending.
 */
export async function fetchVaultSpends(
	sinceMs: number,
	opts: { signal?: AbortSignal; maxPages?: number } = {}
): Promise<VaultSpend[]> {
	if (!CROSSCHAIN_STATUS_ENABLED || !EVM_VAULT_ADDRESS) return [];
	const out: VaultSpend[] = [];
	const maxPages = opts.maxPages ?? MAP_MAX_PAGES;
	for (let page = 0; page < maxPages; page++) {
		if (opts.signal?.aborted) break;
		let rows: MapTxLike[] = [];
		try {
			const res = await queryOnce(new GetBridgeMapsStore(), {
				variables: { contract: EVM_BRIDGE_CONTRACT_ID, limit: MAP_PAGE, offset: page * MAP_PAGE },
				policy: 'NetworkOnly'
			});
			rows = (res.data?.findTransaction ?? []).filter((t) => t != null) as MapTxLike[];
		} catch (err) {
			console.warn('crosschain: the node did not answer the bridge query', err);
			break;
		}
		if (rows.length === 0) break;
		for (const row of rows) {
			if (row?.status !== 'CONFIRMED') continue;
			const confirmedAtMs = row.anchr_ts ? Date.parse(`${row.anchr_ts}Z`) : NaN;
			if (!Number.isFinite(confirmedAtMs) || confirmedAtMs < sinceMs) continue;
			for (const op of row.ops ?? []) {
				const coords = confirmSpendCoords(op as OpLike);
				if (!coords) continue;
				const key = spendKey(coords);
				let spend = spendCache.get(key);
				if (spend === undefined) {
					const ethTx = await fetchTxByBlockIndex(coords.blockNumber, coords.txIndex, opts.signal);
					const paid = decodeVaultSpend(ethTx, EVM_VAULT_ADDRESS);
					spend = paid
						? {
								...coords,
								txHash: String(ethTx?.hash ?? ''),
								...paid,
								confirmedAtMs
							}
						: null;
					// A null is cached too: an endpoint that answered "not a
					// payout" must not be asked again every twenty seconds.
					if (ethTx) spendCache.set(key, spend);
				}
				if (spend) out.push({ ...spend, confirmedAtMs });
			}
		}
		const oldest = rows[rows.length - 1];
		const oldestMs = oldest?.anchr_ts ? Date.parse(`${oldest.anchr_ts}Z`) : NaN;
		if (Number.isFinite(oldestMs) && oldestMs < sinceMs) break;
	}
	return out;
}
