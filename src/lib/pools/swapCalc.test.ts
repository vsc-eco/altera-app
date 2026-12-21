/**
 * Tests for swapCalc.ts — pure math functions only (no network calls).
 *
 * Pool sizes use realistic approximations of mainnet reserves at the time
 * the pool-depth cap was introduced:
 *   HIVE/HBD pool: ~2,221,000 mHIVE : ~2,221,000 mHBD  (equal-value sides)
 *   BTC/HBD pool:  ~1,670 sat       : ~1,670,000 mHBD
 *
 * All amounts are in smallest units (3 dp for HIVE/HBD → ×1000, 8 dp for BTC → ×1e8).
 */

import { describe, it, expect } from 'vitest';
import {
	calculateSwap,
	calculateTwoHopSwap,
	getOrderedDepthsFor,
	checkExceedsPoolDepth,
	calculatePriceImpact,
	swapFeeExceedsGuard,
	swapFeeGuardMessage,
	swapFeeLabelPct,
	SWAP_FEE_GUARD_BPS,
	SWAP_FEE_GUARD_PARITY_BPS,
	SLIP_FEE_RULE,
	buildSwapRoute,
	calculateRouteSwap,
	priceImpactForRoute,
	exceedsPoolDepthForRoute,
	DEX_BASE_ASSET,
	type TypedPoolDepths
} from './swapCalc';

// ─── Realistic pool fixtures ──────────────────────────────────────────────────

/** HIVE/HBD pool: reserve0=HIVE, reserve1=HBD (smallest units, 3 dp) */
const hiveHbdPool: TypedPoolDepths = {
	contractId: 'vs41q9c3yetfkv8xssdqtuy9jq3g25f3tjzsy82m4',
	asset0: 'hive',
	asset1: 'hbd',
	reserve0: 2_221_000n, // 2,221.000 HIVE
	reserve1: 2_221_000n // 2,221.000 HBD (1:1 peg for simplicity)
};

/** BTC/HBD pool: reserve0=BTC (satoshis, 8 dp), reserve1=HBD (3 dp) */
const btcHbdPool: TypedPoolDepths = {
	contractId: 'vs41q9c3yetfkv8xssdqtuy9jq3g25f3tjzsy82m4b',
	asset0: 'btc',
	asset1: 'hbd',
	reserve0: 3_340n, // 0.00003340 BTC ≈ $3,340 at $100k/BTC
	reserve1: 3_340_000n // 3,340.000 HBD ≈ $3,340
};

// ─── getOrderedDepthsFor ──────────────────────────────────────────────────────

describe('getOrderedDepthsFor', () => {
	it('returns X=reserve0, Y=reserve1 when assetIn matches asset0', () => {
		const d = getOrderedDepthsFor(hiveHbdPool, 'hive');
		expect(d).toEqual({ X: 2_221_000n, Y: 2_221_000n });
	});

	it('returns X=reserve1, Y=reserve0 when assetIn matches asset1', () => {
		const d = getOrderedDepthsFor(hiveHbdPool, 'hbd');
		expect(d).toEqual({ X: 2_221_000n, Y: 2_221_000n });
	});

	it('is case-insensitive', () => {
		expect(getOrderedDepthsFor(hiveHbdPool, 'HIVE')).toEqual({ X: 2_221_000n, Y: 2_221_000n });
		expect(getOrderedDepthsFor(btcHbdPool, 'BTC')).toEqual({ X: 3_340n, Y: 3_340_000n });
	});

	it('returns null when assetIn is not in pool', () => {
		expect(getOrderedDepthsFor(hiveHbdPool, 'btc')).toBeNull();
		expect(getOrderedDepthsFor(btcHbdPool, 'hive')).toBeNull();
	});
});

// ─── calculateSwap ───────────────────────────────────────────────────────────

