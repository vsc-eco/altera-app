/**
 * Tax export — gathering the history a CSV is built from.
 *
 * Three sources, because no single one has the whole picture:
 *
 *  1. `findLedgerTXs` (Magi node) — every HIVE/HBD/sHBD/consensus movement in or
 *     out of the account. This is the spine of the export.
 *  2. `findTransaction(byIds:)` (Magi node) — the transactions those records
 *     belong to, read only for the counterparty, memo and contract action the
 *     records themselves do not carry (taxRows `enrichRows`).
 *  3. `magi_token_transfer_events` (Hasura indexer) — Magi custom tokens, which
 *     are contract state and never appear in the core ledger at all.
 *
 * Everything the node sees of a long history arrives 100 records at a time (its
 * own cap), so an export is unavoidably many round trips; `onProgress` exists so
 * the user watches it happen rather than wondering, exactly as Keychain's
 * percentage does.
 *
 * The walk itself (`walkLedger`) takes its page fetcher as an argument so the
 * paging rules — the end-date skip, the start-date stop, the crowded-block
 * offset, the page ceiling — are testable without a node
 * (fetchTaxExport.test.ts).
 */

import { utils as dhiveUtils } from '@hiveio/dhive';
import { GetTaxLedgerStore, GetTransactionsByIdsStore } from '$houdini';
import { DHive } from '$lib/magiTransactions/dhive';
import { queryOnce } from '$lib/queryOnce';
import { fetchAllEventRows } from '$lib/indexer/query';
import { recipientForms } from '$lib/indexer/evmMappingQueries';
import { fetchTokenRegistry } from '$lib/tokens/customTokens';
import { getBlockHeightFromDate } from '../../routes/(authed)/transactions/getDateFromBlockHeight';
import {
	btcRows,
	enrichRows,
	hiveEngineRows,
	hiveRows,
	ledgerRows,
	parseTs,
	sortRowsNewestFirst,
	tokenRows,
	txContext,
	withinRange,
	type HydratedTx,
	type LedgerExportRecord,
	type TaxRow,
	type TokenMeta,
	type TokenTransferEvent,
	type TxContext,
	type BtcDepositEventRow,
	type BtcTransferEventRow,
	type BtcUnmapEventRow,
	type HiveEngineEvent,
	type HiveHistoryEntry
} from './taxRows';

/** The node's own ceiling: "limit must be between 1 and 100". */
export const LEDGER_PAGE_SIZE = 100;

/**
 * Most ledger pages one export will ask for — 40 000 records.
 *
 * A ceiling has to exist (a paging bug must not hammer a public node forever),
 * and when it is hit the export says so rather than quietly handing over a short
 * file: a tax return built on a silently truncated history is the one outcome
 * this feature must never produce.
 */
export const MAX_LEDGER_PAGES = 400;

/** Blocks of slack above the estimated end-date height. See `startingToBlock`. */
const END_BLOCK_MARGIN = 2 * 24 * 60 * 20; // ~2 days at 3s blocks

export type TaxExportPhase = 'ledger' | 'transactions' | 'tokens' | 'hive' | 'hive-engine' | 'done';

export type TaxProgress = {
	phase: TaxExportPhase;
	/** 0–100 across the whole export. */
	percent: number;
	/** Rows gathered so far, for a "1 234 movements" line under the bar. */
	records: number;
};

export type TaxExportOptions = {
	did: string;
	/** Inclusive, local midnight; null means the start of the account's history. */
	start: Date | null;
	/** Inclusive, local end-of-day; null means now. */
	end: Date | null;
	/**
	 * Include the assets held in CONTRACTS rather than the core ledger — Magi
	 * tokens and BTC. They come from the indexer, so a node without one returns
	 * nothing and a warning says so. Default on.
	 */
	includeContractAssets?: boolean;
	/** Include the Hive L1 account's own history. Default on. */
	includeHive?: boolean;
	/** Include the account's Hive Engine history. Default on. */
	includeHiveEngine?: boolean;
	onProgress?: (progress: TaxProgress) => void;
	/** Polled between round trips so a closed dialog stops the walk. */
	isCancelled?: () => boolean;
};

