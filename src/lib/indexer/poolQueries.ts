import { type AggregateResult, hasuraQuery } from './query';
import { isVscTestnet } from '../../client';
import { TimeoutError, withinMs } from '$lib/withinMs';

/** How long the pool registry read may take when a saved one can stand in
 *  (mainnet 25.12: under 2 s), and in all when none can: the cap only ends a
 *  hang, a slow connection is waited for. */
const REGISTRY_WAIT_MS = 5_000;
const REGISTRY_CAP_MS = 60_000;

export type TimeRange = '1d' | '7d' | '30d' | 'max';

export function getTimeGte(range: TimeRange): string | null {
	if (range === 'max') return null;
	const now = new Date();
	const days = range === '1d' ? 1 : range === '7d' ? 7 : 30;
	now.setDate(now.getDate() - days);
	return now.toISOString();
}

/**
 * Per-asset trading volume for a pool over a time window. We split the swap
 * events by direction (`asset_in`) so we can attribute each leg's smallest
 * units to the *right* asset — the old implementation summed amount_in /
 * amount_out blindly and treated them as fixed (sym0, sym1), which mixed HBD
 * smallest units with HIVE smallest units for any HIVE→HBD swap and inflated
 * the USD figure ~9× for the HIVE-HBD pool.
 *
 * `symbols` is the pool's two asset symbols in lowercase
 * (e.g. `['hbd', 'hive']`). Returns the total smallest-units of each asset
 * that moved through the pool across BOTH directions:
 *
 *   touched[sym0] = (amount_in where asset_in=sym0) + (amount_out where asset_in=sym1)
 *   touched[sym1] = (amount_in where asset_in=sym1) + (amount_out where asset_in=sym0)
 *
 * Caller (`poolsData.ts`) values each side at its own asset's USD price and
 * picks the volume convention (HBD-anchored when present, else avg of sides).
 */
export async function fetchPoolVolume(
	poolId: string,
	range: TimeRange,
	symbols: [string, string]
): Promise<{ count: number; touched: Record<string, number> }> {
	const [sym0, sym1] = symbols;
	const gte = getTimeGte(range);
	const tsClause = gte ? `, indexer_ts: {_gte: "${gte}"}` : '';

	const query = `
		query PoolVolume($pool: String!) {
			dir0: dex_pool_swap_events_aggregate(where: {indexer_contract_id: {_eq: $pool}${tsClause}, asset_in: {_eq: "${sym0}"}}) {
				aggregate { count sum { amount_in amount_out } }
			}
			dir1: dex_pool_swap_events_aggregate(where: {indexer_contract_id: {_eq: $pool}${tsClause}, asset_in: {_eq: "${sym1}"}}) {
				aggregate { count sum { amount_in amount_out } }
			}
		}
	`;
	const data = await hasuraQuery(query, { pool: poolId });
	const dir0 = (data?.dir0 as AggregateResult)?.aggregate;
	const dir1 = (data?.dir1 as AggregateResult)?.aggregate;

	// In each "dir<n>" bucket, asset_in === sym<n> so:
	//   amount_in  belongs to sym<n>
	//   amount_out belongs to the OTHER asset
	const dir0In = dir0?.sum?.amount_in ?? 0;
	const dir0Out = dir0?.sum?.amount_out ?? 0;
	const dir1In = dir1?.sum?.amount_in ?? 0;
	const dir1Out = dir1?.sum?.amount_out ?? 0;

	return {
		count: (dir0?.count ?? 0) + (dir1?.count ?? 0),
		touched: {
			[sym0]: dir0In + dir1Out,
			[sym1]: dir1In + dir0Out
		}
	};
}

export type PoolAssetFee = { asset: string; magiFee: number; lpFee: number };