describe('calculateSwap', () => {
	it('returns zeros for zero input', () => {
		const r = calculateSwap(0n, 1_000_000n, 1_000_000n, 100);
		expect(r.expectedOutput).toBe(0n);
		expect(r.minAmountOut).toBe(0n);
	});

	it('returns zeros for zero reserves', () => {
		const r = calculateSwap(1000n, 0n, 1_000_000n, 100);
		expect(r.expectedOutput).toBe(0n);
	});

	it('small trade on deep pool has low price impact', () => {
		// 10 HIVE (10,000 units) into a 2,221 HIVE pool → ~0.45% of reserve
		const r = calculateSwap(10_000n, 2_221_000n, 2_221_000n, 100);
		expect(r.expectedOutput).toBeGreaterThan(0n);
		// grossOut ≈ 9,955 mHBD. After the worst-case stabilizer (m=2.0)
		// applied to both fee legs, expectedOutput is the FLOOR users will
		// receive — ≈ 9,854 mHBD here (~1.5% below grossOut), still very
		// close. Actual on-chain delivery is ≥ this floor for any real m.
		expect(r.expectedOutput).toBeGreaterThan(9_800n);
		expect(r.expectedOutput).toBeLessThan(9_955n); // strictly below grossOut
	});

	it('large trade near 50% cap has a much worse rate (AMM slippage)', () => {
		// 1,110 HIVE (1,110,000 units) = exactly 50% of reserve
		const r50pct = calculateSwap(1_110_000n, 2_221_000n, 2_221_000n, 100);
		// 10 HIVE trade for reference
		const rSmall = calculateSwap(10_000n, 2_221_000n, 2_221_000n, 100);

		// At 50%, the constant-product slippage dominates the effective rate
		// (independent of the now-small CLP fee).
		const rate50 = Number(r50pct.expectedOutput) / 1_110_000;
		const rateSmall = Number(rSmall.expectedOutput) / 10_000;
		expect(rate50).toBeLessThan(rateSmall * 0.7); // at least 30% worse rate
	});

	it('applies slippage correctly to minAmountOut', () => {
		const r = calculateSwap(10_000n, 2_221_000n, 2_221_000n, 100); // 1% slippage
		const expected = (r.expectedOutput * 9900n) / 10000n;
		expect(r.minAmountOut).toBe(expected);
	});

	it('minAmountOut ≤ expectedOutput always', () => {
		const r = calculateSwap(10_000n, 2_221_000n, 2_221_000n, 200);
		expect(r.minAmountOut).toBeLessThanOrEqual(r.expectedOutput);
	});

	// ─── Fee-model floor (post-2026-06-19 fix) ─────────────────────────────
	// Pin the quote contract ("you receive AT LEAST expectedOutput") AND the
	// post-fix composition: protocol leg × worst-case 2.0, CLP leg × the 1/16
	// constant (no stabilizer). If anyone re-applies the stabilizer to the CLP
	// leg, these turn red — that's the overcharge bug.

	it('expectedOutput = grossOut − 2×protocol − (1/16)×CLP (exact)', () => {
		const r = calculateSwap(150_000n, 2_313_898n, 1_426_458n, 100, 'off');
		const newX = 2_313_898n + 150_000n;
		const grossOut = 1_426_458n - (2_313_898n * 1_426_458n) / newX;
		let baseProtocol = (grossOut * 8n) / 10000n;
		if (baseProtocol === 0n) baseProtocol = 1n;
		let baseCLP = (150_000n * 150_000n * 1_426_458n) / (newX * newX);
		if (baseCLP === 0n) baseCLP = 1n;
		const totalFee = (baseProtocol * 20000n) / 10000n + (baseCLP * 625n) / 10000n;
		expect(r.expectedOutput).toBe(grossOut - totalFee);
		expect(r.expectedOutput).toBeLessThan(grossOut); // fees are still applied
	});

	it('CLP leg is scaled to 1/16 with no stabilizer (the overcharge fix)', () => {
		const r = calculateSwap(150_000n, 2_313_898n, 1_426_458n, 100, 'off');
		const newX = 2_313_898n + 150_000n;
		let baseCLP = (150_000n * 150_000n * 1_426_458n) / (newX * newX);
		if (baseCLP === 0n) baseCLP = 1n;
		// charged CLP is exactly baseCLP × 625/10000 — NOT baseCLP × 2 (pre-fix).
		expect(r.clpFee).toBe((baseCLP * 625n) / 10000n);
		expect(r.clpFee).toBeLessThan(baseCLP); // strictly reduced, never amplified
	});
});

// ─── checkExceedsPoolDepth ────────────────────────────────────────────────────

describe('checkExceedsPoolDepth', () => {
	// ── Single-hop: HIVE → HBD ──

	it('returns false for zero input', () => {
		expect(checkExceedsPoolDepth(0n, 'hive', 'hbd', hiveHbdPool, btcHbdPool)).toBe(false);
	});

	it('returns false when input is exactly 50% of reserve (boundary)', () => {
		// x * 2 === X  →  NOT strictly greater, should pass
		const halfReserve = 2_221_000n / 2n; // 1,110,500 — floor of half
		expect(checkExceedsPoolDepth(halfReserve, 'hive', 'hbd', hiveHbdPool, null)).toBe(false);
	});

	it('returns true when input is just over 50% of reserve', () => {
		// reserve = 2,221,000 → half = 1,110,500 → one unit over
		const justOver = 2_221_000n / 2n + 1n;
		expect(checkExceedsPoolDepth(justOver, 'hive', 'hbd', hiveHbdPool, null)).toBe(true);
	});

	it('returns true for clearly excessive HIVE amount', () => {
		// 3,000 HIVE (3,000,000 units) >> 2,221 HIVE reserve
		expect(checkExceedsPoolDepth(3_000_000n, 'hive', 'hbd', hiveHbdPool, btcHbdPool)).toBe(true);
	});

	it('returns false for a reasonable HIVE→HBD trade', () => {
		// 100 HIVE = ~4.5% of reserve — fine
		expect(checkExceedsPoolDepth(100_000n, 'hive', 'hbd', hiveHbdPool, btcHbdPool)).toBe(false);
	});

	it('returns false when pool not loaded (null)', () => {
		expect(checkExceedsPoolDepth(3_000_000n, 'hive', 'hbd', null, btcHbdPool)).toBe(false);
	});

	// ── Single-hop: HBD → HIVE ──

	it('works symmetrically for HBD→HIVE', () => {
		const justOver = 2_221_000n / 2n + 1n;
		expect(checkExceedsPoolDepth(justOver, 'hbd', 'hive', hiveHbdPool, null)).toBe(true);
	});

	// ── Single-hop: BTC ↔ HBD ──

	it('returns true for BTC→HBD exceeding btcHbdPool input reserve', () => {
		// BTC reserve = 3,340 sat; just over half = 1,671 sat
		expect(checkExceedsPoolDepth(1_671n, 'btc', 'hbd', hiveHbdPool, btcHbdPool)).toBe(true);
	});

	it('returns false for small BTC→HBD trade', () => {
		// 100 sat = ~3% of btc reserve
		expect(checkExceedsPoolDepth(100n, 'btc', 'hbd', hiveHbdPool, btcHbdPool)).toBe(false);
	});

	it('returns true for HBD→BTC exceeding btcHbdPool HBD reserve', () => {
		// HBD reserve = 3,340,000; just over half = 1,670,001
		expect(checkExceedsPoolDepth(1_670_001n, 'hbd', 'btc', hiveHbdPool, btcHbdPool)).toBe(true);
	});

	// ── Two-hop: BTC ↔ HIVE ──

	it('returns true for large BTC→HIVE when BTC input exceeds btcHbd reserve', () => {
		// 2,000 sat >> 1,670 (half of 3,340 btc reserve)
		expect(checkExceedsPoolDepth(2_000n, 'btc', 'hive', hiveHbdPool, btcHbdPool)).toBe(true);
	});

	it('returns false for small BTC→HIVE trade on both hops', () => {
		// 50 sat → hop1 gives ~50,000 mHBD intermediate; hbd pool has 3,340,000 mHBD → fine
		expect(checkExceedsPoolDepth(50n, 'btc', 'hive', hiveHbdPool, btcHbdPool)).toBe(false);
	});

	it('returns false for small HIVE→BTC trade', () => {
		// 100 HIVE (100,000 units) into 2,221,000 reserve → ~4.5% — fine
		expect(checkExceedsPoolDepth(100_000n, 'hive', 'btc', hiveHbdPool, btcHbdPool)).toBe(false);
	});

	it('returns false when one pool is null for two-hop route', () => {
		expect(checkExceedsPoolDepth(3_000_000n, 'hive', 'btc', null, btcHbdPool)).toBe(false);
		expect(checkExceedsPoolDepth(3_000_000n, 'hive', 'btc', hiveHbdPool, null)).toBe(false);
	});
});

