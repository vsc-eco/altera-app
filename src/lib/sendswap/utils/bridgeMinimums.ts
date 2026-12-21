/**
 * The smallest amount each bridge will act on, in one place.
 *
 * Every chain Magi bridges to has a floor, and the two directions do not share
 * one: Ethereum credits a deposit from 0.001 ETH but will not send a
 * withdrawal under 0.01 ETH, and Bitcoin credits from 1,000 sats but unmaps
 * from 546. Before this module those numbers were enforced in the two deposit
 * screens and nowhere else, so the withdraw screens accepted amounts the
 * contract refuses — and none of them ever showed the figure until it had
 * already been broken.
 *
 * Why the floors exist, and why breaking one is not a harmless error: each
 * mapped deposit costs the bridge an L2 call, its block's header and possibly
 * a paid proof, so without a floor a 1-wei deposit was credited. A deposit
 * below the floor is NOT refunded — the coin has already moved on the source
 * chain, and the contract simply declines to credit it (`checkMinDeposit`:
 * "not credited"), leaving it in the vault. That is why these are checked
 * before anything is signed rather than reported afterwards.
 *
 * Pure by design: the live figures arrive as plain records, the way
 * `sourceNetworks` takes an auth object, so every rule here is testable
 * without a store, a node or a component.
 */
import {
	BTC_MIN_DEPOSIT_SATS,
	BTC_MIN_UNMAP_SATS,
	EVM_MIN_ETH_DEPOSIT_WEI,
	EVM_MIN_ETH_WITHDRAWAL_WEI,
	MIN_BTC_DEPOSIT_SWAP_SATS
} from '$lib/constants';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { Coin, Network, type Coin as CoinType } from './sendOptions';

/** Which way the coin crosses the bridge. */
export type BridgeDirection = 'deposit' | 'withdraw';

/**
 * A floor for one coin, one network and one direction.
 *
 * `applies: false` means this pair has no bridge floor at all — a Magi-side
 * transfer, or Hive L1, which have none.
 *
 * `amount: null` means a floor DOES apply but is not known yet: a token's
 * comes from its registry entry, which may not have been read. Unknown is not
 * the same as absent and must not be treated as zero — see `isBelowMinimum`.
 */
export type AmountMinimum = { applies: false } | { applies: true; amount: number | null };

const NO_MINIMUM: AmountMinimum = { applies: false };

/** The live EVM figures, as `evmMinDeposit` / `evmMinWithdrawal` hold them:
 *  smallest units, `null` where the registry has not been read. */
export type EvmMinimums = { eth: number; usdc: number | null };

/**
 * What is known without a node: both ETH figures are contract constants, while
 * a token's comes from its registry entry, so USDC is unknown until one has
 * been read. A caller that passes nothing gets these, and `isBelowMinimum`
 * then refuses a USDC amount rather than guessing — the safe direction.
 */
export const DEFAULT_EVM_DEPOSIT: EvmMinimums = { eth: EVM_MIN_ETH_DEPOSIT_WEI, usdc: null };
export const DEFAULT_EVM_WITHDRAWAL: EvmMinimums = {
	eth: EVM_MIN_ETH_WITHDRAWAL_WEI,
	usdc: null
};

/**
 * The floor for `coin` crossing `network` in `direction`, in the app's
 * smallest units — sats for BTC, and `fromChainUnits` scale for ETH and USDC,
 * which is what the stores and `CoinAmount` already carry.
 *
 * Takes coin and network as their `.value` strings so a caller holding only
 * state (the swap machine does) need not rebuild the objects.
 *
 * `evm` is the live figures FOR THIS DIRECTION — `$evmMinDeposit` with
 * 'deposit', `$evmMinWithdrawal` with 'withdraw'. One side rather than both
 * deliberately: asking for the pair made a deposit screen subscribe to the
 * withdrawal store it never reads, which is a dependency to keep in step for
 * no benefit (and which its tests then had to mock).
 */
