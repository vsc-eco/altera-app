/**
 * LP-SLIP-1: OsaSwap's LP quote must match what the router and pool do on
 * chain, or the signed min_lp_out refuses good deposits (quote too high) or
 * lets bad ones through (too low). Same numbers as dex-contracts
 * tests/lp_slip_router_test.go.
 */
import { describe, expect, it } from 'vitest';
import { expectedLp, minLpOut, type PoolLpState } from './lpQuote';

const POOL: PoolLpState = { r0: 100_000n, r1: 400_000n, tlp: 200_000n };

/** The pool's own mint (dex add_liquidity) on amounts it was given. */
const poolMint = (a0: bigint, a1: bigint, s: PoolLpState) => {
	const m0 = (a0 * s.tlp) / s.r0;
	const m1 = (a1 * s.tlp) / s.r1;
	return m0 < m1 ? m0 : m1;
};

describe('expectedLp mirrors the router and the pool', () => {
	it('surplus on either side mints on the matching amounts', () => {
		expect(expectedLp(10_000n, 50_000n, POOL)).toBe(20_000n);
		expect(expectedLp(20_000n, 40_000n, POOL)).toBe(20_000n);
		expect(expectedLp(10_000n, 40_000n, POOL)).toBe(20_000n);
	});

	it('the first deposit mints sqrt(a0 * a1)', () => {
		expect(expectedLp(100_000n, 400_000n, { r0: 0n, r1: 0n, tlp: 0n })).toBe(200_000n);
		expect(expectedLp(2n, 3n, { r0: 0n, r1: 0n, tlp: 0n })).toBe(2n);
	});

	it('the mapped BTC/HBD case of the contract test', () => {
		const s = { r0: 1_000_000n, r1: 500_000n, tlp: 707_106n };
		expect(expectedLp(300_000n, 100_000n, s)).toBe(poolMint(200_000n, 100_000n, s));
	});

	it('never quotes more than the pool mints on the full amounts', () => {
		// The pool on the full amounts is the old (pre-fix) router: the new one
		// takes less of one side, so its LP can only be the same or lower.
		let seed = 7n;
		const rnd = (max: bigint) => {
			seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n;
			return (seed % max) + 1n;
		};
		for (let i = 0; i < 2000; i++) {
			const s = { r0: rnd(10n ** 12n), r1: rnd(10n ** 15n), tlp: rnd(10n ** 9n) };
			const a0 = rnd(10n ** 9n);
			const a1 = rnd(10n ** 12n);
			expect(expectedLp(a0, a1, s)).toBeLessThanOrEqual(poolMint(a0, a1, s));
		}
	});

	it('a live mainnet pool (HBD/HIVE, 12-08 18:15 CET)', () => {
		const s = { r0: 2_390_814n, r1: 66_260_303n, tlp: 12_329_834n };
		const lp = expectedLp(1_000n, 40_000n, s);
		expect(lp).toBe(poolMint(1_000n, (1_000n * s.r1) / s.r0, s));
		expect(lp).toBeGreaterThan(0n);
	});
});

describe('minLpOut', () => {
	it('is the quote less 1% by default, rounded down', () => {
		expect(minLpOut(10_000n, 50_000n, POOL)).toBe(19_800n);
		expect(minLpOut(10_000n, 50_000n, POOL, 0n)).toBe(20_000n);
		expect(minLpOut(3n, 12n, POOL)).toBe(5n); // 6 LP * 0.99 = 5.94
	});
});