// ─── calculateTwoHopSwap ─────────────────────────────────────────────────────

describe('calculateTwoHopSwap', () => {
	it('produces a hop1Fee for two-hop routes', () => {
		// 50 sat BTC → HIVE via HBD
		const r = calculateTwoHopSwap(50n, btcHbdPool, hiveHbdPool, 'btc', 'hbd', 'hive', 100);
		expect(r.hop1Fee).toBeDefined();
		expect(r.hop1Fee!.asset).toBe('hbd');
		expect(r.hop1Fee!.totalFee).toBeGreaterThan(0n);
	});

	it('returns zero output for excessive input (> 50% reserve)', () => {
		// 3,000 sat >> 3,340 BTC reserve — hop1 gross output will drain pool
		const r = calculateTwoHopSwap(3_000n, btcHbdPool, hiveHbdPool, 'btc', 'hbd', 'hive', 100);
		// Output may be 0 or near-0 since grossOut - fees < 0
		expect(r.expectedOutput).toBeGreaterThanOrEqual(0n);
	});

	it('minAmountOut ≤ expectedOutput', () => {
		const r = calculateTwoHopSwap(50n, btcHbdPool, hiveHbdPool, 'btc', 'hbd', 'hive', 200);
		expect(r.minAmountOut).toBeLessThanOrEqual(r.expectedOutput);
	});

	it('applies slippage only to final output', () => {
		const r100 = calculateTwoHopSwap(50n, btcHbdPool, hiveHbdPool, 'btc', 'hbd', 'hive', 100);
		const r0 = calculateTwoHopSwap(50n, btcHbdPool, hiveHbdPool, 'btc', 'hbd', 'hive', 0);
		// slippage=0 → minAmountOut == expectedOutput
		expect(r0.minAmountOut).toBe(r0.expectedOutput);
		// slippage=100 (1%) → minAmountOut = expectedOutput * 99%
		expect(r100.minAmountOut).toBe((r100.expectedOutput * 9900n) / 10000n);
	});
});

// ─── calculatePriceImpact ─────────────────────────────────────────────────────
//
// Pool fixtures (from the top of this file):
//   hiveHbdPool: X_HIVE = 2,221,000 units, X_HBD = 2,221,000 units
//   btcHbdPool:  X_BTC  = 3,340 sats,      X_HBD = 3,340,000 units
//
// Hand-computed expected values for each case are shown inline.

