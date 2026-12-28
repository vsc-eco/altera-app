/**
 * What a deposit from Ethereum costs, and therefore what a swap paid from
 * Ethereum actually swaps.
 *
 * DEPOSIT-PROOFFEE-1: the bridge takes `pf-<asset>` out of a deposit's credit
 * before it routes anything (account-mapping `takeDepositProofFee`, release
 * 0.21). Two consequences, and the second is the expensive one:
 *
 *  - a plain deposit credits `amount - fee`, so "credited in full" became a
 *    false promise on the deposit screen;
 *  - a swap paid from Ethereum swaps `amount - fee`, so a quote computed on the
 *    full amount sets `min_amount_out` ABOVE what the pool can pay. The swap
 *    then misses its own minimum and is sent back on Ethereum less fees. On a
 *    shallow pool, and with a copy of the same swap sent a minute later because
 *    the first appeared to have failed, that is what happened on 2026-12-26/27:
 *    24 USDC->HIVE swaps from one wallet in a day, the copies failing on
 *    slippage and refunded at ~0.4 USDC apiece, two proofs paid for each.
 *
 * The fee comes off the INPUT, so it is never a `swapFeeRows` row: those are
 * all in the asset the swap pays out. The screens show it on its own, beside
 * what is left to swap.
 *
 * Pure, so one rule is read by the deposit screen, the swap card and Review,
 * and by their tests.
 */
import { EVM_DEPOSIT_PROOF_FEE_ACTIVE } from '$lib/constants';
import { Coin } from '$lib/sendswap/utils/sendOptions';
import { Network } from '$lib/sendswap/utils/sendOptions';

/** The `pf-eth` / `pf-usdc` pair as `evmProofFee` holds it, in smallest units. */
export type EvmProofFees = { eth: number; usdc: number };

/**
 * The proving fee a deposit of `coinValue` pays, in that asset's smallest
 * units. 0 for anything that is not an EVM bridge asset, and 0 everywhere
 * while the deployed bridge still credits deposits in full
 * (EVM_DEPOSIT_PROOF_FEE_ACTIVE).
 */
export function depositProofFee(coinValue: string | undefined, fees: EvmProofFees): number {
	if (!EVM_DEPOSIT_PROOF_FEE_ACTIVE) return 0;
	if (coinValue === Coin.eth.value) return Math.max(0, Math.floor(fees.eth));
	if (coinValue === Coin.usdc.value) return Math.max(0, Math.floor(fees.usdc));
	return 0;
}

/**
 * Whether this source is an Ethereum L1 payment, and so pays a deposit's
 * proving fee: ETH or USDC coming FROM Ethereum. The same coins held on Magi
 * pay nothing — no deposit happens — and nor does any other chain.
 */
export function paysDepositProofFee(
	coinValue: string | undefined,
	networkValue: string | undefined
): boolean {
	if (networkValue !== Network.ethMainnet.value) return false;
	return coinValue === Coin.eth.value || coinValue === Coin.usdc.value;
}

/** A deposit split into what the bridge keeps and what is left. */
export type DepositSplit = {
	/** What leaves the Ethereum wallet, smallest units. */
	amount: number;
	/** The proving fee taken out of it. Never more than the amount, as the
	 *  contract clamps it (`if fee.Cmp(credit) > 0 { fee.Set(credit) }`). */
	fee: number;
	/** What is credited, or swapped: `amount - fee`, never negative. */
	net: number;
};

/**
 * How the bridge will split `amount` (smallest units). The clamp matters for
 * the quote and not for real deposits: `MaxProofFee` holds the fee at half the
 * smallest creditable deposit, and the screens refuse an amount under that
 * minimum, so a live deposit is always well above its fee. A half-typed amount
 * in the field is not, and a negative input to the pool math is a crash.
 */
export function depositSplit(amount: number, fee: number): DepositSplit {
	const gross = Number.isFinite(amount) && amount > 0 ? Math.floor(amount) : 0;
	const charged = Math.min(Math.max(0, Math.floor(fee)), gross);
	return { amount: gross, fee: charged, net: gross - charged };
}

/**
 * What a swap paid from Ethereum puts into the pool, in the input's smallest
 * units: the amount typed, less the proving fee. The quote, and with it
 * `min_amount_out`, must be computed on THIS and not on the amount.
 */
export function depositSwapInput(
	amount: number,
	coinValue: string | undefined,
	networkValue: string | undefined,
	fees: EvmProofFees
): DepositSplit {
	if (!paysDepositProofFee(coinValue, networkValue)) return depositSplit(amount, 0);
	return depositSplit(amount, depositProofFee(coinValue, fees));
}