/**
 * Pre-aggregated per-(pool, asset) fee views, one per time window. The
 * suffix-less view is all-time ("max"). Using these instead of summing raw
 * `dex_pool_fee_events` client-side fixes two bugs at once:
 *   1. The raw query was capped at Hasura's default 100-row limit, so busy
 *      pools (e.g. 7d on the HIVE pool) under-counted fees.
 *   2. The pendulum fee rewrite (2026-06-02 contract redeploy) leaves
 *      `magi_fee` NULL and splits the protocol fee across new columns, so
 *      summing `magi_fee` counted the bulk of the fee as 0 (~$0.02/7d).
 * The views expose the canonical split (`protocol_fees` + `lp_fees`),
 * aggregated server-side with no row cap, consistent across all three
 * indexers (per tibfox, 2026-06-12).
 */
const FEE_VIEW_BY_RANGE: Record<TimeRange, string> = {
	'1d': 'dex_pool_fees_by_asset_24h',
	'7d': 'dex_pool_fees_by_asset_7d',
	'30d': 'dex_pool_fees_by_asset_30d',
	max: 'dex_pool_fees_by_asset'
};

/**
 * Per-asset fee breakdown for a pool, over the selected time window.
 *
 * A pool collects fees in BOTH of its assets (one per swap direction); the
 * caller values each asset at its own price. Reads the pre-aggregated
 * `dex_pool_fees_by_asset_*` view for the range and maps its columns to our
 * `PoolAssetFee` shape: `protocol_fees → magiFee`, `lp_fees → lpFee`.
 */
export async function fetchPoolFees(poolId: string, range: TimeRange): Promise<PoolAssetFee[]> {
	// View name comes from a fixed internal map (never user input) so
	// interpolating it is safe; the pool id is passed as a variable.
	const view = FEE_VIEW_BY_RANGE[range];
	const query = `
		query PoolFeesByAsset($pool: String!) {
			${view}(where: { pool_contract: { _eq: $pool } }) {
				asset
				protocol_fees
				lp_fees
			}
		}
	`;
	const data = await hasuraQuery(query, { pool: poolId });
	const rows = (data?.[view] as Array<Record<string, number | string>> | undefined) ?? [];

	// Views are already one row per asset; the Map keeps it idempotent if
	// that ever changes and drops any null-asset row defensively.
	const byAsset = new Map<string, PoolAssetFee>();
	for (const r of rows) {
		if (r.asset == null) continue;
		const asset = String(r.asset);
		const entry = byAsset.get(asset) ?? { asset, lpFee: 0, magiFee: 0 };
		entry.lpFee += Number(r.lp_fees) || 0;
		entry.magiFee += Number(r.protocol_fees) || 0;
		byAsset.set(asset, entry);
	}
	return [...byAsset.values()];
}

/**
 * Indexer-only snapshot lookup for a single pool. Returns the latest
 * `dex_pool_liquidity` row (reserve0/reserve1/total_lp) without any
 * event-aggregation, for callers that don't need volume/fees (e.g.
 * swapCalc when chain-state reads are unavailable on testnet).
 */
export async function fetchPoolLiquiditySnapshot(
	poolId: string
): Promise<{ reserve0: number; reserve1: number; totalLp: number } | null> {
	if (!poolId) return null;
	const query = `
		query PoolLiquiditySnapshot($pool: String!) {
			dex_pool_liquidity(where: {pool_contract: {_eq: $pool}}, limit: 1) {
				reserve0
				reserve1
				total_lp
			}
		}
	`;
	try {
		const data = await hasuraQuery(query, { pool: poolId });
		const snap = (
			data?.dex_pool_liquidity as
				| Array<{ reserve0: number | string; reserve1: number | string; total_lp: number | string }>
				| undefined
		)?.[0];
		if (!snap) return null;
		return {
			reserve0: Number(snap.reserve0) || 0,
			reserve1: Number(snap.reserve1) || 0,
			totalLp: Number(snap.total_lp) || 0
		};
	} catch (err) {
		console.error('fetchPoolLiquiditySnapshot failed', err);
		return null;
	}
}

