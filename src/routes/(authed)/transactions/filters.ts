/**
 * Transactions-page filter model + pure client-side filter function.
 *
 * Design (hybrid filtering):
 *   - CLIENT-SIDE filtering over the merged `allTransactionsStore` list is
 *     the SOURCE OF TRUTH for what's displayed. It must be, because the
 *     merged list contains items the server never filtered: localStorage
 *     pending txs and BTC-deposit indexer events.
 *   - SERVER-SIDE filter options (TransactionFilter.byType /
 *     byLedgerToFrom) are threaded into the GraphQL fetch as a PAGINATION
 *     OPTIMIZATION: when a type/address filter is active, pages fetched
 *     from the server contain mostly-matching rows so infinite scroll
 *     stays useful. The client filter then re-verifies everything.
 *
 * Pure functions only — no stores, no DOM — so the whole matrix is
 * unit-testable (see filters.test.ts).
 */
import type { TxListItem } from '$lib/stores/txStores';
import { getTimestamp } from '$lib/stores/txStores';
import { BTC_MAPPING_CONTRACT_ID } from '$lib/constants';

// ─── Filter state ────────────────────────────────────────────────────────────

export type TimeRangePreset = 'all' | '24h' | '7d' | '30d';

export type TxFilters = {
	/**
	 * What to keep, as either a lowercase base asset ('hive', 'hbd') or a
	 * custom token's CONTRACT id ('vsc1…'). Empty = all.
	 *
	 * Custom tokens go in by contract and not by symbol because two contracts
	 * can share one — mainnet has two LASSECASH — and a transaction names the
	 * contract it called, never the symbol.
	 */
	tokens: string[];
	/** Time window preset. 'all' = no time filtering. */
	timeRange: TimeRangePreset;
	/** Minimum amount in HUMAN units of the entry's own asset. null = no floor. */
	amountMin: number | null;
	/** Maximum amount in HUMAN units of the entry's own asset. null = no cap. */
	amountMax: number | null;
	/** Op/ledger types to keep (e.g. ['transfer', 'deposit']). Empty = all. */
	types: string[];
	/** Case-insensitive substring matched against from/to accounts. '' = all. */
	address: string;
};

export const EMPTY_FILTERS: TxFilters = {
	tokens: [],
	timeRange: 'all',
	amountMin: null,
	amountMax: null,
	types: [],
	address: ''
};

export function isFiltering(f: TxFilters): boolean {
	return (
		f.tokens.length > 0 ||
		f.timeRange !== 'all' ||
		f.amountMin != null ||
		f.amountMax != null ||
		f.types.length > 0 ||
		f.address.trim() !== ''
	);
}

/** Count of active filter groups — drives the "Filters (2)" chip label. */
export function activeFilterCount(f: TxFilters): number {
	let n = 0;
	if (f.tokens.length > 0) n++;
	if (f.timeRange !== 'all') n++;
	if (f.amountMin != null || f.amountMax != null) n++;
	if (f.types.length > 0) n++;
	if (f.address.trim() !== '') n++;
	return n;
}

// ─── Options the UI offers ───────────────────────────────────────────────────

/** Assets the filter chips offer. Lowercase values matching ledger `asset`
 *  fields (which sometimes carry suffixes like "hbd_savings" — matching is
 *  done on the prefix before '_'). */
export const TOKEN_OPTIONS = [
	{ value: 'hive', label: 'HIVE' },
	{ value: 'hbd', label: 'HBD' },
	{ value: 'btc', label: 'BTC' },
	// The EVM bridge's assets (their deposits, withdrawals and swaps).
	{ value: 'eth', label: 'ETH' },
	{ value: 'usdc', label: 'USDC' }
] as const;

/** Operation/ledger types the filter offers. Values match both
 *  `ledger[].type` and `ops[].type` (the client filter checks both). */
/** A chip the token filter offers: `value` goes into `TxFilters.tokens`. */
export type TokenOption = { value: string; label: string };

