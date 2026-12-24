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
 *
 * A bridge that keeps its USDC price current itself (TOKEN-RATE-1; its getInfo
 * then says the gas in wei) holds less: the gas at the expected price, which it
 * quotes, with no cap of its own. The withdrawal's max_fee is the limit then.
 */
import { ETH_CHAIN_ID } from '$lib/constants';
import { Coin } from '$lib/sendswap/utils/sendOptions';
import { payoutFeeLimit } from '$lib/sendswap/utils/payoutFeeLimit';
import type { EvmPayoutGas } from './payoutFee';

/** The tip a withdrawal's fee cap leaves room for (queue.go safeGasFee), and the
 *  one a bridge from before TOKEN-RATE-1 pays. */
export const BRIDGE_GAS_TIP_WEI = 2_000_000_000n;
/** The tip a TOKEN-RATE-1 bridge pays: 20% of the base fee, 0.5 to 2 gwei. */
export function bridgeTip(baseFeeWei: bigint): bigint {
	const t = baseFeeWei / 5n;
	return t < 500_000_000n ? 500_000_000n : t > BRIDGE_GAS_TIP_WEI ? BRIDGE_GAS_TIP_WEI : t;
}
/** The bridge's gas quote when it comes from a TOKEN-RATE-1 bridge, else null. */
function newQuote(gas: EvmPayoutGas | undefined): { fee: number; wei: bigint } | null {
	return gas?.status === 'priced' && gas.wei ? { fee: gas.fee, wei: BigInt(gas.wei) } : null;
}
/** A token without a registered gas limit is sent at this many units (constants.ERC20TransferGas). */
export const ERC20_TRANSFER_GAS = 65_000;
const ONE_ETH = 10n ** 18n;

/** What a withdrawal to Ethereum costs, in the withdrawn asset's smallest units. */
export type EvmWithdrawFee = {
	asset: 'eth' | 'usdc';
	/** The gas comes out of the amount (always for USDC; ETH's Deduct box). */
	deductFee: boolean;
	/** Gas the bridge holds for the transfer. USDC not priced: the cap. ETH not priced: null. */
	held: number | null;
	/** The most it can be: the limit signed with it (`maxFee`), or, for USDC on a
	 *  bridge from before TOKEN-RATE-1, half the minimum withdrawal; null = no cap. */
	heldMax: number | null;
	/** Signed as max_fee, in wei: above it the bridge refuses the withdrawal and
	 *  nothing leaves the Magi balance. null = none. */
	maxFee?: string | null;
	/** ETH: signed as gas_limit, what the receiving address needs; null = the
	 *  bridge's default. */
	gasLimit?: number | null;
	/** What arrives on Ethereum; null = the amount less a gas not priced yet. */
	arrives: number | null;
	/** The gas is on top: the amount arrives as it is. */
	arrivesExact: boolean;
	/** About what comes back to the Magi balance after it settles; null when not priced. */
	back: number | null;
	/** The proving fee, on top. */
	proofFee: number;
	/** What leaves the Magi balance now; null = not priced. */
	debit: number | null;
	/** false: the base fee or a bridge setting is unknown: worst case or "priced when sent". */
	priced: boolean;
};
/** The USDC call sites' name for it. */
export type UsdcWithdrawFee = EvmWithdrawFee;

/**
 * @param amount        what the user withdraws, smallest units
 * @param minWithdrawal the token's minimum withdrawal (registry field 3)
 * @param proofFee      pf-usdc
 * @param gasLimit      the registry's gas limit (field 5); 0/null = the default
 * @param rate          tgr-usdc: USDC smallest units per 1 ETH; null = unknown
 * @param baseFeeWei    the current Ethereum base fee; null = unknown
 * @param quote         the bridge's own gas quote (fetchEvmPayoutGas)
 * @param usdPerUnit    dollars per USDC, for the limit; 0 = no price
 */