export type TaxExportResult = {
	rows: TaxRow[];
	/**
	 * What the file does NOT contain, in words, one entry per source that could
	 * not be read in full.
	 *
	 * A list of sentences rather than a flag per source: the thing that knows
	 * what went wrong is the code that asked, and a tax file has to be able to
	 * say "Hive Engine stopped at 60 000 rows" without this type growing a field
	 * for every ledger that is ever added.
	 */
	warnings: string[];
	/** Oldest row actually reached, for the "covers … to …" line. */
	oldestUtc: string | null;
};

// ─── The ledger walk ─────────────────────────────────────────────────────────

export type LedgerPageArgs = { limit: number; toBlock?: number; offset?: number };
export type LedgerPageFetcher = (args: LedgerPageArgs) => Promise<LedgerExportRecord[]>;

export type WalkResult = { records: LedgerExportRecord[]; truncated: boolean };

/**
 * Where to put the cursor for the first page.
 *
 * With no end date, at the head. With one, at the block that date is estimated
 * to fall on PLUS two days of slack: the estimate comes from a linear
 * block-time model anchored on the newest transaction the page has seen
 * (`getDateFromBlockHeight`), so it can be off by hours either way. Too high only
 * costs a page of records that the timestamp check then drops; too low would
 * silently lose the newest days of the range, so the error is spent entirely on
 * the safe side.
 */
export function startingToBlock(
	end: Date | null,
	estimate: (d: Date) => number = getBlockHeightFromDate
): number | undefined {
	if (!end) return undefined;
	const height = estimate(end) + END_BLOCK_MARGIN;
	return height > 0 ? height : undefined;
}

/**
 * Page `findLedgerTXs` backwards until the range is covered.
 *
 * Records come newest first. Anything after `end` is skipped (the cursor can
 * start above the range), and the first record before `start` ends the walk —
 * everything behind it is older still.
 *
 * The crowded-block case: when a full page holds a single block height, moving
 * the cursor to `height - 1` would skip whatever of that block the page did not
 * reach, so `offset` walks the rest of the block first and only then does the
 * cursor move.
 */
export async function walkLedger(
	fetchPage: LedgerPageFetcher,
	opts: {
		start: Date | null;
		end: Date | null;
		toBlock?: number;
		onPage?: (records: LedgerExportRecord[], oldest: Date | null) => void;
		isCancelled?: () => boolean;
		maxPages?: number;
		pageSize?: number;
	}
): Promise<WalkResult> {
	const pageSize = opts.pageSize ?? LEDGER_PAGE_SIZE;
	const maxPages = opts.maxPages ?? MAX_LEDGER_PAGES;
	const startMs = opts.start ? opts.start.getTime() : -Infinity;
	const endMs = opts.end ? opts.end.getTime() : Infinity;

	const out: LedgerExportRecord[] = [];
	let toBlock = opts.toBlock;
	let offset = 0;
	let reachedStart = false;

	for (let page = 0; page < maxPages; page++) {
		if (opts.isCancelled?.()) return { records: out, truncated: false };
		const records = await fetchPage({ limit: pageSize, toBlock, offset });
		if (records.length === 0) return { records: out, truncated: false };

		let minBlock = Number.POSITIVE_INFINITY;
		let maxBlock = 0;
		let oldest: Date | null = null;
		for (const record of records) {
			if (!record) continue;
			const height = Number(record.block_height);
			if (Number.isFinite(height)) {
				if (height < minBlock) minBlock = height;
				if (height > maxBlock) maxBlock = height;
			}
			const when = parseTs(record.timestamp);
			const ms = when.getTime();
			if (!Number.isNaN(ms)) oldest = when;
			if (!Number.isNaN(ms) && ms > endMs) continue; // newer than the range
			if (!Number.isNaN(ms) && ms < startMs) {
				reachedStart = true;
				continue;
			}
			out.push(record);
		}
		opts.onPage?.(out, oldest);
		if (reachedStart) return { records: out, truncated: false };
		// A short page is the end of this account's history.
		if (records.length < pageSize) return { records: out, truncated: false };

		if (!Number.isFinite(minBlock)) return { records: out, truncated: false };
		if (minBlock === maxBlock) {
			// One block, a full page: there may be more of it behind the cursor.
			offset += pageSize;
		} else {
			toBlock = minBlock - 1;
			offset = 0;
			if (toBlock < 0) return { records: out, truncated: false };
		}
	}
	return { records: out, truncated: true };
}