/**
 * Chips for the Magi custom tokens, from the token registry.
 *
 * `value` is the CONTRACT, so picking one filters to the contract that was
 * actually called. When two contracts share a symbol the label carries the
 * head of the contract id as well, because two chips both reading "LASSECASH"
 * would be a coin flip. Paused tokens stay in: a paused token is still held
 * and its past transfers are still history.
 */
export function customTokenOptions(
	registry: { contractId: string; label: string }[]
): TokenOption[] {
	const seen = new Map<string, number>();
	for (const t of registry) seen.set(t.label, (seen.get(t.label) ?? 0) + 1);
	return registry.map((t) => ({
		value: t.contractId,
		label: (seen.get(t.label) ?? 0) > 1 ? `${t.label} ${t.contractId.slice(4, 10)}` : t.label
	}));
}

export const TYPE_OPTIONS = [
	{ value: 'transfer', label: 'Transfer' },
	{ value: 'deposit', label: 'Deposit' },
	{ value: 'withdraw', label: 'Withdraw' },
	{ value: 'stake', label: 'Stake' },
	{ value: 'unstake', label: 'Unstake' },
	{ value: 'call', label: 'Contract call' }
] as const;

export const TIME_RANGE_OPTIONS: { value: TimeRangePreset; label: string }[] = [
	{ value: 'all', label: 'All time' },
	{ value: '24h', label: 'Last 24 hours' },
	{ value: '7d', label: 'Last 7 days' },
	{ value: '30d', label: 'Last 30 days' }
];

// ─── Internals ───────────────────────────────────────────────────────────────

const TIME_RANGE_MS: Record<Exclude<TimeRangePreset, 'all'>, number> = {
	'24h': 24 * 60 * 60 * 1000,
	'7d': 7 * 24 * 60 * 60 * 1000,
	'30d': 30 * 24 * 60 * 60 * 1000
};

/** Decimal places per asset for converting smallest units → human units. */
const ASSET_DECIMALS: Record<string, number> = {
	hive: 3,
	hbd: 3,
	btc: 8,
	sats: 0,
	// The EVM bridge's assets (wei; USDC's 6 places), so the amount filter
	// reads their rows too.
	eth: 18,
	usdc: 6
};

/** "hbd_savings" → "hbd"; "HIVE" → "hive". */
function normalizeAsset(raw: unknown): string {
	return String(raw ?? '')
		.toLowerCase()
		.split('_')[0];
}

function toHumanAmount(raw: unknown, asset: string): number | null {
	const dp = ASSET_DECIMALS[asset];
	if (dp === undefined) return null;
	if (typeof raw === 'number') return raw / 10 ** dp;
	if (typeof raw === 'string') {
		const n = Number(raw);
		if (!Number.isFinite(n)) return null;
		// Strings with a decimal point are already human units (Hive L1 ops
		// e.g. "5.453"); integer strings are smallest units.
		return raw.includes('.') ? n : n / 10 ** dp;
	}
	return null;
}

/** Every (asset, amount, from, to, type) tuple found on a tx — from ledger
 *  entries, op fields AND the JSON payload of a contract call. A tx matches a
 *  filter if ANY entry does. */
type TxEntry = {
	asset: string;
	amountHuman: number | null;
	from: string;
	to: string;
	type: string;
	/** The contract a call was addressed to, '' for anything else. This is how
	 *  a custom token is recognised: its transfer is a call on its own
	 *  contract, and the op carries no `asset` at all. */
	contract: string;
};

/**
 * The call's payload as an object. A contract op carries its real arguments in
 * `data.payload`, a JSON STRING — nothing an op-level read ever sees. Some ops
 * arrive wrapped a second time, with the whole call under `data.json` (the
 * shape BtcMappingTr already unwraps), so that layer is peeled first.
 */