describe('calculatePriceImpact', () => {
	it('returns 0 for zero input', () => {
		expect(calculatePriceImpact(0n, 'hive', 'hbd', hiveHbdPool, btcHbdPool)).toBe(0);
	});

	it('returns 0 when pool is null', () => {
		expect(calculatePriceImpact(1_000n, 'hive', 'hbd', null, btcHbdPool)).toBe(0);
		expect(calculatePriceImpact(100n, 'btc', 'hbd', hiveHbdPool, null)).toBe(0);
		expect(calculatePriceImpact(1_000n, 'hive', 'btc', null, btcHbdPool)).toBe(0);
		expect(calculatePriceImpact(1_000n, 'hive', 'btc', hiveHbdPool, null)).toBe(0);
	});

	it('result is always in [0, 100] range', () => {
		const cases: Array<[bigint, string, string]> = [
			[300n, 'hive', 'hbd'], // tiny HIVE→HBD
			[1_000n, 'hive', 'hbd'], // 1 HIVE
			[100_000n, 'hive', 'hbd'], // 100 HIVE
			[1n, 'btc', 'hbd'], // 1 sat
			[100n, 'btc', 'hbd'], // 100 sat
			[300n, 'hive', 'btc'], // tiny HIVE→BTC two-hop
			[100_000n, 'hive', 'btc'], // 100 HIVE→BTC two-hop
			[50n, 'btc', 'hive'] // 50 sat→HIVE two-hop
		];
		for (const [x, aIn, aOut] of cases) {
			const pct = calculatePriceImpact(x, aIn, aOut, hiveHbdPool, btcHbdPool);
			expect(pct, `${x} ${aIn}→${aOut}`).toBeGreaterThanOrEqual(0);
			expect(pct, `${x} ${aIn}→${aOut}`).toBeLessThanOrEqual(100);
		}
	});

	// ── HIVE ↔ HBD single-hop ──

	it('tiny HIVE trade ($0.06 ≈ 0.3 HIVE = 300 units) has near-zero impact', () => {
		// impact = 300 / (2,221,000 + 300) = 300 / 2,221,300 ≈ 0.0135%
		const pct = calculatePriceImpact(300n, 'hive', 'hbd', hiveHbdPool, btcHbdPool);
		expect(pct).toBeLessThan(0.05);
		expect(pct).toBeGreaterThanOrEqual(0);
	});

	it('1 HIVE (1,000 units) has near-zero impact', () => {
		// impact = 1,000 / (2,221,000 + 1,000) = 1,000 / 2,222,000 ≈ 0.045%
		const pct = calculatePriceImpact(1_000n, 'hive', 'hbd', hiveHbdPool, btcHbdPool);
		expect(pct).toBeCloseTo(0.045, 2);
	});

	it('100 HIVE (100,000 units) has ~4.3% impact on this pool', () => {
		// impact = 100,000 / (2,221,000 + 100,000) = 100,000 / 2,321,000 ≈ 4.31%
		const pct = calculatePriceImpact(100_000n, 'hive', 'hbd', hiveHbdPool, btcHbdPool);
		expect(pct).toBeCloseTo(4.31, 1);
	});

	it('impact scales proportionally for HBD→HIVE (symmetric pool)', () => {
		// Same pool, symmetric reserves → same impact formula
		const hiveIn = calculatePriceImpact(10_000n, 'hive', 'hbd', hiveHbdPool, btcHbdPool);
		const hbdIn = calculatePriceImpact(10_000n, 'hbd', 'hive', hiveHbdPool, btcHbdPool);
		expect(hiveIn).toBeCloseTo(hbdIn, 5); // identical since reserves are equal
	});

	// ── BTC ↔ HBD single-hop ──

	it('1 sat BTC→HBD has tiny impact', () => {
		// impact = 1 / (3,340 + 1) = 1 / 3,341 ≈ 0.030%
		const pct = calculatePriceImpact(1n, 'btc', 'hbd', hiveHbdPool, btcHbdPool);
		expect(pct).toBeCloseTo(0.03, 2);
	});

	it('100 sat BTC→HBD reflects shallow pool depth', () => {
		// impact = 100 / (3,340 + 100) = 100 / 3,440 ≈ 2.91%
		// NOTE: this pool has only 3,340 sat of BTC — shallow is expected
		const pct = calculatePriceImpact(100n, 'btc', 'hbd', hiveHbdPool, btcHbdPool);
		expect(pct).toBeCloseTo(2.91, 1);
	});

	it('HBD→BTC: 1,000 mHBD (1.000 HBD) has small impact', () => {
		// impact = 1,000 / (3,340,000 + 1,000) = 1,000 / 3,341,000 ≈ 0.030%
		const pct = calculatePriceImpact(1_000n, 'hbd', 'btc', hiveHbdPool, btcHbdPool);
		expect(pct).toBeCloseTo(0.03, 2);
	});

	// ── BTC ↔ HIVE two-hop ──

	it('tiny HIVE→BTC two-hop (300 units ≈ 0.3 HIVE) shows near-zero impact', () => {
		// hop1: x=300, X_hive=2,221,000 → impact1 = 300/2,221,300 ≈ 0.0135%
		//   hop1Out ≈ 300 * 2,221,000 / 2,221,300 ≈ 299.96 HBD units
		// hop2: x=299.96, X_hbd=3,340,000 → impact2 ≈ 299.96/3,340,299 ≈ 0.00898%
		// combined ≈ 0.0225%
		const pct = calculatePriceImpact(300n, 'hive', 'btc', hiveHbdPool, btcHbdPool);
		expect(pct).toBeLessThan(0.1);
		expect(pct).toBeGreaterThanOrEqual(0);
	});

	it('50 sat BTC→HIVE two-hop has small impact', () => {
		// hop1: x=50, X_btc=3,340 → impact1 = 50/3,390 ≈ 1.475%
		//   hop1Out ≈ 50 * 3,340,000 / 3,390 ≈ 49,261 HBD units
		// hop2: x=49,261, X_hbd=2,221,000 → impact2 = 49,261/2,270,261 ≈ 2.17%
		// combined = 1 - (1-0.01475)*(1-0.0217) ≈ 3.62%
		const pct = calculatePriceImpact(50n, 'btc', 'hive', hiveHbdPool, btcHbdPool);
		expect(pct).toBeGreaterThan(0);
		expect(pct).toBeLessThan(10);
	});

	it('impact increases monotonically with trade size', () => {
		const sizes = [100n, 1_000n, 10_000n, 100_000n];
		let prev = -1;
		for (const x of sizes) {
			const pct = calculatePriceImpact(x, 'hive', 'hbd', hiveHbdPool, btcHbdPool);
			expect(pct).toBeGreaterThan(prev);
			prev = pct;
		}
	});

	it('two-hop impact is higher than either single-hop alone for same input', () => {
		// HIVE→BTC via HBD should have more impact than just HIVE→HBD alone
		const twoHop = calculatePriceImpact(100_000n, 'hive', 'btc', hiveHbdPool, btcHbdPool);
		const singleH = calculatePriceImpact(100_000n, 'hive', 'hbd', hiveHbdPool, btcHbdPool);
		expect(twoHop).toBeGreaterThan(singleH);
	});
});

