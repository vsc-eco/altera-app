import { Coin, Network } from './sendOptions';
import { SWAP_PAGE_PREF_KEY, saveSwapAdvanced, saveSwapSelection } from './swapPersistence';

/**
 * A button offered beside a transaction status, as data rather than a
 * handler: `sendUtils` runs outside any component and must not reach for
 * navigation, so it names the action and `TxStatus` performs it.
 */
export type StatusAction = {
	kind: 'swap-to-hbd';
	label: string;
	/** The Magi asset to swap FROM: what the blocked transaction was moving. */
	fromCoin: string;
};

/** RC on Magi is the HBD you hold there, so these cannot buy their way out. */
const ALREADY_HBD = [Coin.hbd.value, Coin.shbd.value];

/**
 * The way out of "not enough RC", when there is one: swap what this account
 * holds on Magi into HBD on Magi, which is what RC is made of
 * (`rcShortfallMessage`). Nothing is offered when the asset in play IS HBD —
 * swapping HBD into HBD raises no RC, and depositing is then the only answer.
 */
export function swapToHbdAction(fromCoinValue: string | undefined): StatusAction | undefined {
	if (!fromCoinValue || ALREADY_HBD.includes(fromCoinValue)) return undefined;
	return { kind: 'swap-to-hbd', label: 'Swap to HBD', fromCoin: fromCoinValue };
}

/**
 * Point the swap card at `<asset> on Magi → HBD on Magi` and say where to go.
 *
 * Through the card's own remembered selection rather than a new set of URL
 * parameters: `SendSwap.applyStartDetails` already opens on what is stored
 * here, and `openOnWalletAsset` keeps a Magi source only while Advanced is
 * remembered on — so the switch has to be written too, or the source is
 * dragged back to the wallet's own mainnet asset the moment the login lands.
 *
 * Who gets paid is not written: `SwapOptions` opens the recipient field on the
 * signed-in account itself for a Magi settlement (`selfRecipient`).
 */
export function startSwapToHbd(fromCoinValue: string): string {
	saveSwapSelection(SWAP_PAGE_PREF_KEY, {
		fromCoin: fromCoinValue,
		fromNetwork: Network.magi.value,
		toCoin: Coin.hbd.value,
		toNetwork: Network.magi.value
	});
	saveSwapAdvanced(true);
	return '/swap';
}