function parsePayload(data: Record<string, unknown>): Record<string, unknown> | null {
	let d = data;
	if (typeof d.json === 'string') {
		try {
			const unwrapped = JSON.parse(d.json);
			if (unwrapped && typeof unwrapped === 'object') d = unwrapped as Record<string, unknown>;
		} catch {
			/* not JSON: fall through to d.payload */
		}
	}
	const raw = d.payload;
	if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
	if (typeof raw !== 'string') return null;
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/**
 * The (asset, amount) legs a payload names, by the key conventions every Magi
 * contract follows: one `asset`/`amount` pair (bridge transfer, unmap,
 * allowance), the two sides of a pool deposit (`asset0`/`amount0`,
 * `asset1`/`amount1`) and the two sides of a router swap (`asset_in`,
 * `asset_out`). `amount_out` falls back to `min_amount_out` because the router
 * states only the slippage floor up front.
 */
const PAYLOAD_LEGS: { assetKey: string; amountKeys: string[] }[] = [
	{ assetKey: 'asset', amountKeys: ['amount'] },
	{ assetKey: 'asset0', amountKeys: ['amount0'] },
	{ assetKey: 'asset1', amountKeys: ['amount1'] },
	{ assetKey: 'asset_in', amountKeys: ['amount_in'] },
	{ assetKey: 'asset_out', amountKeys: ['amount_out', 'min_amount_out'] }
];

/** Account fields a payload may name, in the order they are preferred. */
const PAYLOAD_TO_KEYS = ['to', 'recipient', 'spender'];
const PAYLOAD_FROM_KEYS = ['from', 'sender', 'owner'];

function firstString(p: Record<string, unknown>, keys: string[]): string {
	for (const k of keys) {
		const v = p[k];
		if (typeof v === 'string' && v !== '') return v;
	}
	return '';
}

/**
 * The entries a contract call contributes beyond its op-level fields.
 *
 * Why this exists: ETH and USDC never touch the Hive ledger — they live in the
 * EVM bridge's own state — so an ETH swap, send or withdrawal reaches the table
 * as a `call` whose only mention of "eth" is inside the payload string. With
 * nothing parsing it, `asset` read '' and the ETH and USDC chips matched
 * nothing at all, on an account with a year of ETH history (tibfox, 2026-12-27).
 * The same hole hid every contract-call party from the address filter.
 *
 * `unmapETH` names no asset — the action is the asset — and the BTC mapping
 * contract's own calls name none either, so both are supplied here.
 */
function payloadEntries(data: Record<string, unknown>, type: string, contract: string): TxEntry[] {
	const payload = parsePayload(data);
	if (!payload) return [];
	const action = String(data.action ?? '');
	const impliedAsset =
		action === 'unmapETH' ? 'eth' : contract === BTC_MAPPING_CONTRACT_ID ? 'btc' : '';
	const to = firstString(payload, PAYLOAD_TO_KEYS);
	const from = firstString(payload, PAYLOAD_FROM_KEYS);
	const out: TxEntry[] = [];
	for (const leg of PAYLOAD_LEGS) {
		const rawAsset = payload[leg.assetKey];
		const rawAmount = leg.amountKeys.map((k) => payload[k]).find((v) => v != null);
		if (rawAsset == null && rawAmount == null) continue;
		const asset = rawAsset == null ? impliedAsset : normalizeAsset(rawAsset);
		out.push({
			asset,
			amountHuman: toHumanAmount(rawAmount, asset),
			from,
			to,
			type,
			contract
		});
	}
	// A payload that names only parties (an approval, a custom-token transfer
	// with its amount under another name) still feeds the address filter.
	if (out.length === 0 && (to !== '' || from !== '')) {
		out.push({ asset: impliedAsset, amountHuman: null, from, to, type, contract });
	}
	return out;
}

function entriesOf(item: TxListItem): TxEntry[] {
	if (item.kind === 'crosschain') {
		// Both sides of a cross-chain row are searchable: what was paid in on
		// Ethereum, and what is owed out. `from` stays the Ethereum sender so
		// the address filter finds a deposit by the wallet that sent it.
		const entries: TxEntry[] = [
			{
				asset: normalizeAsset(item.row.asset),
				amountHuman: toHumanAmount(item.row.amount.toString(), item.row.asset),
				from: item.row.sender ?? '',
				to: item.row.receiver ?? '',
				type: item.row.kind === 'swap' ? 'swap' : 'deposit',
				contract: ''
			}
		];
		if (item.row.payout?.asset) {
			entries.push({
				asset: normalizeAsset(item.row.payout.asset),
				amountHuman: toHumanAmount(item.row.payout.amount ?? 0, item.row.payout.asset),
				from: '',
				to: item.row.payout.to ?? item.row.receiver ?? '',
				type: 'withdraw',
				contract: ''
			});
		}
		return entries;
	}
	if (item.kind === 'evm-deposit') {
		return [
			{
				asset: item.event.asset,
				amountHuman: toHumanAmount(item.event.amount, item.event.asset),
				from: item.event.sender ?? '',
				to: item.event.recipient ?? '',
				type: 'deposit',
				contract: ''
			}
		];
	}
	if (item.kind === 'btc-deposit') {
		return [
			{
				asset: 'btc',
				amountHuman: toHumanAmount(item.event.amount, 'btc'),
				from: item.event.sender ?? '',
				to: item.event.recipient ?? '',
				type: 'deposit',
				contract: ''
			}
		];
	}
	const out: TxEntry[] = [];
	for (const entry of item.tx.ledger ?? []) {
		if (!entry) continue;
		const asset = normalizeAsset(entry.asset);
		out.push({
			asset,
			amountHuman: toHumanAmount(entry.amount, asset),
			from: entry.from ?? '',
			to: entry.to ?? '',
			type: String(entry.type ?? ''),
			contract: ''
		});
	}
	for (const op of item.tx.ops ?? []) {
		if (!op) continue;
		const data = op.data ?? {};
		const asset = normalizeAsset(data.asset);
		const type = String(op.type ?? '');
		const contract = typeof data.contract_id === 'string' ? data.contract_id : '';
		out.push({
			asset,
			amountHuman: toHumanAmount(data.amount, asset),
			from: String(data.from ?? ''),
			to: String(data.to ?? ''),
			type,
			contract
		});
		out.push(...payloadEntries(data as Record<string, unknown>, type, contract));
	}
	return out;
}

export function itemTimestampMs(item: TxListItem): number {
	if (item.kind === 'crosschain') return item.row.timestampMs;
	if (item.kind === 'btc-deposit' || item.kind === 'evm-deposit') {
		const ts = item.event.indexer_ts;
		return new Date(ts.endsWith('Z') ? ts : ts + 'Z').getTime();
	}
	return new Date(getTimestamp(item.tx)).getTime();
}

// ─── The filter ──────────────────────────────────────────────────────────────

/**
 * Apply all active filters to the merged tx list. An item passes when EVERY
 * active filter group matches at least one of its entries (token, amount,
 * type, address) and its timestamp falls inside the window.
 *
 * @param nowMs  Injected clock for testability (defaults to Date.now()).
 */
export function applyClientFilters(
	items: TxListItem[],
	filters: TxFilters,
	nowMs: number = Date.now()
): TxListItem[] {
	if (!isFiltering(filters)) return items;

	const address = filters.address.trim().toLowerCase();
	const cutoffMs = filters.timeRange === 'all' ? null : nowMs - TIME_RANGE_MS[filters.timeRange];

	return items.filter((item) => {
		if (cutoffMs != null && itemTimestampMs(item) < cutoffMs) return false;

		const entries = entriesOf(item);
		if (entries.length === 0) {
			// No parseable entries (rare malformed tx): only show when no
			// entry-based filter is active.
			return (
				filters.tokens.length === 0 &&
				filters.types.length === 0 &&
				filters.amountMin == null &&
				filters.amountMax == null &&
				address === ''
			);
		}

		if (
			filters.tokens.length > 0 &&
			!entries.some(
				(e) =>
					filters.tokens.includes(e.asset) ||
					(e.contract !== '' && filters.tokens.includes(e.contract))
			)
		) {
			return false;
		}
		if (filters.types.length > 0) {
			// 'call' should also match 'call_contract'.
			const matchesType = entries.some((e) =>
				filters.types.some((t) => e.type === t || e.type.startsWith(t + '_'))
			);
			if (!matchesType) return false;
		}
		if (filters.amountMin != null || filters.amountMax != null) {
			const inRange = entries.some((e) => {
				if (e.amountHuman == null) return false;
				if (filters.amountMin != null && e.amountHuman < filters.amountMin) return false;
				if (filters.amountMax != null && e.amountHuman > filters.amountMax) return false;
				return true;
			});
			if (!inRange) return false;
		}
		if (address !== '') {
			const matchesAddress = entries.some(
				(e) => e.from.toLowerCase().includes(address) || e.to.toLowerCase().includes(address)
			);
			if (!matchesAddress) return false;
		}
		return true;
	});
}

// ─── Server-side mapping ─────────────────────────────────────────────────────

/**
 * The subset of filters expressible as GraphQL TransactionFilter options.
 * Used to make paginated fetches return mostly-matching rows; the client
 * filter above remains the display source of truth.
 *
 * byLedgerToFrom is exact-match on the server, so we only pass the address
 * through when it looks like a full account (contains ':' as in
 * 'hive:user' / 'did:pkh:…') — for partial text the server filter would
 * wrongly return nothing and starve the client filter of candidates.
 */
export function toServerFilterVars(filters: TxFilters): {
	byType?: string[];
	byLedgerToFrom?: string;
} {
	const out: { byType?: string[]; byLedgerToFrom?: string } = {};
	if (filters.types.length > 0) {
		// Expand 'call' to the wire-level op names.
		out.byType = filters.types.flatMap((t) => (t === 'call' ? ['call', 'call_contract'] : [t]));
	}
	const addr = filters.address.trim();
	if (addr.includes(':')) {
		out.byLedgerToFrom = addr;
	}
	return out;
}

// ─── Sorting ─────────────────────────────────────────────────────────────────

export type TxSortColumn = 'date' | 'amount';
export type TxSortDirection = 'asc' | 'desc';

/**
 * Representative USD value of a tx item for amount sorting: the LARGEST
 * entry (ledger or op leg) valued at current prices. Max — not sum —
 * because a swap's ledger repeats the same value across hops (in→pool,
 * pool→out, fee) and summing would double-count. Entries in assets we
 * can't price contribute 0.
 */
export function itemAmountUsd(
	item: TxListItem,
	usdPrices: { hive: number; hbd: number; btc: number }
): number {
	let max = 0;
	for (const e of entriesOf(item)) {
		if (e.amountHuman == null) continue;
		const price = usdPrices[e.asset as keyof typeof usdPrices] ?? 0;
		const usd = Math.abs(e.amountHuman) * price;
		if (usd > max) max = usd;
	}
	return max;
}

/**
 * Sort the (already filtered) tx list client-side. Date desc is the feed's
 * natural order — sorting is stable (Array.prototype.sort is stable per
 * spec) so equal keys keep their incoming order.
 */
export function sortTxItems(
	items: TxListItem[],
	col: TxSortColumn,
	dir: TxSortDirection,
	usdPrices: { hive: number; hbd: number; btc: number }
): TxListItem[] {
	const sign = dir === 'asc' ? 1 : -1;
	const key =
		col === 'date'
			? (i: TxListItem) => itemTimestampMs(i)
			: (i: TxListItem) => itemAmountUsd(i, usdPrices);
	return [...items].sort((a, b) => sign * (key(a) - key(b)));
}