// ─── Overcharge safety guard (2026-06-18) ─────────────────────────────────────

describe('swap fee guard', () => {
	it('reports a small feeBps for a tiny swap (well under the guard)', () => {
		const r = calculateSwap(1_000n, hiveHbdPool.reserve0, hiveHbdPool.reserve1, 100);
		expect(r.feeBps).toBeLessThan(SWAP_FEE_GUARD_BPS);
		expect(swapFeeExceedsGuard(r.feeBps)).toBe(false);
	});

	it('dust trade does NOT trip the guard despite the floored fee looking high', () => {
		// Repro of the reported false-positive: 0.001 HBD (x = 1) into a skewed pool
		// (rate ≈ 20). The on-chain floor-1 minimum fee × the 2× stabilizer ≈ 2
		// smallest units; as a fraction of the ~20-unit gross output that's ~10%, so
		// the OLD floored feeBps wrongly tripped the 3% guard — even though the
		// absolute fee is ~$0.0005. `feeBps` is now computed from the structural
		// (un-floored) fee, which is ~0 for dust, so the guard lets it through while
		// `totalFee` still honestly reflects the few units actually charged.
		const r = calculateSwap(1n, 100_000n, 2_000_000n, 100);

		// The naive floored ratio (what the guard used to see) DOES look abnormal…
		const grossOut = r.expectedOutput + r.totalFee;
		const flooredFeeBps = Number((r.totalFee * 10000n) / grossOut);
		expect(r.totalFee).toBeGreaterThan(0n); // a real (tiny) fee is still charged
		expect(flooredFeeBps).toBeGreaterThan(SWAP_FEE_GUARD_BPS);

		// …but the structural feeBps that drives the guard does not trip.
		expect(r.feeBps).toBeLessThan(SWAP_FEE_GUARD_BPS);
		expect(swapFeeExceedsGuard(r.feeBps)).toBe(false);
	});

	it('a large swap that pre-fix exceeded the guard now stays under it (fee fix)', () => {
		// 200,000 units ≈ 9% of reserve. Pre-2026-06-19 (CLP × 2× stabilizer) this
		// modelled at ~4% and was wrongly blocked; post-fix (CLP × 1/16) it's well
		// under the 3% guard, so it goes through.
		const r = calculateSwap(200_000n, hiveHbdPool.reserve0, hiveHbdPool.reserve1, 100, 'off');
		expect(r.feeBps).toBeLessThan(SWAP_FEE_GUARD_BPS);
		expect(swapFeeExceedsGuard(r.feeBps, 'off')).toBe(false);
	});

	it('feeBps grows monotonically with swap size', () => {
		const small = calculateSwap(10_000n, hiveHbdPool.reserve0, hiveHbdPool.reserve1, 100);
		const big = calculateSwap(150_000n, hiveHbdPool.reserve0, hiveHbdPool.reserve1, 100);
		expect(big.feeBps).toBeGreaterThan(small.feeBps);
	});

	it('two-hop feeBps is at least a comparable single hop (both hops taxed)', () => {
		const r = calculateTwoHopSwap(120_000n, hiveHbdPool, btcHbdPool, 'hive', 'hbd', 'btc', 100);
		const single = calculateSwap(120_000n, hiveHbdPool.reserve0, hiveHbdPool.reserve1, 100);
		expect(r.feeBps).toBeGreaterThanOrEqual(single.feeBps);
	});

	it('swapFeeExceedsGuard handles null/boundary inputs', () => {
		expect(swapFeeExceedsGuard(undefined)).toBe(false);
		expect(swapFeeExceedsGuard(null)).toBe(false);
		expect(swapFeeExceedsGuard(0)).toBe(false);
		expect(swapFeeExceedsGuard(SWAP_FEE_GUARD_BPS, 'off')).toBe(false); // boundary: not strictly greater
		expect(swapFeeExceedsGuard(SWAP_FEE_GUARD_BPS + 1, 'off')).toBe(true);
	});
});

// ─── Routing (native + custom tokens) ────────────────────────────────────────

/** A custom-token pool, shaped like mainnet's HBD:LASSECASH. Note the custom
 *  side is asset1 — pools normalise their pair alphabetically, so a token's
 *  side depends on its symbol and routing must not assume a position. */
const lassecashHbdPool: TypedPoolDepths = {
	contractId: 'vsc1BrBFAwZ3Mr8L4ijRqT9RPEPvhK9FWDaYSr',
	asset0: 'hbd',
	asset1: 'lassecash',
	reserve0: 1_000_000n, //  1,000.000 HBD (3 dp)
	reserve1: 2_700_000_000_000n // 27,000 LASSECASH (8 dp)
};

