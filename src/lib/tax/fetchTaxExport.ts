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

import { GetTaxLedgerStore, GetTransactionsByIdsStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { fetchAllEventRows } from '$lib/indexer/query';
import { recipientForms } from '$lib/indexer/evmMappingQueries';
import { fetchTokenRegistry } from '$lib/tokens/customTokens';
import { getBlockHeightFromDate } from '../../routes/(authed)/transactions/getDateFromBlockHeight';
import {
	btcRows,
	enrichRows,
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
	type BtcUnmapEventRow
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

export type TaxExportPhase = 'ledger' | 'transactions' | 'tokens' | 'done';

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
	 * nothing and `indexerFailed` says so. Default on.
	 */
	includeContractAssets?: boolean;
	onProgress?: (progress: TaxProgress) => void;
	/** Polled between round trips so a closed dialog stops the walk. */
	isCancelled?: () => boolean;
};

export type TaxExportResult = {
	rows: TaxRow[];
	/** The page ceiling was reached: `rows` is the newest part, not all of it. */
	truncated: boolean;
	/** The indexer could not be reached, so Magi tokens and BTC are missing. */
	indexerFailed: boolean;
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

// ─── The whole export ────────────────────────────────────────────────────────

/**
 * Gather every movement in the range and return the rows a CSV is written from.
 *
 * Progress is spent 0–70 on the ledger walk, 70–90 on hydrating transactions and
 * 90–100 on Magi tokens, because the walk is where the round trips are.
 */
export async function buildTaxExport(opts: TaxExportOptions): Promise<TaxExportResult> {
	const { did, start, end, onProgress, isCancelled } = opts;
	const report = (phase: TaxExportPhase, percent: number, records: number) =>
		onProgress?.({ phase, percent: Math.max(0, Math.min(100, Math.round(percent))), records });

	report('ledger', 0, 0);

	// Progress over the ledger walk is "how much of the asked-for time span have
	// we passed", the same measure Keychain uses. With no start date there is no
	// span to measure against, so it counts pages towards the ceiling instead.
	const endMs = (end ?? new Date()).getTime();
	const spanMs = start ? Math.max(1, endMs - start.getTime()) : 0;
	let pages = 0;

	const walk = await walkLedger(ledgerPageFetcher(did), {
		start,
		end,
		toBlock: startingToBlock(end),
		isCancelled,
		onPage: (records, oldest) => {
			pages += 1;
			const fraction = spanMs
				? oldest
					? (endMs - oldest.getTime()) / spanMs
					: 0
				: pages / MAX_LEDGER_PAGES;
			report('ledger', Math.min(fraction, 1) * 70, records.length);
		}
	});

	if (isCancelled?.()) return { rows: [], truncated: false, indexerFailed: false, oldestUtc: null };

	let rows = ledgerRows(walk.records, did);

	// Counterparties, memos and contract actions.
	const txIds = [...new Set(rows.map((r) => r.transactionId).filter(Boolean))];
	report('transactions', 70, rows.length);
	const contexts = await fetchTxContexts(txIds, {
		isCancelled,
		onChunk: (done, total) =>
			report('transactions', 70 + (done / Math.max(1, total)) * 20, rows.length)
	});
	rows = enrichRows(rows, contexts);

	if (isCancelled?.()) return { rows: [], truncated: false, indexerFailed: false, oldestUtc: null };

	// Magi tokens and BTC — both contract state, neither in the core ledger.
	let indexerFailed = false;
	if (opts.includeContractAssets !== false) {
		report('tokens', 90, rows.length);
		const [events, meta, btc] = await Promise.all([
			fetchTokenTransfers(did, start, end),
			fetchTokenMeta(),
			fetchBtcEvents(did, start, end)
		]);
		if (events === null || btc === null) indexerFailed = true;
		if (events) rows = rows.concat(tokenRows(events, did, (id) => meta.get(id) ?? null));
		if (btc) rows = rows.concat(btcRows(btc, did));
	}

	const sorted = sortRowsNewestFirst(withinRange(rows, start, end));
	report('done', 100, sorted.length);
	return {
		rows: sorted,
		truncated: walk.truncated,
		indexerFailed,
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