export async function fetchPoolLiquidity(poolId: string): Promise<{
	netAmount0: number;
	netAmount1: number;
	netLp: number;
	snapshot: { reserve0: number; reserve1: number; totalLp: number } | null;
}> {
	const query = `
		query PoolLiquidity($pool: String!) {
			adds: dex_pool_add_liq_events_aggregate(where: {indexer_contract_id: {_eq: $pool}}) {
				aggregate { sum { amount0 amount1 lp_minted } }
			}
			removes: dex_pool_rem_liq_events_aggregate(where: {indexer_contract_id: {_eq: $pool}}) {
				aggregate { sum { amount0 amount1 lp_burned } }
			}
			dex_pool_liquidity(where: {pool_contract: {_eq: $pool}}, limit: 1) {
				reserve0
				reserve1
				total_lp
			}
		}
	`;
	const data = await hasuraQuery(query, { pool: poolId });
	const adds = (data?.adds as AggregateResult)?.aggregate?.sum;
	const removes = (data?.removes as AggregateResult)?.aggregate?.sum;
	const snap = (
		data?.dex_pool_liquidity as
			| Array<{ reserve0: number | string; reserve1: number | string; total_lp: number | string }>
			| undefined
	)?.[0];
	return {
		netAmount0: (adds?.amount0 ?? 0) - (removes?.amount0 ?? 0),
		netAmount1: (adds?.amount1 ?? 0) - (removes?.amount1 ?? 0),
		netLp: (adds?.lp_minted ?? 0) - (removes?.lp_burned ?? 0),
		snapshot: snap
			? {
					reserve0: Number(snap.reserve0) || 0,
					reserve1: Number(snap.reserve1) || 0,
					totalLp: Number(snap.total_lp) || 0
				}
			: null
	};
}

export type PoolRegistryEntry = {
	contractId: string;
	symbols: [string, string];
	feeBps: number | null;
};

function parseRegistryAssetSymbol(raw: unknown, fallback: string): string {
	if (raw == null) return fallback;
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (trimmed.startsWith('{')) {
			try {
				const obj = JSON.parse(trimmed);
				if (obj?.asset) return String(obj.asset).toUpperCase();
			} catch {
				/* fall through */
			}
		}
		return trimmed.toUpperCase();
	}
	if (typeof raw === 'object' && raw && 'asset' in (raw as Record<string, unknown>)) {
		const v = (raw as Record<string, unknown>).asset;
		if (v) return String(v).toUpperCase();
	}
	return fallback;
}

// The last registry the indexer returned, per network. Pool contract ids change
// only when a pool is migrated, so when the indexer does not answer (or answers
// empty) the last one is used: every quote looks its pool up here, and a quote
// that cannot find its pool blocks the swap. Reserves still come from the node.
let registryCache: PoolRegistryEntry[] | null = null;
const registryCacheKey = () => `altera-pool-registry-v1-${isVscTestnet() ? 'testnet' : 'mainnet'}`;

function cachedRegistry(): PoolRegistryEntry[] | null {
	if (registryCache) return registryCache;
	try {
		const raw = globalThis.localStorage?.getItem?.(registryCacheKey());
		const parsed = raw ? JSON.parse(raw) : null;
		if (Array.isArray(parsed) && parsed.length > 0) registryCache = parsed;
	} catch {
		// unreadable storage: no cached registry
	}
	return registryCache;
}

function rememberRegistry(rows: PoolRegistryEntry[]) {
	registryCache = rows;
	try {
		globalThis.localStorage?.setItem?.(registryCacheKey(), JSON.stringify(rows));
	} catch {
		// storage full or blocked: the in-memory copy still serves this session
	}
}

/**
 * Every registered DEX pool: the indexer's registry, else the last one it
 * returned. `has`: what the caller needs from the list (the pool it prices);
 * only a caller that says so gets the saved list after a short wait.
 */
