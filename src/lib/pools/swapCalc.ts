/**
 * Pool reserves, and the route a swap takes between them.
 *
 * ⚠️ **The swap arithmetic itself has moved to `$lib/calc`.** Everything that
 * multiplies — the constant-product invariant, the two fee legs, the
 * stabilizer, `min_amount_out`, price impact, the depth check — lives there
 * now, next to every other number the app works out. This module is what it
 * always should have been: the part that talks to the chain and the indexer,
 * and the part that decides WHICH pools a pair routes through.
 *
 * The calc entry points are re-exported below, so `import { calculateSwap }
 * from '$lib/pools/swapCalc'` still resolves and `swapCalcConsumers.test.ts`
 * (the drift guard that pins QuickSwap and SwapOptions to this module) keeps
 * working. New code can import either path; `$lib/calc` is the shorter one.
 *
 * Amounts are in smallest units throughout (3 dp for HIVE/HBD, 8 for BTC).
 */

import { GetStateByKeysStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { fetchPoolRegistry, fetchPoolLiquiditySnapshot } from './poolsData';
import { routerPoolFor } from './routerRegistry';
import { firstFromOtherNodes, pageThenOthers } from './stateFromNodes';
import {
	buildSwapRoute,
	type SwapHop,
	type SlipFeeRule,
	type TypedPoolDepths,
	type PoolDepths,
	DEX_BASE_ASSET,
	priceImpactForRoute,
	exceedsPoolDepthForRoute,
	setSlipFeeRule
} from '$lib/calc';

export {
	// Fee constants
	STABILIZER_CAP_BPS,
	CLP_SCALE_BPS,
	BPS_SCALE,
	PROTOCOL_FEE_BPS,
	DEX_BASE_ASSET,
	// Safety guard
	SWAP_FEE_GUARD_BPS,
	SWAP_FEE_GUARD_PARITY_BPS,
	swapFeeExceedsGuard,
	swapFeeGuardMessage,
	swapFeeGuardReason,
	swapFeeLabelPct,
	// Quote math
	calculateSwap,
	calculateTwoHopSwap,
	calculateRouteSwap,
	constantProductOut,
	feeBpsOf,
	getOrderedDepths,
	getOrderedDepthsFor,
	// Routing math
	buildSwapRoute,
	priceImpactForRoute,
	exceedsPoolDepthForRoute,
	// Readouts
	effectiveRate,
	protocolFeeUsd,
	impactLevel
} from '$lib/calc';

export type {
	SlipFeeRule,
	SwapCalcResult,
	SwapHop,
	PoolDepths,
	TypedPoolDepths,
	PoolDepthMap,
	ImpactLevel
} from '$lib/calc';

/**
 * The rule the chain charges now, on every network: 'on'. Mainnet passed its
 * PendulumSlipParityHeight (112,096,000, pinned in go-vsc-node 0.19) on
 * 2026-11-29 and testnet passed 8,582,000 before it. Three mainnet swaps after
 * the height reproduce under 'on' to one base unit, and 'off' misses the two
 * 10 HBD ones by over 600 (swapCalc.test.ts). Quoting 'both' set min_amount_out
 * below what a swap gets wherever the old rule's fee was the higher one
 * (SWAP-QUOTE-BOTH-RULES-1). 'off' and 'both' stay callable by
 * name for tests and devnets that run the old rule.
 *
 * The swap arithmetic lives in `$lib/calc`, which imports nothing, so the rule
 * is INSTALLED there rather than imported from there. This is the only place
 * that decides it; `calc.slipFeeRuleInForce()` is the only place that reads it.
 */
export const SLIP_FEE_RULE: SlipFeeRule = 'on';
setSlipFeeRule(SLIP_FEE_RULE);

/**
 * The pool contract stores reserves as big-endian `big.Int.Bytes()` under
 * short keys `r0` / `r1`. Fetching via `encoding: 'hex'` on `getStateByKeys`
 * returns the raw hex string; an empty / missing key serialises to `""` and
 * means zero.
 */
const KEY_RESERVE_0 = 'r0';
const KEY_RESERVE_1 = 'r1';

/** Decode a hex string from the chain-state observer back to a bigint.
 *  Accepts missing / empty / `0x`-prefixed input. */
function hexToBigInt(hex: unknown): bigint | null {
	if (hex == null) return null;
	if (typeof hex !== 'string') return null;
	const h = hex.startsWith('0x') ? hex.slice(2) : hex;
	if (h === '') return 0n;
	if (!/^[0-9a-fA-F]+$/.test(h)) return null;
	return BigInt('0x' + h);
}

/**
 * Current reserves of one pool contract. Callers resolve the contract ID
 * themselves (via `fetchPoolRegistry` or a selected pool).
 */
export async function fetchPoolDepths(poolContractId: string): Promise<PoolDepths | null> {
	if (!poolContractId) return null;
	try {
		const result = await queryOnce(new GetStateByKeysStore(), {
			variables: {
				contractId: poolContractId,
				keys: [KEY_RESERVE_0, KEY_RESERVE_1],
				encoding: 'hex'
			},
			policy: 'NetworkOnly'
		});
		const state = result.data?.getStateByKeys;
		if (!state) return null;

		const r0 = hexToBigInt(state[KEY_RESERVE_0]);
		const r1 = hexToBigInt(state[KEY_RESERVE_1]);
		if (r0 == null || r1 == null) return null;

		return { reserve0: r0, reserve1: r1 };
	} catch (err) {
		console.error('Failed to fetch pool depths', err);
		return null;
	}
}

/**
 * The pool contract for an asset pair (order-independent): the one the DEX
 * router swaps it through. Only when the router cannot be read, the indexer
 * registry's row for the pair (INDEXER-REGISTRY-FIRSTMATCH-1).
 */
export async function findPoolByPair(assetA: string, assetB: string): Promise<string | null> {
	const routed = await routerPoolFor(assetA, assetB);
	if (routed !== undefined) return routed;
	const a = assetA.toUpperCase();
	const b = assetB.toUpperCase();
	try {
		const registry = await fetchPoolRegistry();
		const hit = registry.find((p) => {
			const [s0, s1] = [p.symbols[0].toUpperCase(), p.symbols[1].toUpperCase()];
			return (s0 === a && s1 === b) || (s0 === b && s1 === a);
		});
		return hit?.contractId ?? null;
	} catch (err) {
		console.error('findPoolByPair failed', err);
		return null;
	}
}

/**
 * Reserves for a pair, with the asset ordering attached, from chain state.
 *
 * A swap's quote and the min_amount_out it signs come from these
 * reserves, so by default they are chain state or null. The indexer's
 * liquidity snapshot used to stand in whenever the node's state read failed:
 * mainnet 25.12 it was 0.2% to 2.6% off the chain on all seven pools (both
 * indexers alike), more than the 1% default slippage on four, so the signed
 * minimum was too high (the swap fails on chain) or too low (no protection).
 *
 * The page's own node is asked first (one 500 ms retry after a quick failure).
 * When it fails, or is slow, every other listed node is asked too and the
 * first with both reserves wins, the page node's late answer included
 * (stateFromNodes.pageThenOthers): one node failing no longer stops every swap
 * on the page, a node that never answers no longer holds the quote forever,
 * and a slow connection still gets its quote. Display-only callers (the token rates)
 * may still ask for the snapshot with `indexerFallback`: the chain-state path
 * returns null for pools whose state is not exposed via `getStateByKeys` on
 * some APIs (seen on testnet BTC:HBD).
 */
export async function fetchTypedPoolDepths(
	assetA: string,
	assetB: string,
	opts: { indexerFallback?: boolean } = {}
): Promise<TypedPoolDepths | null> {
	const a = assetA.toLowerCase();
	const b = assetB.toLowerCase();
	// Price on the pool the router swaps through (INDEXER-REGISTRY-FIRSTMATCH-1).
	// The registry row supplies its asset order; the indexer's own pick for the
	// pair is used only when the router cannot be read.
	const routed = await routerPoolFor(a, b);
	if (routed === null) return null; // the router has no pool for this pair
	const match = (rows: Awaited<ReturnType<typeof fetchPoolRegistry>>) =>
		rows.find((p) => {
			const s0 = p.symbols[0].toLowerCase();
			const s1 = p.symbols[1].toLowerCase();
			const pair = (s0 === a && s1 === b) || (s0 === b && s1 === a);
			return pair && (routed === undefined || p.contractId === routed);
		});
	// A saved list without this pool (one newer than the last visit) does not
	// stand in for a slow indexer: its answer is waited for.
	const registry = await fetchPoolRegistry({ has: (rows) => !!match(rows) }).catch(() => []);
	const entry = match(registry);
	if (!entry) return null;

	// The pool contract keeps its two assets in this order (dex init), whatever
	// order the indexer names them in.
	const [asset0, asset1] = [a, b].sort();

	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	const reserves = (state: Record<string, unknown> | null | undefined) => {
		const r0 = hexToBigInt(state?.[KEY_RESERVE_0]);
		const r1 = hexToBigInt(state?.[KEY_RESERVE_1]);
		if (r0 == null || r1 == null) throw new Error('no reserves for this pool');
		return { contractId: entry.contractId, asset0, asset1, reserve0: r0, reserve1: r1 };
	};
	// The page node, with one retry after a quick failure (a pool whose state
	// it has no reserves for is not retried: the other nodes are asked).
	const fromPage = async (): Promise<TypedPoolDepths> => {
		for (let attempt = 0; ; attempt++) {
			let state: Record<string, unknown> | null | undefined;
			try {
				const result = await queryOnce(new GetStateByKeysStore(), {
					variables: {
						contractId: entry.contractId,
						keys: [KEY_RESERVE_0, KEY_RESERVE_1],
						encoding: 'hex'
					},
					policy: 'NetworkOnly'
				});
				state = result.data?.getStateByKeys as Record<string, unknown> | null | undefined;
			} catch (err) {
				if (attempt === 0) {
					await sleep(500);
					continue;
				}
				throw err;
			}
			return reserves(state);
		}
	};
	try {
		return await pageThenOthers(fromPage(), () =>
			firstFromOtherNodes(entry.contractId, [KEY_RESERVE_0, KEY_RESERVE_1], 'hex', reserves)
		);
	} catch (err) {
		console.warn('fetchTypedPoolDepths: no listed node gave the reserves', err);
	}

	if (!opts.indexerFallback) return null;
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const snap = await fetchPoolLiquiditySnapshot(entry.contractId);
			if (!snap) return null;
			return {
				contractId: entry.contractId,
				asset0,
				asset1,
				reserve0: BigInt(Math.floor(snap.reserve0)),
				reserve1: BigInt(Math.floor(snap.reserve1))
			};
		} catch (err) {
			if (attempt === 0) {
				await sleep(500);
				continue;
			}
			console.error('fetchTypedPoolDepths indexer fallback failed after retry', err);
			return null;
		}
	}
	return null;
}

