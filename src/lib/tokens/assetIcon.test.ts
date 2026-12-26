/**
 * The pool views (pools table, My liquidity, Remove liquidity) render pair
 * icons through `assetIcon`. Before it existed they each had a native-only
 * lookup, so LASSECASH showed a lettered "LAS" badge despite having a logo.
 */

import { describe, expect, it } from 'vitest';
import { assetIcon } from './assetIcon';
import { customTokenIcon } from './customTokens';
import { Coin } from '$lib/sendswap/utils/sendOptions';

describe('assetIcon', () => {
	it('gives the native assets their own icons, in either case', () => {
		expect(assetIcon('HBD')).toBe(Coin.hbd.icon);
		expect(assetIcon('hive')).toBe(Coin.hive.icon);
		expect(assetIcon('BTC')).toBe(Coin.btc.icon);
	});

	it('gives a custom token with known artwork its logo', () => {
		expect(assetIcon('LASSECASH')).toBe('https://lassecash.com/logo/lassecash-circle-512.png');
		// Same artwork the swap and add-liquidity forms use.
		expect(assetIcon('LASSECASH')).toBe(customTokenIcon('lassecash'));
		// 3SP in the 3SP:HBD pool rows, same file as its swap coin.
		expect(assetIcon('3SP')).toBe('/tokens/3sp.png');
		expect(assetIcon('3SP')).toBe(customTokenIcon('3sp'));
		// STARPRO in the HBD:STARPRO pool rows, same file as its swap coin.
		expect(assetIcon('STARPRO')).toBe('/tokens/starpro.png');
		expect(assetIcon('STARPRO')).toBe(customTokenIcon('starpro'));
		// DIY and FERNLET, whose issuers' artwork ships in static/.
		expect(assetIcon('DIY')).toBe('/tokens/diy.png');
		expect(assetIcon('FERNLET')).toBe('/tokens/fernlet.png');
	});

	it('is undefined for an unknown token, so callers keep their own fallback', () => {
		// A symbol nobody has deployed, so that adding artwork for a real one
		// cannot quietly turn this case into the one above.
		expect(assetIcon('NOSUCHTOKEN')).toBeUndefined();
		expect(assetIcon('')).toBeUndefined();
	});
});
