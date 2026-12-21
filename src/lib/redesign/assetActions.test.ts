import { describe, expect, it } from 'vitest';
import { ASSET_ACTIONS, assetActionHref, coinParamFor, supportsCoin } from './assetActions';
import { Coin } from '$lib/sendswap/utils/sendOptions';

/** Receive takes no asset at all (see below), so the per-asset rules are
 *  about the three flows that move something. */
const MOVING_ACTIONS = ASSET_ACTIONS.filter((a) => a !== 'receive');

describe('assetActions', () => {
	it('supports the assets with a mainnet rail everywhere', () => {
		for (const coin of [Coin.hive.value, Coin.hbd.value, Coin.btc.value]) {
			for (const action of MOVING_ACTIONS) expect(supportsCoin(action, coin)).toBe(true);
		}
	});

	/** sHBD stays transferable while earning, but cannot move in or out on a
	 *  rail of its own. */
	it('supports sHBD for transfer only', () => {
		expect(supportsCoin('transfer', Coin.shbd.value)).toBe(true);
		expect(supportsCoin('deposit', Coin.shbd.value)).toBe(false);
		expect(supportsCoin('withdraw', Coin.shbd.value)).toBe(false);
	});

	it('supports nothing for staked, unstaking or unknown values', () => {
		for (const v of ['hive_consensus', 'consensus_unstaking', undefined, '']) {
			for (const action of ASSET_ACTIONS) expect(supportsCoin(action, v)).toBe(false);
		}
	});

	/**
	 * An address is paid in whatever the payer decides to send, so there is
	 * nothing for a link to preselect — and a `?coin=` on it would promise the
	 * reader a choice the flow does not have.
	 */
	it('names no asset for receive, whatever it is handed', () => {
		for (const coin of [Coin.hive.value, Coin.hbd.value, Coin.btc.value, Coin.shbd.value]) {
			expect(supportsCoin('receive', coin)).toBe(false);
			expect(assetActionHref('receive', coin)).toBe('/receive');
		}
		expect(coinParamFor('receive', Coin.hive.value)).toBeUndefined();
	});

	it('keeps a stable display order', () => {
		// Receive is the mirror of Transfer, so it sits beside it rather than
		// at the end of the row.
		expect(ASSET_ACTIONS).toEqual(['transfer', 'receive', 'deposit', 'withdraw']);
	});

	/** The header buttons are asset-agnostic: no coin, no query string. */
	it('links to the bare wallet tab when no asset is named', () => {
		expect(assetActionHref('transfer')).toBe('/transfer');
		expect(assetActionHref('receive')).toBe('/receive');
		expect(assetActionHref('deposit')).toBe('/deposit');
		expect(assetActionHref('withdraw')).toBe('/withdraw');
	});

	it('names the asset when the flow can handle it', () => {
		expect(assetActionHref('deposit', Coin.hbd.value)).toBe('/deposit?coin=hbd');
		expect(assetActionHref('transfer', Coin.shbd.value)).toBe('/transfer?coin=hbd_savings');
		expect(assetActionHref('withdraw', Coin.btc.value)).toBe('/withdraw?coin=btc');
	});

	/** Passing a coin the flow cannot handle must not produce a dead link. */
	it('drops an unusable coin instead of passing it on', () => {
		expect(assetActionHref('deposit', Coin.shbd.value)).toBe('/deposit');
		expect(assetActionHref('withdraw', 'eth')).toBe('/withdraw');
	});

	describe('coinParamFor', () => {
		it('accepts a coin the flow supports', () => {
			expect(coinParamFor('transfer', Coin.shbd.value)).toBe('hbd_savings');
			expect(coinParamFor('deposit', Coin.btc.value)).toBe('btc');
		});

		/** A stale or hand-typed URL must fall back to the flow's own default
		 *  rather than leaving the picker on nothing. */
		it('rejects a coin the flow cannot handle', () => {
			expect(coinParamFor('deposit', Coin.shbd.value)).toBeUndefined();
			expect(coinParamFor('withdraw', 'eth')).toBeUndefined();
			expect(coinParamFor('transfer', 'nonsense')).toBeUndefined();
		});

		it('is undefined when there is no param at all', () => {
			expect(coinParamFor('transfer', null)).toBeUndefined();
			expect(coinParamFor('transfer', '')).toBeUndefined();
			expect(coinParamFor('transfer', undefined)).toBeUndefined();
		});
	});
});
