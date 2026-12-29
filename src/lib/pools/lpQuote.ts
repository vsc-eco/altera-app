/**
 * LP-SLIP-1: the LP a router deposit mints, and the min_lp_out signed with it.
 *
 * The router takes only the amounts that match the pool's price, rounded down
 * (dex-router-v2 matchPoolRatio, as Uniswap V2's router does), and the pool
 * mints sqrt(a0 * a1) for the first deposit, otherwise
 * min(a0 * tlp / r0, a1 * tlp / r1) (dex add_liquidity). A minimum stops a
 * deposit that lands after the price moved, which leaves the depositor's LP
 * open to that move (a sandwich), instead of letting it through.
 */
import { GetStateByKeysStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';

/** 1%, QuickSwap's default slippage. */
export const LIQUIDITY_SLIPPAGE_BPS = 100n;

/** A pool's reserves and total LP, in the pool's asset0/asset1 order. */
export interface PoolLpState {
	r0: bigint;
	r1: bigint;
	tlp: bigint;
}

function isqrt(n: bigint): bigint {
	if (n < 2n) return n;
	let x = n;
	let y = (x + 1n) / 2n;
	while (y < x) {
		x = y;
		y = (x + n / x) / 2n;
	}
	return x;
}

/** The LP a router deposit of up to (a0, a1) mints at pool state `s`. */
export function expectedLp(a0: bigint, a1: bigint, s: PoolLpState): bigint {
	if (s.tlp === 0n || s.r0 === 0n || s.r1 === 0n) return isqrt(a0 * a1);
	let x0 = a0;
	let x1 = (a0 * s.r1) / s.r0;
	if (x1 > a1) {
		x0 = (a1 * s.r0) / s.r1;
		x1 = a1;
	}
	const m0 = (x0 * s.tlp) / s.r0;
	const m1 = (x1 * s.tlp) / s.r1;
	return m0 < m1 ? m0 : m1;
}

/** The min_lp_out for a router deposit of up to (a0, a1) at pool state `s`. */
export function minLpOut(
	a0: bigint,
	a1: bigint,
	s: PoolLpState,
	bps: bigint = LIQUIDITY_SLIPPAGE_BPS
): bigint {
	return (expectedLp(a0, a1, s) * (10_000n - bps)) / 10_000n;
}

/**
 * Whether (a0, a1) is the pool's own price, within the slippage. Matters where
 * the price means nothing: a self-listed pool starts empty and anybody can be
 * first with a cent, at any price. The router cuts a deposit down to that
 * price, and small swaps then take the depositor's side away (measured on the
 * real contracts: 99.8% of it).
 */
export function isPoolPrice(
	a0: bigint,
	a1: bigint,
	s: PoolLpState,
	bps: bigint = LIQUIDITY_SLIPPAGE_BPS
): boolean {
	if (s.tlp === 0n || s.r0 === 0n || s.r1 === 0n) return true; // the first deposit makes it
	const x = a0 * s.r1;
	const y = a1 * s.r0;
	const [low, high] = x < y ? [x, y] : [y, x];
	return low * 10_000n >= high * (10_000n - bps);
}

/** A state value read with `encoding: 'hex'`: big-endian bytes, absent = 0. */
function hexValue(v: unknown): bigint | null {
	if (v == null || v === '') return 0n;
	if (typeof v !== 'string') return null;
	const h = v.startsWith('0x') ? v.slice(2) : v;
	if (h === '') return 0n;
	if (!/^[0-9a-fA-F]+$/.test(h)) return null;
	return BigInt('0x' + h);
}

/** Read a pool's r0 / r1 / tlp from chain state. null when the read fails. */
export async function fetchPoolLpState(contractId: string): Promise<PoolLpState | null> {
	try {
		const res = await queryOnce(new GetStateByKeysStore(), {
			variables: { contractId, keys: ['r0', 'r1', 'tlp'], encoding: 'hex' },
			policy: 'NetworkOnly'
		});
		const s = res.data?.getStateByKeys as Record<string, unknown> | null | undefined;
		if (!s || typeof s !== 'object') return null;
		const r0 = hexValue(s.r0);
		const r1 = hexValue(s.r1);
		const tlp = hexValue(s.tlp);
		if (r0 == null || r1 == null || tlp == null) return null;
		return { r0, r1, tlp };
	} catch {
		return null;
	}
}
