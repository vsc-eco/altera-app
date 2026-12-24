import { GetStateByKeysStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { getCryptoPrices } from '$lib/sendswap/v4v/api-types/cryptoprices';
import { fetchTokenDecimals } from '$lib/tokens/customTokens';
import { isNativeAsset } from './assets';
import { fetchRouterRegistrations, type RouterRegistration } from './routerRegistry';
import { poolDepth, type Listing } from './listing';
import { vscNetworkId } from '../../client';

export { isNativeAsset } from './assets';
import {
	type TimeRange,
	fetchPoolVolume,
	fetchPoolFees,
	fetchPoolLiquidity,
	fetchPoolLiquiditySnapshot,
	fetchPoolRegistry,
	fetchUserLpPositions,
	type UserLpPosition,
	type PoolRegistryEntry,
	type PoolAssetFee
} from '$lib/indexer/poolQueries';
import {
	toDisplay,
	formatAmountWithUnit,
	formatPriceRatio,
	formatUsdPrice,
	lpShare,
	lpPositionAmounts,
	lpPositionUsd,
	impliedPoolUsdPrices
} from '$lib/calc';

export type { TimeRange, UserLpPosition, PoolRegistryEntry } from '$lib/indexer/poolQueries';
export { fetchPoolRegistry, fetchPoolLiquiditySnapshot } from '$lib/indexer/poolQueries';

/**
 * The two symbols in DISPLAY order: HBD always second ("ETH:HBD", "HIVE:HBD",
 * "USDC:HBD"), as the owner wants pool names to read. Display only: the pool's
 * own asset order (pairSymbols = asset0/asset1, alphabetical) still drives
 * every amount, payload and balance, and is never reordered.
 */
export function hbdSecond(symbols: readonly [string, string]): [string, string] {
	return symbols[0].toLowerCase() === 'hbd' && symbols[1].toLowerCase() !== 'hbd'
		? [symbols[1], symbols[0]]
		: [symbols[0], symbols[1]];
}

export interface PoolRow {
	id: string;
	contractId: string;
	/** Display label, HBD second (hbdSecond). Never parse it for the asset order. */
	pair: string;
	/** The pool's asset0/asset1 order (alphabetical): amounts, payloads, balances. */
	pairSymbols: [string, string];
	/** pairSymbols in display order (HBD second), for the label and the icons. */
	displaySymbols: [string, string];
	priceRatio: string;
	priceInverse: string;
	priceUsd: [string, string];
	totalLiquidityUsd: string;
	totalLiquidityAssets: [string, string];
	feeEarnedUsd: string;
	feeEarnedAssets: [string, string];
	feeEarnedUsdBreakdown: [string, string]; // [LP fee USD, Protocol fee USD]
	volumeUsd: string;
	volumeAssets: [string, string];
	// Raw chain-state values used by per-user computations (My Pools).
	reserve0Raw: number;
	reserve1Raw: number;
	totalLpRaw: number;
	decimals0: number;
	decimals1: number;
	usdPrice0: number;
	usdPrice1: number;
	/** False when the DEX router has no registration for this pool. The pool
	 *  contract still works when called directly — that's how an unregistered
	 *  pool can hold funds — but everything OsaSwap does goes through the
	 *  router, so swaps and both liquidity directions would abort. */
	routerRegistered: boolean;
	/** Which registration step is missing, for the UI hint. Includes
	 *  `'unreadable'`, which means the router could not be read at all — the
	 *  action still has to fail closed, but the UI must not call it a chain
	 *  fact. Taken from `RouterRegistration` so the two cannot drift. */
	registrationMissing?: RouterRegistration['missing'];
	/** When queued code starts to run, with `other_code`. */
	registrationFrom?: string;
	/** Set for a token its owner listed: what the pool page warns about. */
	listing?: Listing;
}

/** HBD in the pool, in base units; every self-listed pool is an HBD pool. */
export function hbdReserve(pool: PoolRow): number {
	return pool.pairSymbols[0].toLowerCase() === 'hbd' ? pool.reserve0Raw : pool.reserve1Raw;
}

/** `empty` and `dust` pools have no price worth copying, see `poolDepth`. */
export function depthOf(pool: PoolRow): ReturnType<typeof poolDepth> {
	return pool.listing ? poolDepth(hbdReserve(pool), pool.totalLpRaw > 0) : 'real';
}

/** Which pools tab a pair belongs to. */
export type PoolKind = 'standard' | 'custom';

/** A pool is "custom" as soon as ONE side is a custom token — the other side
 *  is HBD for every Magi pool today, since HBD is the DEX base asset. */
export function poolKind(pool: Pick<PoolRow, 'pairSymbols'>): PoolKind {
	return pool.pairSymbols.some((sym) => !isNativeAsset(sym)) ? 'custom' : 'standard';
}

// Pool contract IDs are discovered dynamically via fetchPoolRegistry()
// against the Magi indexer — no more hardcoded mainnet-only constants.
// BTC Mapping contract lives in `$lib/stores/currentBalance` and is
// network-switched there. Import `BTC_MAPPING_CONTRACT_ID` from that module.

export const HBD_BTC_POOL_KEYS = [
	'total_lp',
	'asset0',
	'asset1',
	'fee',
	'lp/',
	'fee0',
	'fee1',
	'clp0',
	'clp1',
	'fee_last_claim',
	'asset/',
	'bal/'
] as const;

// Reserves are stored under short keys `r0`/`r1` as raw `big.Int.Bytes()`.
// Must be fetched with `encoding: 'hex'` so the GraphQL layer doesn't
// mangle high bytes through UTF-8 (e.g. 0xBF → `\uFFFD`).
const RESERVE_KEYS = ['r0', 'r1'] as const;

type PoolState = Record<string, string | null | undefined>;

/** Decode a hex-encoded big.Int.Bytes() string into a decimal string
 *  (what the rest of poolsData.ts's `parseScaled` expects). Returns
 *  null for missing / non-hex input. */
function hexBytesToDecimalString(hex: string | null | undefined): string | null {
	if (hex == null || typeof hex !== 'string') return null;
	const h = hex.startsWith('0x') ? hex.slice(2) : hex;
	if (h === '') return '0';
	if (!/^[0-9a-fA-F]+$/.test(h)) return null;
	return BigInt('0x' + h).toString();
}

/** Base units → display, or null when the key was missing entirely — which
 *  is not the same as zero: it means "fall back to the other source". */
function parseScaled(raw: string | null | undefined, decimals = 3): number | null {
	if (raw == null) return null;
	const n = Number(raw);
	if (!Number.isFinite(n)) return null;
	return toDisplay(n, decimals);
}

/** Pool rows show ETH with 6 dp like the wallet card — the math keeps all 18. */
const formatNum = (value: number, unit: string, decimals = 3): string =>
	formatAmountWithUnit(
		value,
		unit,
		unit.toUpperCase() === 'ETH' ? Math.min(decimals, 6) : decimals
	);

export function mapStateToPoolRow(
	poolContractId: string,
	state: PoolState,
	indexerData: {
		volume: { count: number; touched: Record<string, number> };
		fees: PoolAssetFee[];
		liquidity: {
			netAmount0: number;
			netAmount1: number;
			netLp: number;
			snapshot: { reserve0: number; reserve1: number; totalLp: number } | null;
		};
	},
	usdPrices: { hive: number; hbd: number; btc: number },
	fallbackSymbols?: [string, string],
	/** Decimals by lowercase symbol for non-native assets. Custom tokens are
	 *  not all 3 dp (LASSECASH is 8), and defaulting them would misreport
	 *  reserves and price ratios by orders of magnitude. */
	tokenDecimals?: Record<string, number>
): PoolRow {
	const asset0Json = state['asset0'];
	const asset1Json = state['asset1'];
	const asset0 = asset0Json ? JSON.parse(asset0Json) : null;
	const asset1 = asset1Json ? JSON.parse(asset1Json) : null;
	const sym0 =
		(asset0?.asset as string | undefined)?.toUpperCase?.() ?? fallbackSymbols?.[0] ?? 'HBD';
	const sym1 =
		(asset1?.asset as string | undefined)?.toUpperCase?.() ?? fallbackSymbols?.[1] ?? 'BTC';
	const pairSym0 = `${sym0}`;
	const pairSym1 = `${sym1}`;

	function decimalPlaces(sym: string): number {
		if (sym.toUpperCase() === 'BTC') return 8;
		// EVM bridge assets: reserves are on-chain integers (wei for ETH).
		if (sym.toUpperCase() === 'ETH') return 18;
		if (sym.toUpperCase() === 'USDC') return 6;
		const custom = tokenDecimals?.[sym.toLowerCase()];
		if (custom != null && Number.isFinite(custom)) return custom;
		return 3;
	}
	const dec0 = decimalPlaces(sym0);
	const dec1 = decimalPlaces(sym1);

	// Prefer chain-state reserves; fall back to the indexer snapshot
	// (dex_pool_liquidity). The chain-state path can return null for
	// pools whose state isn't exposed via getStateByKeys on some APIs
	// (observed on testnet BTC:HBD), so the snapshot fallback keeps
	// per-user share math working.
	const snapshot = indexerData.liquidity.snapshot;
	const reserve0 =
		parseScaled(state['reserve0'], dec0) ?? (snapshot ? snapshot.reserve0 / 10 ** dec0 : null);
	const reserve1 =
		parseScaled(state['reserve1'], dec1) ?? (snapshot ? snapshot.reserve1 / 10 ** dec1 : null);

	// USD prices per unit. The price feed only quotes HIVE/HBD/BTC.
	function getFeedUsdPrice(sym: string): number {
		const s = sym.toUpperCase();
		if (s === 'HIVE') return usdPrices.hive;
		if (s === 'HBD') return usdPrices.hbd;
		if (s === 'BTC') return usdPrices.btc;
		return 0;
	}
	// A custom token has no feed price, so price it from this pool's own
	// reserves against the side that does (in practice HBD, the DEX base
	// asset). Without this its liquidity side and every fee collected in it
	// counted as $0: HBD:LASSECASH showed "$0.00" fees after earning 117
	// LASSECASH in its first four swaps.
	let usd0 = getFeedUsdPrice(sym0);
	let usd1 = getFeedUsdPrice(sym1);
	if (reserve0 != null && reserve1 != null && reserve0 > 0 && reserve1 > 0) {
		[usd0, usd1] = impliedPoolUsdPrices(usd0, usd1, reserve0, reserve1);
	}
	function getUsdPrice(sym: string): number {
		const s = sym.toUpperCase();
		if (s === sym0) return usd0;
		if (s === sym1) return usd1;
		return getFeedUsdPrice(s);
	}

	// Price ratio: prefer on-chain reserves, fall back to USD price ratio
	let ratio: number | null =
		reserve0 != null && reserve0 !== 0 && reserve1 != null ? reserve1 / reserve0 : null;
	let inverse: number | null =
		reserve1 != null && reserve1 !== 0 && reserve0 != null ? reserve0 / reserve1 : null;

	if (ratio == null && usd0 > 0 && usd1 > 0) {
		ratio = usd0 / usd1;
		inverse = usd1 / usd0;
	}

	const priceRatio = ratio != null ? `${formatPriceRatio(ratio)} ${pairSym1}/${pairSym0}` : '-';
	const priceInverse =
		inverse != null ? `${formatPriceRatio(inverse)} ${pairSym0}/${pairSym1}` : '-';

	// Liquidity: prefer authoritative on-chain reserves (parsed above) over
	// the indexer's adds-removes sum, which can drift if events are missing
	// or out-of-order. Fall back to the indexer numbers if chain state is
	// unavailable for any reason.
	const { liquidity, volume, fees } = indexerData;
	const idxAmt0 = liquidity.netAmount0 / 10 ** dec0;
	const idxAmt1 = liquidity.netAmount1 / 10 ** dec1;
	const liqAmt0 = reserve0 != null ? reserve0 : idxAmt0;
	const liqAmt1 = reserve1 != null ? reserve1 : idxAmt1;
	const totalLiquidityAssets: [string, string] = [
		formatNum(liqAmt0, sym0, dec0),
		formatNum(liqAmt1, sym1, dec1)
	];

	// Raw smallest-units values + total_lp from chain state for per-user math.
	const reserve0Raw = (reserve0 ?? idxAmt0) * 10 ** dec0;
	const reserve1Raw = (reserve1 ?? idxAmt1) * 10 ** dec1;
	const totalLpRawParsed = Number(state['total_lp']);
	const totalLpRaw =
		Number.isFinite(totalLpRawParsed) && totalLpRawParsed > 0
			? totalLpRawParsed
			: (snapshot?.totalLp ?? 0);

	// Fees are collected PER ASSET (a pool takes a fee in both assets, one per
	// swap direction). Value each asset's fees at ITS OWN price/decimals — the
	// old code summed everything and priced it as sym0, which inflated the
	// figure several-fold (HIVE fees counted as HBD).
	let feeLpUsd = 0;
	let feeMagiUsd = 0;
	const lpParts: string[] = [];
	const magiParts: string[] = [];
	// Order the per-asset rows to match the pair (sym0 first, then sym1) so the
	// breakdown reads consistently with the pair label; unknown assets last.
	const feeRank = (s: string) => {
		const i = [sym0, sym1].indexOf(s.toUpperCase());
		return i === -1 ? 99 : i;
	};
	const orderedFees = [...fees].sort((a, b) => feeRank(a.asset) - feeRank(b.asset));
	for (const f of orderedFees) {
		const fSym = f.asset.toUpperCase();
		const fDec = decimalPlaces(fSym);
		const fUsd = getUsdPrice(fSym);
		const lpAmt = f.lpFee / 10 ** fDec;
		const magiAmt = f.magiFee / 10 ** fDec;
		feeLpUsd += lpAmt * fUsd;
		feeMagiUsd += magiAmt * fUsd;
		if (lpAmt > 0) lpParts.push(formatNum(lpAmt, fSym, fDec));
		if (magiAmt > 0) magiParts.push(formatNum(magiAmt, fSym, fDec));
	}
	const feeEarnedAssets: [string, string] = [
		lpParts.join(' + ') || formatNum(0, sym0, dec0),
		magiParts.join(' + ') || formatNum(0, sym0, dec0)
	];

	// Volume from indexer — per-asset totals across both swap directions.
	// `touched[sym]` is in smallest units; divide by the asset's decimal places.
	const sym0Lower = sym0.toLowerCase();
	const sym1Lower = sym1.toLowerCase();
	const touched0 = (volume.touched[sym0Lower] ?? 0) / 10 ** dec0;
	const touched1 = (volume.touched[sym1Lower] ?? 0) / 10 ** dec1;
	const volumeAssets: [string, string] = [
		formatNum(touched0, sym0, dec0),
		formatNum(touched1, sym1, dec1)
	];

	// Compute USD totals
	const totalLiquidityUsd = liqAmt0 * usd0 + liqAmt1 * usd1;
	const feeEarnedUsdTotal = feeLpUsd + feeMagiUsd;
	const feeEarnedUsdBreakdown: [string, string] = [
		formatNum(feeLpUsd, '$', 2),
		formatNum(feeMagiUsd, '$', 2)
	];

	// Volume = USD value of one side per swap. For HBD-paired pools (every
	// Magi pool today, since HBD is the DEX base asset per docs.magi.eco)
	// the HBD side is the canonical one — present in every swap regardless of
	// direction, priced at a stable ≈$1. For non-HBD pools (none yet) we fall
	// back to the average of both sides at their live prices.
	let volumeUsdTotal: number;
	if (sym0Lower === 'hbd') {
		volumeUsdTotal = touched0 * usd0;
	} else if (sym1Lower === 'hbd') {
		volumeUsdTotal = touched1 * usd1;
	} else {
		volumeUsdTotal = (touched0 * usd0 + touched1 * usd1) / 2;
	}

	return {
		id: poolContractId,
		contractId: poolContractId,
		pair: hbdSecond([pairSym0, pairSym1]).join(':'),
		pairSymbols: [pairSym0, pairSym1],
		displaySymbols: hbdSecond([pairSym0, pairSym1]),
		priceRatio,
		priceInverse,
		priceUsd: [formatUsdPrice(usd0), formatUsdPrice(usd1)],
		totalLiquidityUsd: formatNum(totalLiquidityUsd, '$', 2),
		totalLiquidityAssets,
		feeEarnedUsd: formatNum(feeEarnedUsdTotal, '$', 2),
		feeEarnedAssets,
		feeEarnedUsdBreakdown,
		volumeUsd: formatNum(volumeUsdTotal, '$', 2),
		volumeAssets,
		reserve0Raw,
		reserve1Raw,
		totalLpRaw,
		decimals0: dec0,
		decimals1: dec1,
		usdPrice0: usd0,
		usdPrice1: usd1,
		// Assume routable unless a registration lookup says otherwise; the
		// caller overwrites this. Keeps `mapStateToPoolRow` pure.
		routerRegistered: true
	};
}

/** Per-user view of a pool position: how much of each asset the user
 *  effectively holds in the pool, plus their LP token balance and share. */
export interface MyPoolRow {
	id: string;
	contractId: string;
	pair: string;
	pairSymbols: [string, string];
	displaySymbols: [string, string];
	lpBalance: number;
	totalLp: number;
	sharePct: number; // 0..100
	myAmounts: [string, string]; // formatted with units
	myAmountsRaw: [number, number]; // unscaled display units
	myLiquidityUsd: string;
	/** The same figure as `myLiquidityUsd`, unformatted, so callers that add
	 *  positions up (the wallet's Pools total) do not have to parse "$1,234.56"
	 *  back into a number. */
	myLiquidityUsdRaw: number;
}

/**
 * Resolve the authed user's LP positions into per-pool rows showing THEIR
 * liquidity (not global). Reads chain-state reserves and total_lp from the
 * already-fetched `pools` array — same source of truth as the global Pools
 * table — and only queries the indexer for the user's lp_balance.
 */
export async function fetchMyPoolPositions(did: string, pools: PoolRow[]): Promise<MyPoolRow[]> {
	if (!did || pools.length === 0) return [];
	const positions = await fetchUserLpPositions(did);
	if (positions.length === 0) return [];

	const poolByContract = new Map(pools.map((p) => [p.contractId, p]));

	const out: MyPoolRow[] = [];
	for (const pos of positions) {
		const pool = poolByContract.get(pos.contractId);
		if (!pool) continue; // user holds LP for a pool not currently in the loaded list
		const share = lpShare(pos.lpBalance, pool.totalLpRaw);
		const [myAmt0, myAmt1] = lpPositionAmounts(
			share,
			pool.reserve0Raw,
			pool.reserve1Raw,
			pool.decimals0,
			pool.decimals1
		);
		const myUsd = lpPositionUsd([myAmt0, myAmt1], pool.usdPrice0, pool.usdPrice1);
		out.push({
			id: pos.contractId,
			contractId: pos.contractId,
			pair: pool.pair,
			pairSymbols: pool.pairSymbols,
			displaySymbols: pool.displaySymbols,
			lpBalance: pos.lpBalance,
			totalLp: pool.totalLpRaw,
			sharePct: share * 100,
			myAmounts: [
				formatNum(myAmt0, pool.pairSymbols[0], pool.decimals0),
				formatNum(myAmt1, pool.pairSymbols[1], pool.decimals1)
			],
			myAmountsRaw: [myAmt0, myAmt1],
			myLiquidityUsd: formatNum(myUsd, '$', 2),
			myLiquidityUsdRaw: myUsd
		});
	}
	return out;
}

async function fetchSinglePool(
	contractId: string,
	fallbackSymbols: [string, string],
	range: TimeRange,
	usdPrices: { hive: number; hbd: number; btc: number },
	tokenDecimals: Record<string, number>
): Promise<PoolRow> {
	const [stateRes, reservesRes, volume, fees, liquidity] = await Promise.all([
		queryOnce(new GetStateByKeysStore(), {
			variables: { contractId, keys: [...HBD_BTC_POOL_KEYS] },
			policy: 'NetworkOnly'
		}),
		queryOnce(new GetStateByKeysStore(), {
			variables: { contractId, keys: [...RESERVE_KEYS], encoding: 'hex' },
			policy: 'NetworkOnly'
		}),
		fetchPoolVolume(contractId, range, [
			fallbackSymbols[0].toLowerCase(),
			fallbackSymbols[1].toLowerCase()
		]),
		fetchPoolFees(contractId, range),
		fetchPoolLiquidity(contractId)
	]);

	const state = { ...((stateRes.data?.getStateByKeys ?? {}) as PoolState) } as PoolState;
	// Fold decoded reserves back into the state map under the legacy
	// `reserve0`/`reserve1` keys so mapStateToPoolRow's existing
	// `parseScaled(state['reserve0'], ...)` path keeps working.
	const reservesState = (reservesRes.data?.getStateByKeys ?? {}) as PoolState;
	state['reserve0'] = hexBytesToDecimalString(reservesState['r0']);
	state['reserve1'] = hexBytesToDecimalString(reservesState['r1']);
	return mapStateToPoolRow(
		contractId,
		state,
		{ volume, fees, liquidity },
		usdPrices,
		fallbackSymbols,
		tokenDecimals
	);
}

// The pool list waits for ~5 reads per pool (state, reserves, volume, fees,
// liquidity) plus the router's registrations, and showed nothing until the
// slowest answered: ~5 s on mainnet (11-21). The last list is kept (memory,
// and localStorage for a reload) per network and range, so the page shows it
// at once and refreshes behind it, as Lumen serves its pages stale while it
// revalidates. Only for display: PoolsContent keeps Add/Remove disabled until
// the fresh rows arrive, since the add-liquidity ratio reads a row's reserves.
const POOLS_CACHE_PREFIX = 'altera.pools.v1.';
const POOLS_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const memoryPools = new Map<string, PoolRow[]>();

function poolsCacheKey(range: TimeRange): string {
	return `${POOLS_CACHE_PREFIX}${vscNetworkId}.${range}`;
}

/** The last pool list fetched for this range, or null. */
export function cachedPools(range: TimeRange): PoolRow[] | null {
	const key = poolsCacheKey(range);
	const mem = memoryPools.get(key);
	if (mem) return mem;
	try {
		const raw = globalThis.localStorage?.getItem(key);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as { ts?: number; rows?: PoolRow[] };
		if (!Array.isArray(parsed.rows) || parsed.rows.length === 0) return null;
		if (!(Date.now() - (parsed.ts ?? 0) < POOLS_CACHE_MAX_AGE_MS)) return null;
		memoryPools.set(key, parsed.rows);
		return parsed.rows;
	} catch {
		return null;
	}
}

function storePools(range: TimeRange, rows: PoolRow[]): void {
	if (rows.length === 0) return; // a failed fetch returns [], never cache that
	const key = poolsCacheKey(range);
	memoryPools.set(key, rows);
	try {
		globalThis.localStorage?.setItem(key, JSON.stringify({ ts: Date.now(), rows }));
	} catch {
		/* storage full or blocked: the memory copy still serves this visit */
	}
}

// Zag renders EVERY tab's content (inactive ones are just hidden), so the
// Pools and Custom pools tabs each mount their own PoolsContent and both
// fetch on mount. Without coalescing that doubles the whole pool load — five
// queries per pool, twice. Calls for the same range share one round-trip.
const inFlightPools = new Map<TimeRange, Promise<PoolRow[]>>();

/**
 * Settled results, briefly (L11).
 *
 * Only in-flight work was shared, so every range switch re-ran the whole
 * load — prices, the registry and five queries per pool — and flicking
 * 30d → 7d → 30d paid for the 30d load twice within a second.
 *
 * Deliberately short, and deliberately only here: `fetchPools` feeds the
 * pools TABLE and nothing else. The swap card quotes through `swapCalc`
 * against its own reads, so no quote, minimum or fee is ever computed from
 * one of these rows. `getCryptoPrices`, which this same load depends on,
 * already accepts 30s of staleness for the same screen.
 */
const POOLS_TTL_MS = 30_000;
const settledPools = new Map<TimeRange, { at: number; rows: PoolRow[] }>();

/** Drops the memo, for an explicit "refresh" or after a transaction. */
export function invalidatePools(): void {
	settledPools.clear();
}

export function fetchPools(range: TimeRange = '30d'): Promise<PoolRow[]> {
	const fresh = settledPools.get(range);
	if (fresh && Date.now() - fresh.at < POOLS_TTL_MS) return Promise.resolve(fresh.rows);

	const pending = inFlightPools.get(range);
	if (pending) return pending;
	const request = fetchPoolsUncoalesced(range)
		.then((rows) => {
			// Only a non-empty load is worth remembering: an empty result is
			// what a failed registry read returns, and caching that would
			// leave the table blank for the whole TTL.
			if (rows.length > 0) settledPools.set(range, { at: Date.now(), rows });
			return rows;
		})
		.finally(() => inFlightPools.delete(range));
	inFlightPools.set(range, request);
	return request;
}

async function fetchPoolsUncoalesced(range: TimeRange): Promise<PoolRow[]> {
	try {
		// Token decimals are needed before any row is formatted. Resolved for
		// every pool-backed token regardless of router registration: an
		// unregistered pool still has to display its reserves correctly.
		const [prices, registry, tokenDecimals] = await Promise.all([
			getCryptoPrices(),
			fetchPoolRegistry(),
			fetchTokenDecimals().catch(() => ({}) as Record<string, number>)
		]);
		const usdPrices = {
			hive: prices.hive?.usd ?? 0,
			hbd: prices.hive_dollar?.usd ?? 0,
			btc: prices.bitcoin?.usd ?? 0
		};

		if (registry.length === 0) {
			console.warn('Pool registry returned no pools from indexer');
			return [];
		}

		// Deduplicate registry entries by contractId (testnet can return duplicates)
		const seen = new Set<string>();
		const uniqueRegistry = registry.filter((entry) => {
			if (seen.has(entry.contractId)) return false;
			seen.add(entry.contractId);
			return true;
		});

		const [poolRows, registrations] = await Promise.all([
			Promise.all(
				uniqueRegistry.map((entry) =>
					fetchSinglePool(entry.contractId, entry.symbols, range, usdPrices, tokenDecimals)
				)
			),
			// One batched router read for every pool. A pool the router can't
			// reach must not offer Add liquidity — the deposit would abort.
			fetchRouterRegistrations(
				uniqueRegistry.map((entry) => ({
					contractId: entry.contractId,
					symbols: [entry.symbols[0], entry.symbols[1]] as [string, string]
				}))
			)
		]);

		const rows = poolRows.map((row) => {
			const reg = registrations.get(row.contractId);
			return {
				...row,
				routerRegistered: reg?.registered !== false,
				registrationMissing: reg?.missing,
				registrationFrom: reg?.from,
				listing: reg?.listing
			};
		});
		storePools(range, rows);
		return rows;
	} catch (err) {
		console.error('Failed to fetch pool state', err);
		return [];
	}
}