export function bridgeMinimum(
	coin: string | undefined,
	network: string | undefined,
	direction: BridgeDirection,
	evm?: EvmMinimums,
	opts: { swap?: boolean } = {}
): AmountMinimum {
	if (!coin || !network) return NO_MINIMUM;

	if (network === Network.btcMainnet.value) {
		// Only BTC itself crosses the Bitcoin bridge.
		if (coin !== Coin.btc.value) return NO_MINIMUM;
		if (direction === 'withdraw') return { applies: true, amount: BTC_MIN_UNMAP_SATS };
		// A deposit that PAYS FOR A SWAP has a second, higher floor: a swap
		// that does not complete is refunded on Bitcoin with the miner fee
		// taken out of it, so a deposit the bridge would happily credit can
		// still be too small to find its way home. Without this the field
		// advertised 1,000 sats, the review accepted it, and the instruction
		// builder refused at 10,000 from inside the dialog that had just
		// promised a deposit address (swapDeposit.ts).
		return {
			applies: true,
			amount: opts.swap ? MIN_BTC_DEPOSIT_SWAP_SATS : BTC_MIN_DEPOSIT_SATS
		};
	}

	if (network === Network.ethMainnet.value) {
		const side = evm ?? (direction === 'deposit' ? DEFAULT_EVM_DEPOSIT : DEFAULT_EVM_WITHDRAWAL);
		if (coin === Coin.eth.value) return { applies: true, amount: side.eth };
		if (coin === Coin.usdc.value) return { applies: true, amount: side.usdc };
		return NO_MINIMUM;
	}

	// Magi, Hive L1 and Lightning: no bridge dust floor of this kind. Lightning
	// has its own limits, held by the provider rather than a contract, so it is
	// left alone here instead of being guessed at.
	return NO_MINIMUM;
}

/**
 * Whether `amount` (smallest units) must be refused.
 *
 * A floor that applies but is not known yet refuses everything: the deposit
 * screens already work this way, and for good reason — guessing low strands
 * the deposit in the vault with no refund.
 *
 * An empty field is the caller's business, not this function's: pass a
 * positive amount, or guard on one, so that typing nothing does not read as
 * an error.
 */
export function isBelowMinimum(amount: number, min: AmountMinimum): boolean {
	if (!min.applies) return false;
	if (min.amount == null) return true;
	return amount < min.amount;
}

/** The floor as text for `coin`, e.g. "0.001 ETH" — null when there is none to
 *  show, either because none applies or because it is not known yet. */
export function minimumText(min: AmountMinimum, coin: CoinType | undefined): string | null {
	if (!min.applies || min.amount == null || !coin) return null;
	return new CoinAmount(min.amount, coin, true).toString();
}

/**
 * The line a field shows above the input: "Minimum 0.001 ETH", or nothing.
 *
 * Deliberately not phrased as an error — it is shown whether or not the amount
 * breaks it, which is the whole point of the module: the figure should be
 * readable before money moves, not after.
 */
export function minimumHint(min: AmountMinimum, coin: CoinType | undefined): string | null {
	const text = minimumText(min, coin);
	return text ? `Minimum ${text}` : null;
}

/**
 * The sentence shown when the amount is under the floor, which differs by
 * direction because the consequence does: a deposit that is too small is lost
 * to the vault, while a withdrawal that is too small is simply refused.
 */
export function belowMinimumMessage(
	min: AmountMinimum,
	coin: CoinType | undefined,
	direction: BridgeDirection
): string | null {
	if (!min.applies) return null;
	const text = minimumText(min, coin);
	if (!text) {
		return direction === 'deposit'
			? 'The bridge minimum for this asset is not known yet, so a deposit cannot be prepared.'
			: 'The bridge minimum for this asset is not known yet, so a withdrawal cannot be prepared.';
	}
	return direction === 'deposit'
		? `Send at least ${text}: less is not credited and stays in the bridge vault.`
		: `Withdraw at least ${text}: the bridge refuses less.`;
}