// ─── Node queries ────────────────────────────────────────────────────────────

function ledgerPageFetcher(did: string): LedgerPageFetcher {
	return async ({ limit, toBlock, offset }) => {
		const result = await queryOnce(new GetTaxLedgerStore(), {
			variables: { did, limit, toBlock, offset },
			policy: 'NetworkOnly'
		});
		// Spread rather than narrow with a predicate: Houdini types `amount` as
		// `number` while a record may also arrive as a string (Hasura-style
		// numerics), so `LedgerExportRecord` is the WIDER type and a predicate
		// narrowing to it is not allowed.
		return (result.data?.findLedgerTXs ?? []).filter((r) => r != null).map((r) => ({ ...r }));
	};
}

/**
 * The transactions behind a set of records, as `TxContext` per transaction id.
 *
 * Asked for in chunks because the node caps a query at 100 field selections, and
 * a failed chunk is skipped rather than fatal: a missing counterparty costs a
 * column, a failed export costs the whole file.
 */
export async function fetchTxContexts(
	txIds: readonly string[],
	opts: {
		chunkSize?: number;
		onChunk?: (done: number, total: number) => void;
		isCancelled?: () => boolean;
		fetchChunk?: (ids: string[]) => Promise<HydratedTx[]>;
	} = {}
): Promise<Map<string, TxContext>> {
	const chunkSize = opts.chunkSize ?? 25;
	const fetchChunk =
		opts.fetchChunk ??
		(async (ids: string[]) => {
			const result = await queryOnce(new GetTransactionsByIdsStore(), {
				variables: { ids },
				policy: 'NetworkOnly'
			});
			// Same reason as above: the node's transaction type carries fields
			// `HydratedTx` does not name, so it is not a subtype to narrow to.
			return (result.data?.findTransaction ?? []).filter((t) => t != null);
		});

	const byTxId = new Map<string, TxContext>();
	const ids = txIds.filter(Boolean);
	for (let i = 0; i < ids.length; i += chunkSize) {
		if (opts.isCancelled?.()) break;
		const chunk = ids.slice(i, i + chunkSize);
		try {
			const txs = await fetchChunk(chunk);
			for (const tx of txs) {
				if (tx?.id) byTxId.set(tx.id, txContext(tx));
			}
		} catch (err) {
			console.warn('tax export: a transaction chunk failed, its rows keep bare columns', err);
		}
		opts.onChunk?.(Math.min(i + chunkSize, ids.length), ids.length);
	}
	return byTxId;
}

// ─── Magi tokens ─────────────────────────────────────────────────────────────

/** Hasura wants its naive-UTC `timestamp` form, which is ISO without the Z. */
function hasuraTs(date: Date): string {
	return date.toISOString().replace(/\.\d+Z$/, '');
}

/**
 * Every Magi token transfer that names this account inside the range.
 *
 * Returns `null` — not `[]` — when the indexer could not be reached, so the
 * export can say "Magi tokens are missing" instead of implying there were none.
 */
export async function fetchTokenTransfers(
	did: string,
	start: Date | null,
	end: Date | null
): Promise<TokenTransferEvent[] | null> {
	const ts: Record<string, string> = {};
	if (start) ts._gte = hasuraTs(start);
	if (end) ts._lte = hasuraTs(end);
	// `_in` over every form, not `_eq`: an Ethereum account is keyed under its
	// checksummed DID in one place and its lower-case one in another, and asking
	// for a single form silently returns half the history.
	const forms = recipientForms(did);
	const where: Record<string, unknown> = {
		_or: [{ from: { _in: forms } }, { to: { _in: forms } }]
	};
	if (Object.keys(ts).length > 0) where.indexer_ts = ts;
	try {
		return await fetchAllEventRows<TokenTransferEvent>(
			'magi_token_transfer_events',
			'amount from to indexer_contract_id indexer_ts indexer_tx_hash indexer_block_height',
			where
		);
	} catch (err) {
		console.warn('tax export: the indexer did not answer, Magi tokens are missing', err);
		return null;
	}
}