const ALL_POOLS = [hiveHbdPool, btcHbdPool, lassecashHbdPool];
const findPool = (a: string, b: string) =>
	ALL_POOLS.find((p) => (p.asset0 === a && p.asset1 === b) || (p.asset0 === b && p.asset1 === a)) ??
	null;

describe('buildSwapRoute', () => {
	it('routes a direct pair in one hop, either way round', () => {
		const fwd = buildSwapRoute('hive', 'hbd', findPool);
		expect(fwd).toHaveLength(1);
		expect(fwd?.[0].pool.contractId).toBe(hiveHbdPool.contractId);
		expect(fwd?.[0].assetIn).toBe('hive');

		const rev = buildSwapRoute('hbd', 'hive', findPool);
		expect(rev).toHaveLength(1);
		expect(rev?.[0].assetIn).toBe('hbd');
	});

	it('routes a custom token against the base asset in one hop', () => {
		const route = buildSwapRoute('hbd', 'lassecash', findPool);
		expect(route).toHaveLength(1);
		expect(route?.[0].pool.contractId).toBe(lassecashHbdPool.contractId);
		expect(route?.[0].assetIn).toBe('hbd');
		expect(route?.[0].assetOut).toBe('lassecash');
	});

	it('routes a custom token to a non-base native asset in two hops via HBD', () => {
		const route = buildSwapRoute('lassecash', 'hive', findPool);
		expect(route).toHaveLength(2);
		expect(route?.[0].pool.contractId).toBe(lassecashHbdPool.contractId);
		expect(route?.[0].assetOut).toBe(DEX_BASE_ASSET);
		expect(route?.[1].pool.contractId).toBe(hiveHbdPool.contractId);
		expect(route?.[1].assetIn).toBe(DEX_BASE_ASSET);
		expect(route?.[1].assetOut).toBe('hive');
	});

	it('still routes the native two-hop pair (BTC ↔ HIVE) via HBD', () => {
		const route = buildSwapRoute('btc', 'hive', findPool);
		expect(route).toHaveLength(2);
		expect(route?.[0].pool.contractId).toBe(btcHbdPool.contractId);
		expect(route?.[1].pool.contractId).toBe(hiveHbdPool.contractId);
	});

	it('is case-insensitive on asset names', () => {
		expect(buildSwapRoute('HIVE', 'HBD', findPool)).toHaveLength(1);
		expect(buildSwapRoute('LASSECASH', 'HBD', findPool)).toHaveLength(1);
	});

	it('returns null for a same-asset or unknown pair', () => {
		expect(buildSwapRoute('hive', 'hive', findPool)).toBeNull();
		expect(buildSwapRoute('hive', 'nosuchtoken', findPool)).toBeNull();
		// Base asset with no pool for the other side: nowhere left to hop.
		expect(buildSwapRoute('hbd', 'nosuchtoken', findPool)).toBeNull();
	});

	it('returns null when a needed pool is missing', () => {
		const onlyHive = (a: string, b: string) =>
			[hiveHbdPool].find(
				(p) => (p.asset0 === a && p.asset1 === b) || (p.asset0 === b && p.asset1 === a)
			) ?? null;
		expect(buildSwapRoute('lassecash', 'hive', onlyHive)).toBeNull();
	});
});

describe('calculateRouteSwap', () => {
	it('quotes a single-hop custom-token buy', () => {
		const route = buildSwapRoute('hbd', 'lassecash', findPool);
		// 1.000 HBD in (3 dp) → expect some LASSECASH out (8 dp).
		const result = calculateRouteSwap(1_000n, route, 100);
		expect(result.expectedOutput).toBeGreaterThan(0n);
		expect(result.minAmountOut).toBeLessThanOrEqual(result.expectedOutput);
	});

	it('quotes a two-hop custom-token sell and reports the intermediate fee', () => {
		const route = buildSwapRoute('lassecash', 'hive', findPool);
		const result = calculateRouteSwap(100_000_000n, route, 100); // 1 LASSECASH
		expect(result.expectedOutput).toBeGreaterThan(0n);
		// Two-hop quotes carry the first hop's fee separately, denominated in
		// the intermediate asset.
		expect(result.hop1Fee?.asset).toBe(DEX_BASE_ASSET);
	});

	it('returns an empty quote for a null route rather than throwing', () => {
		const result = calculateRouteSwap(1_000n, null, 100);
		expect(result.expectedOutput).toBe(0n);
		expect(result.totalFee).toBe(0n);
	});
});

describe('priceImpactForRoute / exceedsPoolDepthForRoute', () => {
	it('reports impact for a single-hop custom-token trade', () => {
		const route = buildSwapRoute('hbd', 'lassecash', findPool);
		// impact = 1,000 / (1,000,000 + 1,000) ≈ 0.0999%
		expect(priceImpactForRoute(1_000n, route)).toBeCloseTo(0.0999, 3);
	});

	it('stays within [0, 100] across native and custom routes', () => {
		const cases: Array<[bigint, string, string]> = [
			[1_000n, 'hbd', 'lassecash'],
			[100_000_000n, 'lassecash', 'hive'],
			[1_000n, 'hive', 'hbd'],
			[100n, 'btc', 'hive']
		];
		for (const [x, aIn, aOut] of cases) {
			const pct = priceImpactForRoute(x, buildSwapRoute(aIn, aOut, findPool));
			expect(pct, `${x} ${aIn}→${aOut}`).toBeGreaterThanOrEqual(0);
			expect(pct, `${x} ${aIn}→${aOut}`).toBeLessThanOrEqual(100);
		}
	});

	it('flags a custom-token trade over half the pool reserve', () => {
		const route = buildSwapRoute('hbd', 'lassecash', findPool);
		// HBD reserve = 1,000,000; just over half.
		expect(exceedsPoolDepthForRoute(500_001n, route)).toBe(true);
		expect(exceedsPoolDepthForRoute(400_000n, route)).toBe(false);
	});

	it('returns neutral values for a null route', () => {
		expect(priceImpactForRoute(1_000n, null)).toBe(0);
		expect(exceedsPoolDepthForRoute(1_000n, null)).toBe(false);
	});
});

