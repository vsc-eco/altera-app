import { Coin, Network, type CoinOnNetwork } from './sendOptions';

/**
 * The units the transfer amount field offers, in the order it offers them.
 *
 * Order is not cosmetic: `AmountInput` opens on the FIRST entry. BTC on Magi
 * can be typed in SATS as well (they are the same raw integer unit), and SATS
 * used to be sorted to the front — so picking BTC in step 1 gave an amount
 * field denominated in SATS, which is not the unit step 1, the balance or
 * Review speak (owner 31.12). The asset that was picked comes first; SATS
 * stays one tap away in the same dropdown.
 */
export function transferDenominations(
	from: CoinOnNetwork | undefined,
	opts: { btcOnMagi: boolean }
): CoinOnNetwork[] {
	if (!from) return [{ coin: Coin.unk, network: Network.unknown }];
	const units: CoinOnNetwork[] = [from];
	if (opts.btcOnMagi) units.push({ coin: Coin.sats, network: Network.magi });
	return units;
}