/**
 * The BTC bridge's movements for this account inside the range.
 *
 * `null` — not empty tables — when the indexer could not be reached, so the
 * export can say BTC is missing rather than imply there was none.
 */
export async function fetchBtcEvents(
	did: string,
	start: Date | null,
	end: Date | null
): Promise<{
	deposits: BtcDepositEventRow[];
	transfers: BtcTransferEventRow[];
	unmaps: BtcUnmapEventRow[];
} | null> {
	const ts: Record<string, string> = {};
	if (start) ts._gte = hasuraTs(start);
	if (end) ts._lte = hasuraTs(end);
	const forms = recipientForms(did);
	const withTs = (where: Record<string, unknown>) =>
		Object.keys(ts).length > 0 ? { ...where, indexer_ts: ts } : where;
	try {
		const [deposits, transfers, unmaps] = await Promise.all([
			fetchAllEventRows<BtcDepositEventRow>(
				'btc_mapping_deposit_events',
				'amount sender recipient indexer_ts indexer_tx_hash indexer_block_height',
				withTs({ recipient: { _in: forms } })
			),
			fetchAllEventRows<BtcTransferEventRow>(
				'btc_mapping_transfer_events',
				'amount from_addr to_addr indexer_ts indexer_tx_hash indexer_block_height',
				withTs({ _or: [{ from_addr: { _in: forms } }, { to_addr: { _in: forms } }] })
			),
			fetchAllEventRows<BtcUnmapEventRow>(
				'btc_mapping_unmap_events',
				'deducted sent from_addr to_addr tx_id indexer_ts indexer_tx_hash indexer_block_height',
				withTs({ from_addr: { _in: forms } })
			)
		]);
		return { deposits, transfers, unmaps };
	} catch (err) {
		console.warn('tax export: the indexer did not answer, BTC movements are missing', err);
		return null;
	}
}

/** contract id → symbol and decimals, from the indexer's token registry. */
export async function fetchTokenMeta(): Promise<Map<string, TokenMeta>> {
	const meta = new Map<string, TokenMeta>();
	try {
		for (const entry of await fetchTokenRegistry()) {
			meta.set(entry.contractId, { label: entry.label, decimals: entry.decimals });
		}
	} catch (err) {
		console.warn('tax export: the token registry did not answer', err);
	}
	return meta;
}

// ─── Hive L1 ─────────────────────────────────────────────────────────────────

/** `get_account_history`'s own ceiling. */
export const HIVE_PAGE_SIZE = 1000;

/** 200 pages ≈ 200 000 operations. Reported as truncation when reached. */
export const MAX_HIVE_PAGES = 200;

/**
 * The Hive account behind a DID, or null when there is not one.
 *
 * A Magi account can be an Ethereum or Bitcoin DID, which has no Hive L1 and no
 * Hive Engine history at all — the dialog hides both options for those rather
 * than offering an export that can only come back empty.
 */
export function hiveAccountOf(did: string): string | null {
	if (!did.startsWith('hive:')) return null;
	const name = did.slice('hive:'.length).trim().toLowerCase();
	return /^[a-z0-9.-]{3,16}$/.test(name) ? name : null;
}

/**
 * The operation types worth a row, exactly Keychain's set.
 *
 * Hive's history is mostly votes and comments, so it is filtered by a bitmask
 * over operation types — otherwise an active account's year is hundreds of
 * thousands of operations that move nothing. 87 and 88 are `proposal_fee` and
 * the immediate conversion of a collateralized convert, neither of which dhive
 * names.
 */
const PROPOSAL_FEE = 87;
const COLLATERALIZED_CONVERT_IMMEDIATE = 88;

