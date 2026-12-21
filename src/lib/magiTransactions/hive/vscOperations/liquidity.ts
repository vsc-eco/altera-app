import type { CustomJsonOperation } from '@hiveio/dhive';
import { Coin } from '$lib/sendswap/utils/sendOptions';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { vscNetworkId, DEX_ROUTER_CONTRACT_ID } from '../../../../client';
import { toChainUnits } from '$lib/currency/chainAmount';
import { ADD_LIQUIDITY_MAX_RC } from './rcSizing';
import { minLpOut, type PoolLpState } from '$lib/pools/lpQuote';

/** Native (non-mapped) assets that need a `transfer.allow` intent so the
 *  router can `HiveDraw` them from the user. Mapped assets — BTC and every
 *  Magi custom token — move via their mapping contract's `transferFrom` and
 *  don't go through intents; they need a prior allowance instead. */
function isNativeAsset(coinValue: string): boolean {
	return coinValue === Coin.hive.value || coinValue === Coin.hbd.value;
}

function buildIntents(
	amounts: { coinValue: string; rawAmount: string }[]
): Array<{ type: string; args: Record<string, string> }> {
	return amounts
		.filter((a) => isNativeAsset(a.coinValue))
		.map((a) => ({
			type: 'transfer.allow',
			args: { limit: a.rawAmount, token: a.coinValue }
		}));
}

function wrapVscCall(
	username: string,
	op: Record<string, unknown>
): CustomJsonOperation {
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

/**
 * Build the VSC custom_json op for adding liquidity. Always targets the
 * DEX router (`DEX_ROUTER_CONTRACT_ID`) with a `deposit` instruction. The
 * router pre-funds both sides:
 *   - native HIVE/HBD via HiveDraw + HiveTransfer (needs transfer.allow
 *     intents on this op)
 *   - every mapped asset — BTC and Magi custom tokens alike — via its
 *     mapping contract's transferFrom, which needs a prior `approve` to the
 *     router on THAT asset's contract. The approve must ride in the same
 *     transaction, ahead of this op; `addLiquidityTx` assembles both.
 *
 * Reference payload (asset0/asset1 in alphabetical order):
 *   { type: "deposit", version: "1.0.0",
 *     asset0: "hbd", asset1: "hive",
 *     amount0: "50000", amount1: "12345",
 *     recipient: "hive:user", min_lp_out: "2560" }
 *
 * amount0/amount1 are maximums: the router takes only what matches the
 * pool's price. min_lp_out (LP-SLIP-1) is the LP those amounts mint at
 * `pool`, the pool's chain state when signing, less 1%.
 */
export function getAddLiquidityOp(
	username: string,
	amount0: CoinAmount<Coin>,
	amount1: CoinAmount<Coin>,
	pool: PoolLpState,
	/**
	 * `addLiquidityRcLimit` of the caller's RC and the HBD this deposit pulls.
	 * A fixed limit cannot work here: the node reserves `rc_limit` minus the
	 * free RC allowance out of the caller's HBD before the intent pull, so on
	 * an account whose allowance is spent a limit this deposit cannot afford
	 * fails `insufficient balance` with the HBD plainly in the ledger.
	 * Defaults to the cap, which is what this op always declared.
	 */
	rcLimit: number = ADD_LIQUIDITY_MAX_RC
): CustomJsonOperation {
	const caller = `hive:${username}`;

	// Normalize to alphabetical pool order (asset0 < asset1) so the
	// amounts stay aligned with the correct asset after router sorting.
	let a0 = amount0.coin.value.toLowerCase();
	let a1 = amount1.coin.value.toLowerCase();
	let amt0Raw = toChainUnits(amount0);
	let amt1Raw = toChainUnits(amount1);
	if (a0 > a1) {
		[a0, a1] = [a1, a0];
		[amt0Raw, amt1Raw] = [amt1Raw, amt0Raw];
	}

	const payloadStr = JSON.stringify({
		type: 'deposit',
		version: '1.0.0',
		asset0: a0,
		asset1: a1,
		amount0: amt0Raw,
		amount1: amt1Raw,
		recipient: caller,
		min_lp_out: minLpOut(BigInt(amt0Raw), BigInt(amt1Raw), pool).toString()
	});

	const op = {
		net_id: vscNetworkId,
		caller,
		contract_id: DEX_ROUTER_CONTRACT_ID,
		action: 'execute',
		payload: payloadStr,
		rc_limit: rcLimit,
		intents: buildIntents([
			{ coinValue: a0, rawAmount: amt0Raw },
			{ coinValue: a1, rawAmount: amt1Raw }
		])
	};

	return wrapVscCall(username, op);
}

/**
 * Build the VSC custom_json op for removing liquidity. Always targets
 * the DEX router with a `withdrawal` instruction; the router calls the
 * underlying pool's `remove_liquidity` and the pool sends both
 * underlying assets back to `recipient`. No intents needed because the
 * user isn't sending assets in.
 *
 * Reference payload (asset0/asset1 in alphabetical order):
 *   { type: "withdrawal", version: "1.0.0",
 *     asset0: "hbd", asset1: "hive",
 *     lp_amount: "2594",
 *     recipient: "hive:user" }
 */
export function getRemoveLiquidityOp(
	username: string,
	lpAmount: number,
	pairSymbols: [string, string]
): CustomJsonOperation {
	const caller = `hive:${username}`;

	let a0 = pairSymbols[0].toLowerCase();
	let a1 = pairSymbols[1].toLowerCase();
	if (a0 > a1) [a0, a1] = [a1, a0];

	const payloadStr = JSON.stringify({
		type: 'withdrawal',
		version: '1.0.0',
		asset0: a0,
		asset1: a1,
		lp_amount: String(lpAmount),
		recipient: caller
	});

	const op = {
		net_id: vscNetworkId,
		caller,
		contract_id: DEX_ROUTER_CONTRACT_ID,
		action: 'execute',
		payload: payloadStr,
		// No HBD intent on a withdrawal — the pool sends both assets OUT — so
		// no HBD is reserved against RC here and the cap always applies.
		rc_limit: ADD_LIQUIDITY_MAX_RC,
		intents: [] as Array<{ type: string; args: Record<string, string> }>
	};

	return wrapVscCall(username, op);
}
