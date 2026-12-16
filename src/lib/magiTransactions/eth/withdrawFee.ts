/**
 * What a USDC withdrawal to Ethereum costs, figured the way the EVM bridge
 * charges it (account-mapping main 7581855, live on mainnet since 0.20).
 *
 * - Gas held: when the withdrawal is issued the bridge prices the most its
 *   Ethereum transaction can burn, the token's registered gas limit at twice
 *   the newest base fee plus a 2 gwei tip (queue.go issueQueued, safeGasFee),
 *   turns it into USDC at its tgr-usdc rate, rounded up, and caps it at half
 *   the minimum withdrawal (prooffee.go tokenGasFee). It always comes out of
 *   the amount: unmapERC20 never reads deduct_fee, so the screen's old
 *   "Deduct fee from amount" box changed nothing for USDC.
 * - Back later: once the withdrawal settles, the share of the held gas the
 *   transaction did not burn goes back to the Magi balance it was paid from
 *   (gas_settle.go: held x unused / max).
 * - Proving fee: charged on top of the amount (prooffee.go).
 *
 * Checked against mainnet (12-16, nonce 3, 3 USDC): held 1.5 (the cap),
 * 1.5 arrived, 1.230597 came back.
 */
import { ETH_CHAIN_ID } from '$lib/constants';

/** The bridge's tip on every withdrawal it signs (queue.go gasTipCap). */
export const BRIDGE_GAS_TIP_WEI = 2_000_000_000n;
/** A token without a registered gas limit is sent at this many units (constants.ERC20TransferGas). */
export const ERC20_TRANSFER_GAS = 65_000;
const ONE_ETH = 10n ** 18n;

export type UsdcWithdrawFee = {
	/** Gas taken from the amount now, smallest units. The cap when not priced. */
	held: number;
	/** The most it can be: half the minimum withdrawal. */
	heldMax: number;
	/** What arrives on Ethereum (amount less held). */
	arrives: number;
	/** About what comes back to the Magi balance after it settles; null when not priced. */
	back: number | null;
	/** The proving fee, on top. */
	proofFee: number;
	/** What leaves the Magi balance now: amount + proving fee. */
	debit: number;
	/** false: the base fee or the bridge's rate is unknown, so held/arrives are the worst case. */
	priced: boolean;
};

/**
 * @param amount        what the user withdraws, smallest units
 * @param minWithdrawal the token's minimum withdrawal (registry field 3)
 * @param proofFee      pf-usdc
 * @param gasLimit      the registry's gas limit (field 5); 0/null = the default
 * @param rate          tgr-usdc: USDC smallest units per 1 ETH; null = unknown
 * @param baseFeeWei    the current Ethereum base fee; null = unknown
 */
export function usdcWithdrawFee(
	amount: number,
	minWithdrawal: number,
	proofFee: number,
	gasLimit: number | null,
	rate: bigint | null,
	baseFeeWei: bigint | null
): UsdcWithdrawFee {
	const heldMax = Math.floor(minWithdrawal / 2);
	const debit = amount + proofFee;
	if (rate === null || baseFeeWei === null) {
		const held = Math.min(heldMax, amount);
		return { held, heldMax, arrives: amount - held, back: null, proofFee, debit, priced: false };
	}
	const units = BigInt(gasLimit && gasLimit > 0 ? gasLimit : ERC20_TRANSFER_GAS);
	const maxWei = units * (2n * baseFeeWei + BRIDGE_GAS_TIP_WEI);
	let held = 0;
	if (rate > 0n && maxWei > 0n) {
		const fee = (maxWei * rate + ONE_ETH - 1n) / ONE_ETH;
		held = Math.min(Number(fee), heldMax);
	}
	held = Math.min(held, amount);
	// What it really burns: a USDC transfer used 45,148 to 62,248 gas on
	// mainnet, at the base fee plus the tip. 65,000 keeps "back" on the low side.
	const realUnits = units < BigInt(ERC20_TRANSFER_GAS) ? units : BigInt(ERC20_TRANSFER_GAS);
	const realWei = realUnits * (baseFeeWei + BRIDGE_GAS_TIP_WEI);
	const back =
		held > 0 && maxWei > realWei ? Number((BigInt(held) * (maxWei - realWei)) / maxWei) : 0;
	return { held, heldMax, arrives: amount - held, back, proofFee, debit, priced: true };
}

const BASE_FEE_CACHE_MS = 30_000;
let baseFeeCache: { at: number; value: bigint } | null = null;

/**
 * The current Ethereum base fee, from the same RPC the wallet's balances use
 * (cached 30 s). The bridge prices a withdrawal from the newest header it has
 * proven, which is fetched for the withdrawal, so today's base fee is the best
 * guess. null when it cannot be read.
 */
export async function fetchEthBaseFee(): Promise<bigint | null> {
	if (baseFeeCache && Date.now() - baseFeeCache.at < BASE_FEE_CACHE_MS) return baseFeeCache.value;
	try {
		// Read off the namespace AFTER initModal(), as ethPayoutGasLimit does.
		const reown = await import('$lib/auth/reown');
		reown.initModal();
		const wagmiConfig = reown.wagmiConfig;
		if (!wagmiConfig) return null;
		const { getBlock } = await import('@wagmi/core');
		const block = await getBlock(wagmiConfig, { chainId: ETH_CHAIN_ID });
		const base = block.baseFeePerGas;
		if (base == null) return null;
		baseFeeCache = { at: Date.now(), value: base };
		return base;
	} catch (err) {
		console.error('Ethereum base fee read failed', err);
		return null;
	}
}

/** For tests. */
export function resetBaseFeeCache() {
	baseFeeCache = null;
}