function hiveOperationBitmask(): [string, string] {
	const op = dhiveUtils.operationOrders as unknown as Record<string, number>;
	return dhiveUtils.makeBitMaskFilter([
		op.transfer,
		op.interest,
		op.transfer_to_vesting,
		op.fill_vesting_withdraw,
		op.fill_convert_request,
		op.fill_collateralized_convert_request,
		COLLATERALIZED_CONVERT_IMMEDIATE,
		op.fill_recurrent_transfer,
		op.fill_order,
		op.producer_reward,
		op.claim_reward_balance,
		op.escrow_release,
		op.account_create,
		op.account_create_with_delegation,
		op.proposal_pay,
		op.escrow_approve,
		PROPOSAL_FEE
	]) as [string, string];
}

export type HivePageFetcher = (start: number, limit: number) => Promise<HiveHistoryEntry[]>;

/**
 * Walk a Hive account's history backwards until the range is covered.
 *
 * `get_account_history` answers with the `limit` operations ENDING at `start`,
 * ascending by history index, so a page is read back to front and the cursor
 * moves to one below the page's first index. `start: -1` means "from the
 * newest", which is how the walk finds where to begin.
 */
/**
 * Public history services drop a request now and then — Hive Engine answers a
 * plain 503 under load. A whole year of rows is dozens of requests, so one bad
 * page must not throw the other thousands away: try a page three times with a
 * short backoff, and let the caller decide what to do if it still fails.
 */
async function fetchPageWithRetry<T>(
	run: () => Promise<T>,
	isCancelled?: () => boolean,
	attempts = 3
): Promise<T> {
	let lastError: unknown;
	for (let attempt = 0; attempt < attempts; attempt++) {
		if (attempt > 0) {
			if (isCancelled?.()) throw lastError ?? new Error('cancelled');
			await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
		}
		try {
			return await run();
		} catch (err) {
			lastError = err;
		}
	}
	throw lastError ?? new Error('the service did not answer');
}

export async function walkHiveHistory(
	fetchPage: HivePageFetcher,
	opts: {
		start: Date | null;
		end: Date | null;
		onPage?: (total: number, oldest: Date | null) => void;
		isCancelled?: () => boolean;
		maxPages?: number;
		pageSize?: number;
	}
): Promise<{ entries: HiveHistoryEntry[]; truncated: boolean }> {
	const pageSize = opts.pageSize ?? HIVE_PAGE_SIZE;
	const maxPages = opts.maxPages ?? MAX_HIVE_PAGES;
	const startMs = opts.start ? opts.start.getTime() : -Infinity;
	const endMs = opts.end ? opts.end.getTime() : Infinity;

	const out: HiveHistoryEntry[] = [];
	// -1 is the node's "newest"; after the first page the cursor is a real index.
	let cursor = -1;
	let reachedStart = false;

	for (let page = 0; page < maxPages; page++) {
		if (opts.isCancelled?.()) return { entries: out, truncated: false };
		const limit = cursor < 0 ? pageSize : Math.min(pageSize, cursor);
		if (cursor === 0 || limit <= 0) return { entries: out, truncated: false };
		let entries: HiveHistoryEntry[];
		try {
			entries = await fetchPageWithRetry(() => fetchPage(cursor, limit), opts.isCancelled);
		} catch (err) {
			// Keep what we already read; the caller turns `truncated` into a warning.
			if (out.length === 0) throw err;
			console.warn('tax export: a Hive history page failed, the export stops there', err);
			return { entries: out, truncated: true };
		}
		if (!entries || entries.length === 0) return { entries: out, truncated: false };

		let oldest: Date | null = null;
		// Newest first: the node sends a page ascending by history index.
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i];
			if (!entry || !entry[1]) continue;
			const when = parseTs(String(entry[1].timestamp ?? ''));
			const ms = when.getTime();
			if (!Number.isNaN(ms)) oldest = when;
			if (!Number.isNaN(ms) && ms > endMs) continue;
			if (!Number.isNaN(ms) && ms < startMs) {
				reachedStart = true;
				continue;
			}
			out.push(entry);
		}
		opts.onPage?.(out.length, oldest);
		if (reachedStart) return { entries: out, truncated: false };

		const firstIndex = Number(entries[0]?.[0]);
		if (!Number.isFinite(firstIndex) || firstIndex <= 0) {
			return { entries: out, truncated: false };
		}
		cursor = firstIndex - 1;
	}
	return { entries: out, truncated: true };
}

