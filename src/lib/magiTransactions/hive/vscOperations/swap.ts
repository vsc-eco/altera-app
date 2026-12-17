import { fetchAccountRc } from './rcSizing';
import { APPROVE_RC_LIMIT } from '$lib/calc';
import { SimulateContractCallsStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import type { CustomJsonOperation } from '@hiveio/dhive';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { vscNetworkId, DEX_ROUTER_CONTRACT_ID } from '../../../../client';
import { BTC_MAPPING_CONTRACT_ID, EVM_BRIDGE_CONTRACT_ID } from '$lib/constants';
import { toChainUnits } from '$lib/currency/chainAmount';
import { isNativeAsset } from '$lib/pools/assets';
import { getCryptoPrices } from '$lib/sendswap/v4v/api-types/cryptoprices';

export const ALTERA_FEE_BENEFICIARY = 'hive:altera.app';
export const ALTERA_FEE_BPS = 25;

/**
 * Master switch for the Altera exchange fee. ON (owner 12-16: "turn on
 * 0.25%"). Checked by mainnet dry run of the live router the same day: the
 * pool takes 25 bps of the final output once, two hops included, pays it to
 * the beneficiary, and checks min_amount_out after it.
 */
export const ALTERA_FEE_ACTIVE = true;

/**
 * Sources whose swap is started by a bridge, not by a router call Altera
 * signs: BTC paid on Bitcoin (the mapping contract builds the router
 * instruction from its own keys, btc-mapping mapping.go:25-41) and ETH/USDC
 * paid on Ethereum (the EVM bridge's routeDeposit, from the calldata or the
 * deposit recipient). Neither passes `beneficiary`/`ref_bps` on, so these
 * swaps pay no Altera fee and the card must not show one. Charging them is a
 * bridge change (owner's call), not something Altera can add.
 */
const BRIDGE_STARTED_SOURCES: ReadonlySet<string> = new Set([
	Network.btcMainnet.value,
	Network.ethMainnet.value
]);

/**
 * Does this swap pay the Altera fee?
 *
 * **Every swap does, while the fee is active.** Any input asset, any output
 * asset, any destination — kept on Magi included. No minimum and no cap.
 *
 * It used to be far narrower, and wrong against the policy: it charged only
 * when the output LEFT Magi, never when the output was HIVE or HBD, and never
 * for inputs other than HIVE/HBD/BTC, so ETH and custom tokens were free. It
 * also looked up a USD price to compare against a $100 threshold that had
 * already been set to 0 — a price call that could fail, on a path where
 * failing meant silently not charging.
 *
 * Charged ONCE per swap. That is the contract's doing, not ours: the pool
 * takes `ref_bps` from the swap's final output, and on a two-hop route the
 * router passes `beneficiary`/`ref_bps` on the second hop only.
 *
 * One argument only, the source network, and only to say whether the swap is
 * a router call at all (`BRIDGE_STARTED_SOURCES`): the transaction builders
 * sign router calls and pass nothing, the screens pass the pair's source. Five
 * places used to hold their own copy of a fee rule and they had drifted apart.
 */
export function swapPaysAlteraFee(fromNetwork?: string): boolean {
	return ALTERA_FEE_ACTIVE && !(fromNetwork && BRIDGE_STARTED_SOURCES.has(fromNetwork));
}

/** The fee as a percentage, for display: 0 while the switch is off and for a
 *  swap a bridge starts (`BRIDGE_STARTED_SOURCES`). */
export function alteraFeePct(fromNetwork?: string): number {
	return swapPaysAlteraFee(fromNetwork) ? ALTERA_FEE_BPS / 100 : 0;
}

/**
 * Take the fee off an output amount in smallest units.
 *
 * The contract checks `min_amount_out` AFTER the fee comes off, so the same
 * reduction has to be applied to the minimum we send and to the figures the
 * card shows — otherwise the card promises 0.25% more than the swap can pay.
 *
 * UNCONDITIONAL on purpose: whether the fee applies is `swapPaysAlteraFee()`,
 * and the caller asks that separately. `buildRouterInstruction` is TOLD
 * whether the fee applies, as a parameter, so a version of this that also
 * re-read the global switch quietly stopped scaling for it.
 */
export function applyAlteraFee(amountSmallestUnits: number): number {
	return amountSmallestUnits - Math.floor((amountSmallestUnits * ALTERA_FEE_BPS) / 10000);
}

/**
 * The same reduction for the bigint amounts the swap quote works in.
 *
 * The contract's own arithmetic (dex main.go:385-393): the FEE is floored and
 * taken off, `out - floor(out * bps / 10000)`. Flooring the remainder instead,
 * `floor(out * 9975 / 10000)`, read 1 unit under what arrives whenever the fee
 * has a fraction (mainnet dry runs 12-16: 30,382 -> 30,307 HIVE units, the old
 * formula 30,306; 5,121,604 -> 5,108,800 USDC units, old 5,108,799), and the
 * card's expected output disagreed with Review's by that unit. It is
 * non-decreasing in `out`, so as a minimum it holds exactly where the swap does.
 */
export function applyAlteraFeeBig(amountSmallestUnits: bigint): bigint {
	return amountSmallestUnits - (amountSmallestUnits * BigInt(ALTERA_FEE_BPS)) / 10000n;
}

/**
 * DEX Router — handles all swap types (HIVE/HBD, BTC/HBD, BTC/HIVE multi-hop).
 * All swaps go through the router which auto-discovers the correct pool.
 * Re-exported here for backwards compatibility with existing imports.
 */
export const SWAP_CONTRACT_ID = DEX_ROUTER_CONTRACT_ID;

/** rc_limit of a swap signed by a Hive wallet (see getHiveSwapOp), kept on
 *  Magi or paid out on Hive: 1.5x the most each kind used in the 12-17
 *  mainnet dry runs (every pair, each way, kept on Magi, paid out on Hive, and
 *  with the Hive wallet's return address). One that runs out is charged its
 *  whole limit.
 *  One hop: BTC->HBD paid out on Hive 975 (HBD->ETH from the Hive wallet
 *  952), so 1,500; the 1,400 before left the first 1.44x.
 *  Two hops: STARPRO->LASSECASH 2,112, so 3,200; the 2,400 before left a
 *  custom-to-custom swap 14% headroom. */
export const SWAP_ONE_HOP_RC_LIMIT = 1500;
export const SWAP_TWO_HOP_RC_LIMIT = 3200;
/** One hop through a custom token's pool: LASSECASH->HBD paid out on Hive
 *  1,176 (1,103 kept on Magi; HBD->LASSECASH 1,090), 1.5x of it. */
export const SWAP_CUSTOM_ONE_HOP_RC_LIMIT = 1800;
/** RC on top for a swap paid from the Hive wallet (return_address on HIVE). */
export const HIVE_RETURN_EXTRA_RC = 600;

/**
 * What a swap COSTS, as opposed to the rc_limit it is given. Measured by dry
 * run against mainnet on 12-02 for `hive:diyhub`, stable across rc_limit
 * 1,400 / 2,000 / 10,000 (a dry run reports the same `rc_used` whatever cap it
 * is given, so these are the call's real cost and not an artefact of the cap):
 *
 *   HIVE -> HBD, destination_chain HIVE, return address  410 rc_used
 *   HIVE -> HBD on Magi                                  322 rc_used
 *
 * The Hive payout adds ~90 RC, not the ~9,600 the old flat limit implied. The
 * margin covers a route costing more than the pair measured; a swap that would
 * still exceed it is caught by the node, not by a guess here.
 */
export const RC_COST_MARGIN = 1.5;
/**
 * Fallback cost when the node cannot simulate, which for a swap funded from
 * the Hive wallet is always.
 *
 * Sized from the WORST measured route, not the cheapest: the 410 above is
 * HIVE->HBD, while a one-hop BTC->HBD used 896 and a two-hop BTC->ETH used
 * 1,550 (dry runs 11-21, recorded in getHiveSwapOp below). At 1.5x those are
 * 1,344 and 2,325, so the route limits are reused — they were derived the same
 * way. Sizing these off the 410 alone would wave a dearer route through to a
 * failure on chain.
 */
export const HIVE_PAID_SWAP_ONE_HOP_RC = SWAP_ONE_HOP_RC_LIMIT;
export const HIVE_PAID_SWAP_TWO_HOP_RC = SWAP_TWO_HOP_RC_LIMIT;

/**
 * A router swap goes out only with the quote's min_amount_out. Without a quote
 * (pool prices did not load) the router would take any price, and the pool fee
 * has no cap of its own. A quote whose minimum rounds to 0 (a dust swap) is
 * still a quote; only a missing one is refused.
 */
export const SWAP_NEEDS_QUOTE_MESSAGE =
	'Prices have not loaded yet, so this swap would have no price protection. Wait a moment or retry.';

export function hasQuoteMinimum(min: string | number | undefined | null): boolean {
	if (min === undefined || min === null || min === '') return false;
	const n = Number(min);
	return Number.isFinite(n) && n >= 0;
}

/**
 * Grants the DEX router allowance to spend exactly `amount` BTC (in SATS)
 * on the mapping contract. Uses `increaseAllowance` so the allowance is
 * additive per operation and matches the liquidity/swap amount being
 * consumed, rather than approving an arbitrarily large number.
 *
 * `CoinAmount.amount` for BTC is already in SATS (decimalPlaces = 8), so
 * it's passed through as the base-unit value the contract expects.
 */
export function getBtcApproveOp(
	username: string,
	amount: CoinAmount<typeof Coin.btc>
): CustomJsonOperation {
	return getTokenApproveOp(username, BTC_MAPPING_CONTRACT_ID, amount.amount);
}

/**
 * Grants the DEX router allowance to spend `rawAmount` (smallest units) of a
 * mapped asset held on `mappingContractId`.
 *
 * Every non-native swap input needs this: the router moves the funds with
 * `transferFrom` on the mapping contract, so without an allowance the swap
 * aborts. Native HIVE/HBD skip it — they use a `transfer.allow` intent on the
 * swap op instead.
 *
 * The spender is `contract:<router-id>`, NOT the router's owner account: the
 * caller the mapping contract sees when the router calls `transferFrom` is the
 * router contract itself. `increaseAllowance` keeps the grant additive and
 * sized to the exact amount being spent rather than approving an open-ended
 * number.
 */
export function getTokenApproveOp(
	username: string,
	mappingContractId: string,
	rawAmount: number | string,
	/** Required on the EVM bridge, which holds ETH and USDC on one contract. */
	asset?: string
): CustomJsonOperation {
	const caller = `hive:${username}`;
	const op = {
		net_id: vscNetworkId,
		caller,
		contract_id: mappingContractId,
		action: 'increaseAllowance',
		payload: JSON.stringify({
			spender: `contract:${SWAP_CONTRACT_ID}`,
			amount: String(rawAmount),
			...(asset ? { asset } : {})
		}),
		rc_limit: APPROVE_RC_LIMIT,
		intents: [] as Array<{ type: string; args: Record<string, string> }>
	};
	return [
		'custom_json',
		{
			required_auths: [username],
			required_posting_auths: [],
			id: 'vsc.call',
			json: JSON.stringify(op)
		}
	];
}

/** The router's allowance for ETH or USDC, on the EVM bridge that holds both. */
export function getEvmAssetApproveOp(
	username: string,
	amount: CoinAmount<Coin>
): CustomJsonOperation {
	return getTokenApproveOp(
		username,
		EVM_BRIDGE_CONTRACT_ID,
		toChainUnits(amount),
		amount.coin.value
	);
}

/**
 * The rc_limit of a router swap signed with Hive keys (getHiveSwapOp): by
 * route for a swap kept on Magi (mainnet dry runs 11-21: one hop at most 896
 * RC, two hops 1,550; 1.5x each), 10,000 for a payout on Hive, the sized
 * payoutRcLimit for one on Bitcoin or Ethereum. A swap paid from the Hive
 * wallet (returnToHive) runs in a call the router can roll back (+403 RC on the
 * real wasm, 11-21): a HIVE input gets HIVE_RETURN_EXTRA_RC on the fixed
 * limits. An HBD input does not: the node holds rc_limit minus the free RC back
 * from an HBD draw, so a higher limit makes the draw fail; 896 + 403 still fits
 * its 1,400.
 */
export function hiveSwapRcLimit(
	assetIn: Coin,
	assetOut: Coin,
	destinationChain?: string,
	payoutRcLimit?: number,
	returnToHive?: boolean,
	/**
	 * The limit sized against an HBD input already on the Magi ledger
	 * (`hbdSwapRcLimit`), applied as a CEILING over the route's own.
	 *
	 * The route constants are caps chosen for gas, and the node reserves
	 * `rc_limit` minus the free RC allowance out of the caller's HBD before it
	 * honours the input's `transfer.allow` intent — so on an account whose
	 * allowance is spent, a cap the swap cannot afford fails `insufficient
	 * balance` with the HBD plainly in the ledger. Left out (a HIVE input, a
	 * mapped input, or a node that could not say), the route's own limit
	 * stands, exactly as before.
	 */
	hbdRcLimit?: number
): number {
	if ((destinationChain === 'BTC' || destinationChain === 'ETH') && payoutRcLimit != null) {
		return payoutRcLimit;
	}
	const twoHop =
		assetIn.value.toLowerCase() !== Coin.hbd.value &&
		assetOut.value.toLowerCase() !== Coin.hbd.value;
	// A payout on HIVE is NOT a reason for a bigger limit. It was given a flat
	// 10,000, which is an rc_limit — a cap — chosen for a BTC/ETH payout and
	// applied to every destination. Two things went wrong with that:
	//
	//  - the node holds back `rc_limit`/1000 HBD from an HBD draw once the free
	//    RC is spent (measured above: 2,000 left 20.193 of 22.193 HBD
	//    swappable), so a 10,000 limit reserved 10 HBD against a swap of any
	//    size. A 0.300 HBD swap needed 10.3 HBD on Magi to go out at all.
	//  - `hivePaidSwapRcShortfall` read the same number as the RC the account
	//    must HAVE, so it refused swaps costing a fraction of it.
	//
	// The hop-based limit covers a Hive payout: measured 410 rc_used for
	// HIVE->HBD with destination_chain HIVE and a return address, against a
	// 1,400 limit, on mainnet 12-02 — the payout adds ~90 RC over the 322 the
	// same swap costs kept on Magi, not the ~9,600 the flat limit implied. A
	// two-hop pair can settle on Hive too (BTC->HBD->HIVE), and keeps the
	// two-hop limit. The flat 10,000 stays only as the fallback for a BTC/ETH
	// payout whose `payoutRcLimit` could not be sized.
	const unsizedExternalPayout = destinationChain === 'BTC' || destinationChain === 'ETH';
	let rcLimit = unsizedExternalPayout
		? 10000
		: twoHop
			? SWAP_TWO_HOP_RC_LIMIT
			: !isNativeAsset(assetIn.value) || !isNativeAsset(assetOut.value)
				? SWAP_CUSTOM_ONE_HOP_RC_LIMIT
				: SWAP_ONE_HOP_RC_LIMIT;
	if (returnToHive && assetIn.value === Coin.hive.value) rcLimit += HIVE_RETURN_EXTRA_RC;
	// Never above what the HBD input leaves payable. A sized limit only ever
	// lowers the route's cap, so a swap with RC headroom is unchanged.
	if (hbdRcLimit != null) rcLimit = Math.min(rcLimit, hbdRcLimit);
	return rcLimit;
}

/**
 * The RC a swap paid from the Hive wallet needs before it is signed, or null
 * when the account has it (or the node cannot say: the swap goes as before).
 * Its HIVE/HBD is deposited and drawn in the same transaction, so a failure
 * before the router can send it back leaves it in the Magi balance: an HBD
 * draw fails when the account's RC is below the rc_limit (the node holds
 * rc_limit minus the free RC back from it), and any call fails when the RC is
 * below its cost. The cost of a payout on Hive is taken as the kept-on-Magi
 * route's limit (the withdrawal adds little); a payout on Bitcoin or Ethereum
 * is sized from the account's RC already.
 */
export async function hivePaidSwapRcShortfall(
	did: string,
	assetIn: Coin,
	assetOut: Coin,
	destinationChain?: string
): Promise<{ needed: number; available: number } | null> {
	if (destinationChain === 'BTC' || destinationChain === 'ETH') return null;
	const available = await fetchAccountRc(did);
	if (available == null) return null;
	const needed = await hivePaidSwapRcNeeded(did, assetIn, assetOut, destinationChain);
	if (available >= needed) return null;
	return { needed, available };
}

/**
 * What a Hive-paid swap actually COSTS in RC — measured where it can be, and a
 * measured constant where it cannot.
 *
 * This used to return `hiveSwapRcLimit(...)`, which is the call's rc_limit: a
 * CAP, not a cost. A call is charged what it uses unless it runs out, so
 * reading the cap as the requirement refused swaps costing a fraction of it —
 * a 0.300 HBD swap was told it needed 10,000 RC when the call uses ~410.
 *
 * A dry run is the honest answer, and for a swap paid from the Magi balance it
 * works. For one paid from the Hive wallet it CANNOT: the HIVE/HBD is
 * deposited in the same transaction as the call, and `simulateContractCalls`
 * covers only the call. Measured against mainnet on 12-02 with an account
 * holding no Magi HBD: with the `transfer.allow` intent the node answers
 * `ledger_error / insufficient balance`, and without it
 * `ledger_intent_error / no caller intent for: hbd`. Neither is a real
 * verdict on the swap, so a failed simulation must not be read as one.
 *
 * Hence: ask the node, and fall back to the measured cost when it cannot
 * answer. Never fall back to the rc_limit.
 */
/**
 * The `rc_used` the node reports for this swap, or null when it cannot say.
 *
 * Null for every outcome that is not a successful simulation, including a
 * failed one: the failures a Hive-paid swap produces (`ledger_error` /
 * `insufficient balance`, `ledger_intent_error` / `no caller intent`) are
 * artefacts of simulating a call whose funding op is not in the simulation,
 * not statements about the swap. Reading them as "this cannot run" would be
 * the same mistake as reading the rc_limit as the cost.
 *
 * The rc_limit sent here does not affect the answer — a dry run reports the
 * same `rc_used` whatever cap it is given (verified at 1,400 / 2,000 / 10,000)
 * — so it is sent low, to avoid the HBD hold a high one puts on the draw.
 */
export async function estimateSwapRcUsed(args: {
	did: string;
	assetIn: Coin;
	assetOut: Coin;
	destinationChain?: string;
}): Promise<number | null> {
	const { did, assetIn, assetOut, destinationChain } = args;
	const payload: Record<string, unknown> = {
		type: 'swap',
		version: '1.0.0',
		asset_in: assetIn.value.toUpperCase(),
		asset_out: assetOut.value.toUpperCase(),
		// A nominal amount: `rc_used` is the cost of the call's code path, which
		// does not scale with the size of the trade.
		amount_in: '1',
		min_amount_out: '1',
		recipient: did
	};
	if (destinationChain) {
		payload.destination_chain = destinationChain;
		payload.return_address = { chain: 'HIVE', address: did };
	}
	try {
		const res = await queryOnce(new SimulateContractCallsStore(), {
			variables: {
				account: did,
				input: {
					tx_id: `altera-rc-${Date.now()}`,
					required_auths: [did],
					calls: [
						{
							contract_id: SWAP_CONTRACT_ID,
							action: 'execute',
							payload: JSON.stringify(payload),
							rc_limit: SWAP_TWO_HOP_RC_LIMIT,
							intents: [{ type: 'transfer.allow', args: { limit: '0.001', token: assetIn.value } }]
						}
					]
				}
			},
			policy: 'NetworkOnly'
		});
		const sim = res.data?.simulateContractCalls?.[0];
		if (!sim?.success) return null;
		const used = Number(sim.rc_used);
		return Number.isFinite(used) && used > 0 ? used : null;
	} catch {
		return null;
	}
}

export async function hivePaidSwapRcNeeded(
	did: string,
	assetIn: Coin,
	assetOut: Coin,
	destinationChain?: string
): Promise<number> {
	const sim = await estimateSwapRcUsed({ did, assetIn, assetOut, destinationChain });
	if (sim != null) return Math.ceil(sim * RC_COST_MARGIN);
	const twoHop =
		assetIn.value.toLowerCase() !== Coin.hbd.value &&
		assetOut.value.toLowerCase() !== Coin.hbd.value;
	return twoHop ? HIVE_PAID_SWAP_TWO_HOP_RC : HIVE_PAID_SWAP_ONE_HOP_RC;
}

export async function getHiveSwapOp(
	username: string,
	amount: CoinAmount<Coin>,
	assetIn: Coin,
	assetOut: Coin,
	/** Smallest units of the output. Pass the exact integer string when there
	 *  is one: a Number is exact only to 2^53, and an ETH minimum (18 places)
	 *  can round up past the quote. */
	minAmountOut?: number | string,
	destinationChain?: string,
	destinationRecipient?: string,
	/** For a BTC payout: size it with `btcPayoutSwapRcLimit` (rcSizing.ts). The
	 *  payout costs ~12,000 RC since the 0.12 BTC contract, over the 10,000 used
	 *  for other destinations, so a fixed value fails it. */
	payoutRcLimit?: number,
	/** The HIVE/HBD input is deposited from Hive in this same transaction (a
	 *  swap paid from the Hive wallet, not from the Magi balance): a swap that
	 *  fails goes back to the account on Hive (the router's return_address on
	 *  HIVE), never staying in the Magi balance. */
	returnToHive?: boolean,
	/** An ETH payout's gas limit sized for its recipient (ethPayoutGasLimit). */
	payoutGasLimit?: number | null,
	/** For an HBD input drawn from the Magi balance: size it with
	 *  `hbdSwapRcLimit` (rcSizing.ts re-exports it). See `hiveSwapRcLimit`. */
	hbdRcLimit?: number
): Promise<CustomJsonOperation> {
	if (!hasQuoteMinimum(minAmountOut)) throw new Error(SWAP_NEEDS_QUOTE_MESSAGE);
	const caller = `hive:${username}`;
	const isNative = assetIn.value === Coin.hive.value || assetIn.value === Coin.hbd.value;

	// `ref_bps` is a nil check on the contract, not a zero check, so the fee is
	// disabled by omitting the field entirely rather than sending 0.
	const feeQualifies = swapPaysAlteraFee();
	// The contract validates min_amount_out AFTER the fee comes off, so scale
	// the caller's pre-fee minimum by the same bps: slippage tolerance is then
	// measured against what the user actually receives. In BigInt, never
	// Number — an ETH minimum has 18 places and a Number is exact only to 2^53.
	const minBig =
		typeof minAmountOut === 'string' && /^\d+$/.test(minAmountOut)
			? BigInt(minAmountOut)
			: minAmountOut !== undefined && Number(minAmountOut) > 0
				? BigInt(Math.trunc(Number(minAmountOut)))
				: 0n;
	const finalMinAmountOut = feeQualifies ? applyAlteraFeeBig(minBig) : minBig;

	// A swap kept on Magi, sized by its route (mainnet dry runs 11-21): one hop
	// used at most 896 RC (BTC->HBD), two hops through HBD at most 1,550
	// (BTC->ETH); 1.5x each, as a call that runs out is charged its whole
	// rc_limit. The node also keeps rc_limit/1000 HBD back from an HBD input
	// once the free RC is spent (measured: 2,000 left 20.193 of 22.193 HBD
	// swappable, 3,000 only 19.193), so the limit stays low where HBD goes in:
	// an HBD input is always one hop (1,400, below the 2,000 it had).
	const rcLimit = hiveSwapRcLimit(
		assetIn,
		assetOut,
		destinationChain,
		payoutRcLimit,
		returnToHive,
		hbdRcLimit
	);
	const payload: Record<string, string | number> = {
		type: 'swap',
		version: '1.0.0',
		asset_in: assetIn.value.toUpperCase(),
		asset_out: assetOut.value.toUpperCase(),
		amount_in: toChainUnits(amount),
		min_amount_out: finalMinAmountOut.toString(),
		recipient: destinationRecipient ?? caller
	};
	if (destinationChain) {
		payload.destination_chain = destinationChain;
	}
	if (destinationChain === 'ETH' && assetOut.value === Coin.eth.value && payoutGasLimit) {
		payload.payout_gas_limit = payoutGasLimit;
	}
	if (feeQualifies) {
		payload.beneficiary = ALTERA_FEE_BENEFICIARY;
		payload.ref_bps = ALTERA_FEE_BPS;
	}
	const body: Record<string, unknown> = { ...payload };
	if (returnToHive && isNative) {
		body.return_address = { chain: 'HIVE', address: caller };
	}
	const payloadStr = JSON.stringify(body);

	const op = {
		net_id: vscNetworkId,
		caller,
		contract_id: SWAP_CONTRACT_ID,
		action: 'execute',
		payload: payloadStr,
		rc_limit: rcLimit,
		intents: isNative
			? [
					{
						type: 'transfer.allow',
						args: { limit: amount.toAmountString(true), token: assetIn.value }
					}
				]
			: ([] as Array<{ type: string; args: Record<string, string> }>)
	};

	return [
		'custom_json',
		{
			required_auths: [username],
			required_posting_auths: [],
			id: 'vsc.call',
			json: JSON.stringify(op)
		}
	];
}
