/**
 * The most a payout may pay its own chain in fees: `max_fee`, signed with the
 * swap or the withdrawal.
 *
 * What a payout costs is set when the bridge sends it, which is moments after a
 * swap paid from Magi and an hour or more after one paid with Bitcoin. Without a
 * limit it took whatever the fee was by then. The bridges refuse a payout above
 * its max_fee: the swap does not go through and the coins come back.
 *
 * Being refused is worse for the user than a fee that rose from three cents to
 * thirty, so the limit only catches a fee that matters: three times today's, or
 * 1% of what is paid out, or a dollar, whichever is most, and never above half of
 * the payout. The fee shown on screen always passes, with a quarter to spare, on
 * a payout so small that half of it is less than that. Measured over the 60 days
 * to 2026-12-24, hour by hour: an ETH payout's gas was above three times what it
 * had been two hours earlier 2.6% of the time, and above ten times 0.7%.
 */
import { Coin } from './sendOptions';

/** Times today's fee. */
export const FEE_LIMIT_TIMES = 3;
/** Of what is paid out. */
export const FEE_LIMIT_SHARE = 0.01;
/** In dollars. */
export const FEE_LIMIT_USD = 1;
/** The router and the bridges read max_fee as an int64. */
const MAX_INT64 = 9_000_000_000_000_000_000n;

export type PayoutFeeLimit = {
	/** The limit in the payout asset's smallest units, to show. */
	units: number;
	/** What is signed: sats for Bitcoin, wei of gas for ETH and for USDC. */
	maxFee: string;
};

/** Rounded up to two digits: easy to read, and short in a deposit's 128 bytes. */
export function roundUpTwoDigits(n: number): bigint {
	if (!Number.isFinite(n) || n <= 0) return 0n;
	const zeros = Math.max(0, Math.floor(Math.log10(n)) - 1);
	return BigInt(Math.ceil(n / 10 ** zeros)) * 10n ** BigInt(zeros);
}

/**
 * @param amount     what the bridge is asked to send, the fee still in it
 * @param fee        the fee now, both in the asset's smallest units; null = not read
 * @param gasWei     USDC: the same fee in wei (getInfo payout_gas_wei). A bridge
 *                   that does not report it gets no limit for USDC
 * @param usdPerUnit dollars per whole coin; 0 = no price
 * @returns null when no limit can be set: the bridge's own rule stands then
 *          (it refuses a fee above half of the payout)
 */
export function payoutFeeLimit(p: {
	coin: Coin;
	amount: number;
	fee: number | null;
	gasWei?: string | null;
	usdPerUnit: number;
}): PayoutFeeLimit | null {
	if (!(p.amount > 0)) return null;
	const half = p.amount / 2;
	const fee = p.fee != null && p.fee > 0 ? p.fee : null;
	const dollar = p.usdPerUnit > 0 ? (FEE_LIMIT_USD / p.usdPerUnit) * 10 ** p.coin.decimalPlaces : 0;
	const limit =
		fee == null
			? half
			: Math.max(
					Math.min(half, Math.max(fee * FEE_LIMIT_TIMES, p.amount * FEE_LIMIT_SHARE, dollar)),
					fee * 1.25
				);
	const units = roundUpTwoDigits(limit);
	let maxFee = units;
	if (p.coin.value === Coin.usdc.value) {
		// USDC's gas is paid in ETH: max_fee is that gas, so the limit shown in USDC
		// is turned into wei at the bridge's own rate, down, never above it.
		const wei = Number(p.gasWei ?? 0);
		if (fee == null || !(wei > 0)) return null;
		maxFee = BigInt(Math.floor((Number(units) / fee) * wei));
	}
	if (maxFee > MAX_INT64) maxFee = MAX_INT64;
	return { units: Number(units), maxFee: maxFee.toString() };
}