/** The account's Hive L1 history, or null when the node could not be reached. */
export async function fetchHiveHistory(
	account: string,
	start: Date | null,
	end: Date | null,
	opts: {
		onPage?: (total: number, oldest: Date | null) => void;
		isCancelled?: () => boolean;
		fetchPage?: HivePageFetcher;
	} = {}
): Promise<{ entries: HiveHistoryEntry[]; truncated: boolean } | null> {
	const [low, high] = hiveOperationBitmask();
	const fetchPage: HivePageFetcher =
		opts.fetchPage ??
		(async (cursor, limit) =>
			(await DHive.call('condenser_api', 'get_account_history', [
				account,
				cursor,
				limit,
				low,
				high
			])) as HiveHistoryEntry[]);
	try {
		return await walkHiveHistory(fetchPage, {
			start,
			end,
			onPage: opts.onPage,
			isCancelled: opts.isCancelled
		});
	} catch (err) {
		console.warn('tax export: the Hive node did not answer, Hive L1 is missing', err);
		return null;
	}
}

// ─── Hive Engine ─────────────────────────────────────────────────────────────

/**
 * Hive Engine's history service.
 *
 * Not part of the app's node selection — Hive Engine is one side chain with one
 * public history API, and it answers with `Access-Control-Allow-Origin: *`, so
 * the browser calls it directly. `accounts.` and `history.` serve the same data;
 * the second is the fallback.
 */
export const HIVE_ENGINE_HISTORY_HOSTS = [
	'https://accounts.hive-engine.com',
	'https://history.hive-engine.com'
];

/** Hive Engine caps a page at 500 however much is asked for. */
export const HE_PAGE_SIZE = 500;

/**
 * 200 pages = 100 000 rows.
 *
 * Higher than the other ceilings on purpose: Hive Engine pays curation rewards
 * per vote per token, so an active poster's year runs to tens of thousands of
 * rows on its own.
 */
export const MAX_HE_PAGES = 200;

export type HePageFetcher = (offset: number, limit: number) => Promise<HiveEngineEvent[]>;

/**
 * Page Hive Engine's history, which filters by date on the server.
 *
 * Offset paging over a server-filtered window, so every page is inside the
 * range and the walk stops on the first short page.
 */
export async function walkHiveEngine(
	fetchPage: HePageFetcher,
	opts: {
		onPage?: (total: number) => void;
		isCancelled?: () => boolean;
		maxPages?: number;
		pageSize?: number;
	} = {}
): Promise<{ events: HiveEngineEvent[]; truncated: boolean }> {
	const pageSize = opts.pageSize ?? HE_PAGE_SIZE;
	const maxPages = opts.maxPages ?? MAX_HE_PAGES;
	const out: HiveEngineEvent[] = [];
	for (let page = 0; page < maxPages; page++) {
		if (opts.isCancelled?.()) return { events: out, truncated: false };
		let events: HiveEngineEvent[];
		try {
			events = await fetchPageWithRetry(() => fetchPage(out.length, pageSize), opts.isCancelled);
		} catch (err) {
			if (out.length === 0) throw err;
			console.warn('tax export: a Hive Engine page failed, the export stops there', err);
			return { events: out, truncated: true };
		}
		if (!events || events.length === 0) return { events: out, truncated: false };
		out.push(...events);
		opts.onPage?.(out.length);
		if (events.length < pageSize) return { events: out, truncated: false };
	}
	return { events: out, truncated: true };
}

