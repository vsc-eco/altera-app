/**
 * The way out of "not enough RC": RC on Magi is the HBD you hold there, so a
 * wallet full of BTC and no HBD could do nothing at all — the message said
 * "deposit HBD", which a Bitcoin wallet cannot do without leaving the app.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('$app/environment', async (importOriginal) => ({
	...(await importOriginal<typeof import('$app/environment')>()),
	browser: true
}));

const { swapToHbdAction, startSwapToHbd } = await import('./swapToHbd');
const { SWAP_PAGE_PREF_KEY, SWAP_ADVANCED_PREF_KEY, loadSwapSelection, loadSwapAdvanced } =
	await import('./swapPersistence');
const { Coin, Network } = await import('./sendOptions');

beforeEach(() => localStorage.clear());

describe('swapToHbdAction: when there is a way out', () => {
	it('offers the swap for an asset that is not HBD', () => {
		expect(swapToHbdAction(Coin.btc.value)).toEqual({
			kind: 'swap-to-hbd',
			label: 'Swap to HBD',
			fromCoin: Coin.btc.value
		});
		expect(swapToHbdAction(Coin.hive.value)?.fromCoin).toBe(Coin.hive.value);
	});

	it('offers nothing when the asset IS HBD: swapping HBD into HBD raises no RC', () => {
		expect(swapToHbdAction(Coin.hbd.value)).toBeUndefined();
		expect(swapToHbdAction(Coin.shbd.value)).toBeUndefined();
		expect(swapToHbdAction(undefined)).toBeUndefined();
	});
});

describe('startSwapToHbd: what the swap card opens on', () => {
	it('stores <asset> on Magi -> HBD on Magi and goes to /swap', () => {
		expect(startSwapToHbd(Coin.btc.value)).toBe('/swap');
		expect(loadSwapSelection(SWAP_PAGE_PREF_KEY)).toEqual({
			fromCoin: Coin.btc.value,
			fromNetwork: Network.magi.value,
			toCoin: Coin.hbd.value,
			toNetwork: Network.magi.value
		});
	});

	it('turns Advanced on, or the Magi source is dragged back to the wallet asset', () => {
		expect(loadSwapAdvanced()).toBe(false);
		startSwapToHbd(Coin.btc.value);
		expect(loadSwapAdvanced()).toBe(true);
		expect(localStorage.getItem(SWAP_ADVANCED_PREF_KEY)).toBe('true');
	});
});
