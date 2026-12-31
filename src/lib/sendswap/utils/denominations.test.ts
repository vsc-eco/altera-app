import { describe, it, expect } from 'vitest';
import { transferDenominations } from './denominations';
import { Coin, Network } from './sendOptions';

describe('transferDenominations: what the amount field opens in', () => {
	it('BTC on Magi: BTC first, SATS still offered', () => {
		const units = transferDenominations(
			{ coin: Coin.btc, network: Network.magi },
			{ btcOnMagi: true }
		);
		// AmountInput opens on units[0]: picking BTC in step 1 must give BTC.
		expect(units.map((u) => u.coin.value)).toEqual([Coin.btc.value, Coin.sats.value]);
	});

	it('anything else: the picked asset alone', () => {
		expect(
			transferDenominations({ coin: Coin.hbd, network: Network.magi }, { btcOnMagi: false }).map(
				(u) => u.coin.value
			)
		).toEqual([Coin.hbd.value]);
		// BTC off Magi has no SATS form.
		expect(
			transferDenominations({ coin: Coin.btc, network: Network.btcMainnet }, { btcOnMagi: false })
		).toHaveLength(1);
	});

	it('nothing picked yet: the unknown placeholder, so the field has a unit', () => {
		const units = transferDenominations(undefined, { btcOnMagi: false });
		expect(units).toEqual([{ coin: Coin.unk, network: Network.unknown }]);
	});
});
