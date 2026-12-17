/**
 * How much less a swap delivers than it costs, at market prices.
 *
 * The fee guard (calc.ts swapFeeExceedsGuard) measures a trade against its own
 * pool: the slip fee it pays for moving the pool. It cannot see a pool whose
 * price is off the market. On 12-16 the USDC:HBD pool priced 1 USDC at ~1.6 HBD
 * against ~1.21 on the market, so 6 HBD ($4.94) quoted 3.24 USDC ($3.24) with a
 * 4% fee, no warning, and about 2.6 USDC arrived on Ethereum after the bridge's
 * fees: 47% less than was paid.
 *
 * The card already prices both sides from feeds that do not read our pools
 * (v4v for HIVE/HBD/BTC, CoinGecko for ETH/USDC), so comparing the two is the
 * check. Uniswap's interface uses the same two steps for its price impact: a
 * warning from 5%, and from 15% the swap needs an explicit confirmation.
 */

/** From this loss the card and Review show a warning. */
export const VALUE_LOSS_WARN_PCT = 5;
/** From this loss Review asks the user to confirm before it signs. */
export const VALUE_LOSS_CONFIRM_PCT = 15;

/**
 * The percentage of the paid value that does not come back, or null when it
 * cannot be measured: a side has no market price (a custom token is priced from
 * its own pool, which would compare the pool with itself), or no amount yet.
 * Negative when the output is worth more than the input.
 */
export function valueLossPct(
	inUsd: number | null | undefined,
	outUsd: number | null | undefined
): number | null {
	if (inUsd == null || outUsd == null) return null;
	if (!Number.isFinite(inUsd) || !Number.isFinite(outUsd)) return null;
	if (inUsd <= 0 || outUsd < 0) return null;
	return (1 - outUsd / inUsd) * 100;
}

export type ValueLossLevel = 'none' | 'warn' | 'confirm';

/** What a measured loss asks of the screen. */
export function valueLossLevel(pct: number | null | undefined): ValueLossLevel {
	if (pct == null || !Number.isFinite(pct)) return 'none';
	if (pct >= VALUE_LOSS_CONFIRM_PCT) return 'confirm';
	if (pct >= VALUE_LOSS_WARN_PCT) return 'warn';
	return 'none';
}

/** The one wording of the warning, e.g. "You get about 34% less than you pay, at market prices." */
export function valueLossMessage(pct: number): string {
	return `You get about ${Math.round(pct)}% less than you pay, at market prices.`;
}