/** The account's Hive Engine history, or null when the service did not answer. */
export async function fetchHiveEngineHistory(
	account: string,
	start: Date | null,
	end: Date | null,
	opts: {
		onPage?: (total: number) => void;
		isCancelled?: () => boolean;
		fetchPage?: HePageFetcher;
	} = {}
): Promise<{ events: HiveEngineEvent[]; truncated: boolean } | null> {
	const fetchPage: HePageFetcher =
		opts.fetchPage ??
		(async (offset, limit) => {
			const params = new URLSearchParams({
				account,
				limit: String(limit),
				offset: String(offset)
			});
			// Unix SECONDS, which is what the service's own timestamps are in.
			if (start) params.set('timestampStart', String(Math.floor(start.getTime() / 1000)));
			if (end) params.set('timestampEnd', String(Math.floor(end.getTime() / 1000)));
			let lastError: unknown;
			for (const host of HIVE_ENGINE_HISTORY_HOSTS) {
				try {
					const res = await fetch(`${host}/accountHistory?${params}`, {
						headers: { accept: 'application/json' }
					});
					if (!res.ok) throw new Error(`${host} answered ${res.status}`);
					const json = await res.json();
					return Array.isArray(json) ? (json as HiveEngineEvent[]) : [];
				} catch (err) {
					lastError = err;
				}
			}
			throw lastError ?? new Error('no Hive Engine host answered');
		});
	try {
		return await walkHiveEngine(fetchPage, {
			onPage: opts.onPage,
			isCancelled: opts.isCancelled
		});
	} catch (err) {
		console.warn('tax export: Hive Engine did not answer, its rows are missing', err);
		return null;
	}
}

// ─── The whole export ────────────────────────────────────────────────────────

/**
 * Gather every movement in the range and return the rows a CSV is written from.
 *
 * Five sources, three ledgers, one file — which is the whole point: nobody
 * should have to run this export AND Keychain's AND a Hive Engine tool and
 * stitch three CSVs together at tax time. Each source is optional, each reports
 * its own shortfall in `warnings`, and a source that fails never takes the rest
 * of the file down with it.
 *
 * Progress is spent on where the round trips are: the Magi ledger walk 0-40,
 * hydrating transactions 40-55, Magi tokens and BTC 55-65, Hive L1 65-85, Hive
 * Engine 85-100.
 */