export function usdcWithdrawFee(
	amount: number,
	minWithdrawal: number,
	proofFee: number,
	gasLimit: number | null,
	rate: bigint | null,
	baseFeeWei: bigint | null,
	quote?: EvmPayoutGas,
	usdPerUnit = 0
): UsdcWithdrawFee {
	const heldMax = Math.floor(minWithdrawal / 2);
	const debit = amount + proofFee;
	const base = {
		asset: 'usdc' as const,
		deductFee: true,
		arrivesExact: false,
		heldMax,
		proofFee,
		debit
	};
	const q = newQuote(quote);
	if (q) {
		const limit = payoutFeeLimit({
			coin: Coin.usdc,
			amount,
			fee: q.fee,
			gasWei: q.wei.toString(),
			usdPerUnit
		});
		const held = Math.min(q.fee, amount);
		const real =
			baseFeeWei === null
				? null
				: BigInt(ERC20_TRANSFER_GAS) * (baseFeeWei + bridgeTip(baseFeeWei));
		return {
			...base,
			held,
			heldMax: limit?.units ?? null,
			maxFee: limit?.maxFee ?? null,
			arrives: amount - held,
			back:
				real === null || q.wei <= 0n
					? null
					: real >= q.wei
						? 0
						: Number((BigInt(held) * (q.wei - real)) / q.wei),
			priced: true
		};
	}
	if (rate === null || baseFeeWei === null) {
		const held = Math.min(heldMax, amount);
		return { ...base, held, arrives: amount - held, back: null, priced: false };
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
	return { ...base, held, arrives: amount - held, back, priced: true };
}

/** A plain ETH transfer's gas (constants.ETHTransferGas). */
export const ETH_TRANSFER_GAS_UNITS = 21_000;

/**
 * An ETH withdrawal of the account's own balance (handlers.go unmapETH, queue.go
 * issueQueued): sent with the gas limit the receiving address needs
 * (`sent.gasLimit`, signed as gas_limit), or without one the bridge's own (egl),
 * priced when it is sent at twice the base fee plus the 2 gwei tip.
 * With the Deduct box that comes out of the amount; without it the amount
 * arrives as it is and the gas is charged on top. With its queue empty the
 * bridge sets aside exactly that fee (immediateETHFee); a queued one first
 * holds its fee cap and returns the rest when it is sent. Once it settles,
 * what the transfer did not burn comes back (settleWithdrawalGas: an own
 * withdrawal's whole held gas is the user's).
 *
 * @param gasLimit     egl; 0 = the bridge's 21,000 default; null = not read
 * @param recipientEoa true: a plain address (21,000 gas); false/null: it may
 *                     burn the whole limit, so "back" is the least that returns
 * @param sent         the gas limit to sign for this address, the bridge's gas
 *                     quote, and dollars per ETH for the limit
 */
export function ethWithdrawFee(
	amount: number,
	proofFee: number,
	gasLimit: number | null,
	baseFeeWei: bigint | null,
	deductFee: boolean,
	recipientEoa: boolean | null,
	sent: { gasLimit?: number | null; quote?: EvmPayoutGas; usdPerUnit?: number } = {}
): EvmWithdrawFee {
	const ownLimit = sent.gasLimit ?? null;
	const common = {
		asset: 'eth' as const,
		deductFee,
		heldMax: null,
		gasLimit: ownLimit,
		proofFee,
		arrivesExact: !deductFee
	};
	if ((ownLimit === null && gasLimit === null) || baseFeeWei === null) {
		return {
			...common,
			held: null,
			arrives: deductFee ? null : amount,
			back: null,
			debit: deductFee ? amount + proofFee : null,
			priced: false
		};
	}
	const units = BigInt(ownLimit ?? (gasLimit || ETH_TRANSFER_GAS_UNITS));
	const held = units * (2n * baseFeeWei + BRIDGE_GAS_TIP_WEI);
	const burnUnits = recipientEoa === true ? BigInt(ETH_TRANSFER_GAS_UNITS) : units;
	const tip = newQuote(sent.quote) ? bridgeTip(baseFeeWei) : BRIDGE_GAS_TIP_WEI;
	const real = burnUnits * (baseFeeWei + tip);
	const limit = payoutFeeLimit({
		coin: Coin.eth,
		amount,
		fee: Number(held),
		usdPerUnit: sent.usdPerUnit ?? 0
	});
	const capped = { heldMax: limit?.units ?? null, maxFee: limit?.maxFee ?? null };
	const back = held > real ? held - real : 0n;
	const amt = BigInt(Math.round(amount));
	const proof = BigInt(Math.round(proofFee));
	if (deductFee) {
		return {
			...common,
			...capped,
			held: Number(held),
			arrives: Number(amt > held ? amt - held : 0n),
			back: Number(back),
			debit: Number(amt + proof),
			priced: true
		};
	}
	return {
		...common,
		...capped,
		held: Number(held),
		arrives: amount,
		back: Number(back),
		debit: Number(amt + held + proof),
		priced: true
	};
}

const codeCache = new Map<string, boolean>();

/**
 * Whether `address` is a plain account (no code): an ETH transfer to it burns
 * exactly 21,000 gas. A contract, or an account delegated to one (EIP-7702),
 * runs code and may burn more. null when it cannot be read.
 */
export async function fetchIsPlainAccount(address: string): Promise<boolean | null> {
	const key = address.toLowerCase();
	const hit = codeCache.get(key);
	if (hit !== undefined) return hit;
	try {
		const reown = await import('$lib/auth/reown');
		reown.initModal();
		const wagmiConfig = reown.wagmiConfig;
		if (!wagmiConfig) return null;
		const { getBytecode } = await import('@wagmi/core');
		const code = await getBytecode(wagmiConfig, {
			address: address as `0x${string}`,
			chainId: ETH_CHAIN_ID
		});
		const plain = !code || code === '0x';
		codeCache.set(key, plain);
		return plain;
	} catch (err) {
		console.error('Ethereum code read failed', err);
		return null;
	}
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

/** The figures as the withdraw screen, Review and the receipt word them. */
export function describeEvmWithdraw(
	f: EvmWithdrawFee,
	exact: (units: number) => string,
	about: (units: number) => string = exact
): { gasLabel: string; gas: string; arrives: string; back: string; proof: string; debit: string } {
	const gasLabel = f.deductFee ? 'Ethereum gas, taken from the amount' : 'Ethereum gas, on top';
	let gas: string;
	if (f.held === null) gas = 'priced when it is sent';
	else if (!f.priced && f.heldMax !== null) gas = `at most ${exact(f.heldMax)}`;
	else
		gas = `about ${about(f.held)}` + (f.heldMax !== null ? ` (at most ${exact(f.heldMax)})` : '');
	let arrives: string;
	if (f.arrivesExact && f.arrives !== null) arrives = exact(f.arrives);
	else if (f.arrives === null) arrives = 'the amount less the gas';
	else arrives = f.priced ? `about ${about(f.arrives)}` : `at least ${exact(f.arrives)}`;
	const back = f.back === null ? 'the unused part' : `about ${about(f.back)}`;
	let debit: string;
	if (f.deductFee && f.debit !== null) debit = exact(f.debit);
	else if (f.debit === null) debit = 'the amount, the gas and the proving fee';
	else debit = `about ${exact(f.debit)}`;
	return { gasLabel, gas, arrives, back, proof: exact(f.proofFee), debit };
}