export async function fetchPoolRegistry(
	opts: { has?: (rows: PoolRegistryEntry[]) => boolean } = {}
): Promise<PoolRegistryEntry[]> {
	let rows: PoolRegistryEntry[];
	// Bounded: every swap quote reads the registry first, and an indexer that
	// never answered held them all. A saved list with what the caller needs
	// stands in after a short wait (a late answer still refreshes it). Any
	// other read (the pool pages and the token list, which cannot say what is
	// new; a first visit; a pool newer than the saved list) waits for a slow
	// indexer, as before, up to the cap.
	const query = queryPoolRegistry();
	const saved = cachedRegistry();
	const standIn = saved !== null && !!opts.has && opts.has(saved);
	try {
		rows = await withinMs(query, standIn ? REGISTRY_WAIT_MS : REGISTRY_CAP_MS);
	} catch (err) {
		if (err instanceof TimeoutError)
			query.then(
				(late) => late.length > 0 && rememberRegistry(late),
				() => {}
			);
		const cached = cachedRegistry();
		if (cached) return cached;
		throw err;
	}
	if (rows.length === 0) return cachedRegistry() ?? rows;
	rememberRegistry(rows);
	return rows;
}

async function queryPoolRegistry(): Promise<PoolRegistryEntry[]> {
	const query = `
		query PoolRegistry {
			dex_pool_registry {
				pool_contract
				asset0
				asset1
				fee_bps
			}
		}
	`;
	const data = await hasuraQuery(query, {});
	const rows = (data?.dex_pool_registry ?? []) as Array<{
		pool_contract: string;
		asset0: unknown;
		asset1: unknown;
		fee_bps: number | null;
	}>;
	return rows.map((row) => ({
		contractId: row.pool_contract,
		symbols: [parseRegistryAssetSymbol(row.asset0, '?'), parseRegistryAssetSymbol(row.asset1, '?')],
		feeBps: row.fee_bps ?? null
	}));
}

export type UserLpPosition = {
	contractId: string;
	provider: string;
	lpBalance: number;
};

/** LP positions for a given VSC account (DID). Excludes zero/negative balances. */
export async function fetchUserLpPositions(did: string): Promise<UserLpPosition[]> {
	if (!did) return [];
	const query = `
		query UserLpPositions($provider: String!) {
			dex_pool_lp_positions(
				where: { provider: { _eq: $provider }, lp_balance: { _gt: "0" } }
			) {
				pool_contract
				provider
				lp_balance
			}
		}
	`;
	const data = await hasuraQuery(query, { provider: did });
	const rows = (data?.dex_pool_lp_positions ?? []) as Array<{
		pool_contract: string;
		provider: string;
		lp_balance: number | string;
	}>;
	return rows.map((row) => ({
		contractId: row.pool_contract,
		provider: row.provider,
		lpBalance: Number(row.lp_balance) || 0
	}));
}

export type RemoveLiquidityEvent = {
	/** The pool's two sides, in the pool's own order — the same order the
	 *  withdrawal payload names in `asset0` / `asset1`. Smallest units. */
	amount0: string;
	amount1: string;
	lpBurned: string;
};

/**
 * What a `withdrawal` actually paid out, from `dex_pool_rem_liq_events`.
 *
 * The transaction cannot say: its payload carries only `lp_amount` and the two
 * asset names, and the ledger carries only the sides that are native to Hive —
 * an eth/hbd or btc/hbd pool pays its other side out of a contract's own
 * balances. Reading `ledger[0]` and `ledger[1]` (what the row did until
 * 2026-12-27) picks up the two halves of the SAME hop, which is why every
 * remove-liquidity row read "-1.347 HBD + 1.347 HBD".
 *
 * Returns null when the indexer has no row yet (it lags confirmation by a few
 * seconds) or does not have the table at all.
 */
export async function fetchRemoveLiquidityEvent(
	hashes: string[]
): Promise<RemoveLiquidityEvent | null> {
	if (hashes.length === 0) return null;
	const query = `
		query GetRemoveLiquidityAmounts($hashes: [String!]!) {
			dex_pool_rem_liq_events(where: { indexer_tx_hash: { _in: $hashes } }, limit: 1) {
				amount0
				amount1
				lp_burned
			}
		}
	`;
	const data = await hasuraQuery(query, { hashes });
	const row = (
		data?.dex_pool_rem_liq_events as
			| Array<{ amount0: number | string; amount1: number | string; lp_burned: number | string }>
			| undefined
	)?.[0];
	if (!row) return null;
	return {
		amount0: String(row.amount0),
		amount1: String(row.amount1),
		lpBurned: String(row.lp_burned)
	};
}