/**
 * A route from the two native pools. Kept so the native-only callers (the
 * dashboard's QuickSwap card) can stay on the two-pool signature while the
 * routing logic itself lives in one place.
 */
function nativeRoute(
	assetIn: string,
	assetOut: string,
	hiveHbdPool: TypedPoolDepths | null,
	btcHbdPool: TypedPoolDepths | null
): SwapHop[] | null {
	const pools = [hiveHbdPool, btcHbdPool].filter((p): p is TypedPoolDepths => p != null);
	return buildSwapRoute(
		assetIn,
		assetOut,
		(a, b) =>
			pools.find((p) => (p.asset0 === a && p.asset1 === b) || (p.asset0 === b && p.asset1 === a)) ??
			null
	);
}

/**
 * Price impact in percent for a native pair. Prefer `priceImpactForRoute`
 * (from `$lib/calc`) for anything that can involve a custom token.
 */
export function calculatePriceImpact(
	x: bigint,
	assetIn: string,
	assetOut: string,
	hiveHbdPool: TypedPoolDepths | null,
	btcHbdPool: TypedPoolDepths | null
): number {
	return priceImpactForRoute(x, nativeRoute(assetIn, assetOut, hiveHbdPool, btcHbdPool));
}

/**
 * True when `x` would be rejected on chain for exceeding half of an
 * input-side reserve. Prefer `exceedsPoolDepthForRoute` for custom tokens.
 */