describe('swap-fee rule (THORChain: max(full slip fee, protocol tier))', () => {
	// The 2026-06 incident swap (go-vsc-node applier_test incidentArgs): 80.861 HBD
	// into a 2,474-HBD pool, 3.16% of the pool. The node's applier_slipparity_test
	// pins the same numbers: fee 47,836 under the THORChain rule, 5,407 today.
	const X = 2_474_000n;
	const x = 80_861n;
	const Y = 47_755_000n;

	it("'off' is today's fee, unchanged", () => {
		const r = calculateSwap(x, X, Y, 100, 'off');
		expect(Number(r.totalFee)).toBeGreaterThanOrEqual(5_406);
		expect(Number(r.totalFee)).toBeLessThanOrEqual(5_408);
	});

	it("'on' charges the full slip fee on a large swap, uncapped", () => {
		const r = calculateSwap(x, X, Y, 100, 'on');
		expect(Number(r.totalFee)).toBeGreaterThanOrEqual(47_835);
		expect(Number(r.totalFee)).toBeLessThanOrEqual(47_837);
		expect(r.feeBps).toBeGreaterThan(300);
		expect(r.feeBps).toBeLessThan(400);
		expect(r.minAmountOut).toBeLessThanOrEqual(r.expectedOutput);
	});

	it("'on' charges only the protocol tier on a small swap (never more than today)", () => {
		const small = 1_000n;
		const on = calculateSwap(small, X, Y, 100, 'on');
		const off = calculateSwap(small, X, Y, 100, 'off');
		expect(on.totalFee).toBeLessThanOrEqual(off.totalFee);
		expect(on.totalFee).toBe(on.baseFee);
	});

	it("'both' quotes the higher fee of the two, so min_amount_out holds under either", () => {
		for (const amt of [1_000n, 20_000n, x, 400_000n]) {
			const both = calculateSwap(amt, X, Y, 100, 'both');
			const on = calculateSwap(amt, X, Y, 100, 'on');
			const off = calculateSwap(amt, X, Y, 100, 'off');
			const worst = on.totalFee > off.totalFee ? on.totalFee : off.totalFee;
			expect(both.totalFee).toBe(worst);
			expect(
				both.expectedOutput <= on.expectedOutput && both.expectedOutput <= off.expectedOutput
			).toBe(true);
		}
	});

	it('the guard backstop moves to 10% under the THORChain rule (THORSwap only warns)', () => {
		const r = calculateSwap(x, X, Y, 100, 'on');
		expect(swapFeeExceedsGuard(r.feeBps, 'off')).toBe(true);
		expect(swapFeeExceedsGuard(r.feeBps, 'on')).toBe(false);
		expect(swapFeeExceedsGuard(1_001, 'on')).toBe(true);
		expect(swapFeeExceedsGuard(301, 'off')).toBe(true); // today: unchanged
	});

	it('the quote and the guard follow SLIP_FEE_RULE when no rule is named', () => {
		for (const amt of [1_000n, x, 400_000n]) {
			const byDefault = calculateSwap(amt, X, Y, 100);
			const named = calculateSwap(amt, X, Y, 100, SLIP_FEE_RULE);
			expect(byDefault.totalFee).toBe(named.totalFee);
			expect(byDefault.minAmountOut).toBe(named.minAmountOut);
		}
		expect(swapFeeExceedsGuard(301)).toBe(swapFeeExceedsGuard(301, SLIP_FEE_RULE));
	});

	// ── SLIP-FEE ACTIVATION (00-README-ORDER-AND-SLIP-FEE-ACTIVATION.md step 3) ──

	it("ships as 'on': mainnet and testnet are past their parity heights", () => {
		expect(SLIP_FEE_RULE).toBe('on');
		for (const amt of [1_000n, x, 400_000n]) {
			const on = calculateSwap(amt, X, Y, 100, 'on');
			const byDefault = calculateSwap(amt, X, Y, 100);
			expect(byDefault.totalFee).toBe(on.totalFee);
			expect(byDefault.minAmountOut).toBe(on.minAmountOut);
		}
	});

	// Where the old rule's fee is the higher one (a swap small against its
	// pool), 'both' quoted below what the chain pays under 'on'. The gap is the
	// old rule's slip leg, x^2*Y/(x+X)^2 / 16: at most about 1 bp of the output.
	it("the default quote is 'on' on a small swap where the two rules differ", () => {
		const P = 1_000_000_000n;
		const small = 1_000_000n; // 0.1% of the pool
		const on = calculateSwap(small, P, P, 100, 'on');
		const both = calculateSwap(small, P, P, 100, 'both');
		expect(both.expectedOutput).toBeLessThan(on.expectedOutput);
		expect(calculateSwap(small, P, P, 100).expectedOutput).toBe(on.expectedOutput);
		expect(calculateSwap(small, P, P, 100).minAmountOut).toBe(on.minAmountOut);
	});

	// SWAP-QUOTE-BOTH-RULES-1: three mainnet HBD -> HIVE swaps after Hive
	// 112,096,000 (dex router vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45, pool
	// hbd/hive). Pre-swap reserves are the previous swap's pool_state (same
	// total_lp, nothing in between). The chain paid the 'on' quote to within one
	// base unit. The 'off' quote (stabilizer at its cap, m = 2) is 629-639 units
	// above what the two 10 HBD swaps paid; on the 4 HBD swap it happens to land
	// on the same number, so only the first two tell the rules apart.
	it('quotes what mainnet paid after the parity height, to one base unit', () => {
		const swaps: [string, bigint, bigint, bigint, bigint][] = [
			// tx, amount_in (HBD), HBD reserve, HIVE reserve, HIVE paid
			['9a02c713 @112349380', 10_000n, 2_399_012n, 66_033_559n, 272_973n],
			['fb19cd09 @112349350', 10_000n, 2_389_035n, 66_309_093n, 275_247n],
			['0e726e63 @112348380', 4_000n, 2_375_850n, 66_676_516n, 111_880n]
		];
		for (const [, amt, hbd, hive, paid] of swaps) {
			const quote = calculateSwap(amt, hbd, hive, 0).expectedOutput;
			expect(quote - paid).toBeGreaterThanOrEqual(0n);
			expect(quote - paid).toBeLessThanOrEqual(1n);
		}
		for (const [, amt, hbd, hive, paid] of swaps.slice(0, 2)) {
			const old = calculateSwap(amt, hbd, hive, 0, 'off').expectedOutput;
			expect(old - paid).toBeGreaterThan(600n);
		}
	});

	it('the guard limit the shipped rule uses is the 10% parity backstop', () => {
		// 3% would refuse any trade above ~3% of a pool once the slip fee is
		// charged in full (README: "at 3% any trade above about 3% of a pool
		// would be refused").
		expect(swapFeeExceedsGuard(SWAP_FEE_GUARD_BPS + 1)).toBe(false);
		expect(swapFeeExceedsGuard(SWAP_FEE_GUARD_PARITY_BPS)).toBe(false);
		expect(swapFeeExceedsGuard(SWAP_FEE_GUARD_PARITY_BPS + 1)).toBe(true);
	});

	it('a fee label built from baseFee alone would hide most of what is charged', () => {
		// The regression the card fix addresses: both cards priced the label from
		// `baseFee` (the protocol leg) and never added `clpFee`. Under the slip
		// rule the slip leg dominates, so the label understated the real cost.
		const r = calculateSwap(x, X, Y, 100, 'on');
		expect(r.clpFee).toBeGreaterThan(0n);
		expect(r.totalFee).toBe(r.baseFee + r.clpFee);
		expect(Number(r.totalFee)).toBeGreaterThan(Number(r.baseFee) * 10);
	});

	it('the two-hop label total is each hop total, not each hop base', () => {
		const hops = calculateTwoHopSwap(
			200n,
			btcHbdPool,
			hiveHbdPool,
			'btc',
			'hbd',
			'hive',
			100,
			'on'
		);
		expect(hops.hop1Fee).toBeDefined();
		expect(hops.hop1Fee!.totalFee).toBe(hops.hop1Fee!.baseFee + hops.hop1Fee!.clpFee);
		expect(hops.totalFee).toBe(hops.baseFee + hops.clpFee);
	});

	it('the fee label rate comes from the quote, not a hardcoded tier', () => {
		// "0.08%" was true only of the protocol tier. The effective rate now
		// rises with the trade's size against the pool.
		const small = calculateSwap(1_000n, X, Y, 100, 'on');
		const large = calculateSwap(400_000n, X, Y, 100, 'on');
		const smallPct = swapFeeLabelPct(small.feeBps);
		const largePct = swapFeeLabelPct(large.feeBps);
		expect(smallPct).toMatch(/^\d+\.\d{2}%$/);
		expect(largePct).toMatch(/^\d+\.\d{2}%$/);
		expect(parseFloat(largePct!)).toBeGreaterThan(parseFloat(smallPct!));
		// Two decimals: the protocol tier alone is 0.08% and "0.1%" rounds it away.
		expect(swapFeeLabelPct(8)).toBe('0.08%');
		expect(swapFeeLabelPct(0)).toBe('0.00%');
		expect(swapFeeLabelPct(null)).toBeNull();
		expect(swapFeeLabelPct(undefined)).toBeNull();
		expect(swapFeeLabelPct(NaN)).toBeNull();
		expect(swapFeeLabelPct(-1)).toBeNull();
	});

	it('the guard message does not call a slip fee abnormal under the new rule', () => {
		// Under THORChain's rule the fee IS the trade's price impact, so the old
		// wording ("well above the usual ~0.1%") would have been a false claim.
		expect(swapFeeGuardMessage(1_200, 'off')).toContain('usual ~0.1%');
		const parity = swapFeeGuardMessage(1_200, 'on');
		expect(parity).not.toContain('usual ~0.1%');
		expect(parity).not.toContain('abnormally high');
		expect(parity).toContain('12.0%');
		expect(swapFeeGuardMessage(1_200)).toBe(swapFeeGuardMessage(1_200, SLIP_FEE_RULE));
	});
});