export async function buildTaxExport(opts: TaxExportOptions): Promise<TaxExportResult> {
	const { did, start, end, onProgress, isCancelled } = opts;
	const warnings: string[] = [];
	let rows: TaxRow[] = [];
	// `count` defaults to the rows built so far; the ledger walk passes its own,
	// since during the walk there are records but not yet rows.
	const report = (phase: TaxExportPhase, percent: number, count = rows.length) =>
		onProgress?.({
			phase,
			percent: Math.max(0, Math.min(100, Math.round(percent))),
			records: count
		});
	const stopped = (): TaxExportResult => ({ rows: [], warnings: [], oldestUtc: null });

	report('ledger', 0);

	// Progress over a walk is "how much of the asked-for time span have we
	// passed", the same measure Keychain uses. With no start date there is no
	// span to measure against, so it counts pages towards the ceiling instead.
	const endMs = (end ?? new Date()).getTime();
	const spanMs = start ? Math.max(1, endMs - start.getTime()) : 0;
	const covered = (oldest: Date | null, pages: number, maxPages: number) =>
		spanMs ? (oldest ? Math.min((endMs - oldest.getTime()) / spanMs, 1) : 0) : pages / maxPages;

	// ── Magi core ledger ────────────────────────────────────────────────────
	let ledgerPages = 0;
	const walk = await walkLedger(ledgerPageFetcher(did), {
		start,
		end,
		toBlock: startingToBlock(end),
		isCancelled,
		onPage: (records, oldest) => {
			ledgerPages += 1;
			report('ledger', covered(oldest, ledgerPages, MAX_LEDGER_PAGES) * 40, records.length);
		}
	});
	if (isCancelled?.()) return stopped();
	rows = ledgerRows(walk.records, did);
	if (walk.truncated) {
		warnings.push(
			`The Magi ledger was longer than one export can walk (${MAX_LEDGER_PAGES} pages). This file holds the NEWEST part of it - run it again over smaller date ranges to get the rest.`
		);
	}

	// ── Counterparties, memos and contract actions ──────────────────────────
	const txIds = [...new Set(rows.map((r) => r.transactionId).filter(Boolean))];
	report('transactions', 40);
	const contexts = await fetchTxContexts(txIds, {
		isCancelled,
		onChunk: (done, total) => report('transactions', 40 + (done / Math.max(1, total)) * 15)
	});
	rows = enrichRows(rows, contexts);
	if (isCancelled?.()) return stopped();

	// ── Magi tokens and BTC: contract state, not the core ledger ────────────
	if (opts.includeContractAssets !== false) {
		report('tokens', 55);
		const [events, meta, btc] = await Promise.all([
			fetchTokenTransfers(did, start, end),
			fetchTokenMeta(),
			fetchBtcEvents(did, start, end)
		]);
		if (events === null || btc === null) {
			warnings.push(
				'The Magi indexer did not answer, so Magi token and BTC movements are NOT in this file.'
			);
		}
		if (events) rows = rows.concat(tokenRows(events, did, (id) => meta.get(id) ?? null));
		if (btc) rows = rows.concat(btcRows(btc, did));
		report('tokens', 65);
	}
	if (isCancelled?.()) return stopped();

	// ── Hive L1 and Hive Engine ─────────────────────────────────────────────
	// Only for a Hive account: an Ethereum or Bitcoin DID has neither.
	const hiveAccount = hiveAccountOf(did);

	if (hiveAccount && opts.includeHive !== false) {
		report('hive', 65);
		let pages = 0;
		const history = await fetchHiveHistory(hiveAccount, start, end, {
			isCancelled,
			onPage: (_total, oldest) => {
				pages += 1;
				report('hive', 65 + covered(oldest, pages, MAX_HIVE_PAGES) * 20);
			}
		});
		if (history === null) {
			warnings.push('The Hive node did not answer, so Hive L1 rows are NOT in this file.');
		} else {
			rows = rows.concat(hiveRows(history.entries, hiveAccount));
			if (history.truncated) {
				warnings.push(
					`Hive L1 history was longer than one export can walk (${MAX_HIVE_PAGES} pages). This file holds the NEWEST part of it.`
				);
			}
		}
	}
	if (isCancelled?.()) return stopped();

	if (hiveAccount && opts.includeHiveEngine !== false) {
		report('hive-engine', 85);
		let pages = 0;
		const he = await fetchHiveEngineHistory(hiveAccount, start, end, {
			isCancelled,
			onPage: () => {
				pages += 1;
				report('hive-engine', 85 + Math.min(pages / MAX_HE_PAGES, 1) * 15);
			}
		});
		if (he === null) {
			warnings.push('Hive Engine did not answer, so its rows are NOT in this file.');
		} else {
			rows = rows.concat(hiveEngineRows(he.events, hiveAccount));
			if (he.truncated) {
				warnings.push(
					`Hive Engine history hit ${MAX_HE_PAGES * HE_PAGE_SIZE} rows, which is as far as one export goes. This file holds the NEWEST part of it - curation rewards are paid per vote per token, so narrow the dates to get the rest.`
				);
			}
		}
	}
	if (isCancelled?.()) return stopped();

	const sorted = sortRowsNewestFirst(withinRange(rows, start, end));
	rows = sorted;
	report('done', 100);
	return {
		rows: sorted,
		warnings,
		oldestUtc: sorted.length > 0 ? sorted[sorted.length - 1].dateUtc : null
	};
}

// ─── Download ────────────────────────────────────────────────────────────────

/**
 * Hand a built CSV to the browser as a file.
 *
 * `text/csv` with a UTF-8 BOM: without the BOM, Excel on Windows reads a
 * non-ASCII memo as mojibake, and a tax file is exactly the kind that gets
 * opened in Excel.
 */
export function downloadCsv(csv: string, fileName: string): void {
	const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = fileName;
	a.rel = 'noopener';
	document.body.appendChild(a);
	a.click();
	a.remove();
	// Revoking immediately can beat the download in some browsers.
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