export function checkExceedsPoolDepth(
	x: bigint,
	assetIn: string,
	assetOut: string,
	hiveHbdPool: TypedPoolDepths | null,
	btcHbdPool: TypedPoolDepths | null
): boolean {
	return exceedsPoolDepthForRoute(x, nativeRoute(assetIn, assetOut, hiveHbdPool, btcHbdPool));
}

/**
 * Resolve the route for a pair, fetching reserves as needed. Handles every
 * pair the DEX can serve, custom tokens included, without the caller knowing
 * which pools exist. Null when the pair is not tradeable.
 */
export async function resolveSwapRoute(
	assetIn: string,
	assetOut: string
): Promise<SwapHop[] | null> {
	const aIn = assetIn?.toLowerCase();
	const aOut = assetOut?.toLowerCase();
	if (!aIn || !aOut || aIn === aOut) return null;

	const direct = await fetchTypedPoolDepths(aIn, aOut);
	if (direct) return [{ pool: direct, assetIn: aIn, assetOut: aOut }];

	if (aIn === DEX_BASE_ASSET || aOut === DEX_BASE_ASSET) return null;

	const [first, second] = await Promise.all([
		fetchTypedPoolDepths(aIn, DEX_BASE_ASSET),
		fetchTypedPoolDepths(DEX_BASE_ASSET, aOut)
	]);
	if (!first || !second) return null;
	return [
		{ pool: first, assetIn: aIn, assetOut: DEX_BASE_ASSET },
		{ pool: second, assetIn: DEX_BASE_ASSET, assetOut: aOut }
	];
}
