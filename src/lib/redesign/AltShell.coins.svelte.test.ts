/**
 * The coins drifting behind the swap card.
 *
 * They are decoration, but they sit directly behind a swap form, so a reader
 * takes them for a list of what the card swaps. That has already been wrong
 * once: the first cut drifted DASH and ETH past a card that offered neither
 * (fixed in b46c27f). This locks the rule rather than the picture — every
 * coin must be an asset `SendSwap` can actually swap, and the file it names
 * must exist in `static/`, since a typo there is a silent 404 behind a dark
 * background.
 */
import { existsSync } from 'node:fs';
import { render } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Coin } from '$lib/sendswap/utils/sendOptions';

vi.mock('$app/state', () => ({
	page: { url: new URL('https://dev.alterawallet.com/') }
}));
vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () => ({ status: 'unauthenticated', value: undefined })
}));

const { default: AltShell } = await import('./AltShell.svelte');

/** The nav rail watches its own width; jsdom has no ResizeObserver. */
beforeAll(() => {
	(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
});

/**
 * Every source the shell may use, by the asset it shows. `/coins/*-coin.svg`
 * are the 3D variants of the same assets the picker lists flat.
 */
const ASSET_BY_SRC: Record<string, string> = {
	[Coin.hive.icon]: 'HIVE',
	[Coin.hbd.icon]: 'HBD',
	[Coin.btc.icon]: 'BTC',
	[Coin.eth.icon]: 'ETH',
	[Coin.usdc.icon]: 'USDC',
	'/coins/hive-coin.svg': 'HIVE',
	'/coins/hbd-coin.svg': 'HBD',
	'/coins/eth-coin.svg': 'ETH',
	'/coins/dash-coin.svg': 'DASH'
};
/** What the swap card offers; DASH can be logged in with, not swapped. */
const SWAPPABLE = ['HIVE', 'HBD', 'BTC', 'ETH', 'USDC'];

/** The shell renders its page into a `children` snippet; this one is enough. */
const children = createRawSnippet(() => ({ render: () => '<main>swap</main>' }));

const coinSrcs = () =>
	Array.from(document.querySelectorAll<HTMLImageElement>('img.alt-float')).map((img) =>
		img.getAttribute('src')
	);

describe('coins behind the swap card', () => {
	it('shows only assets the card can swap, ETH and USDC among them', () => {
		render(AltShell, { props: { floatingCoins: true, children } });

		const srcs = coinSrcs();
		expect(srcs.length).toBeGreaterThan(0);

		const assets = srcs.map((src) => {
			expect(ASSET_BY_SRC, `unknown coin source ${src}`).toHaveProperty(src!);
			return ASSET_BY_SRC[src!];
		});
		for (const asset of assets) expect(SWAPPABLE).toContain(asset);
		expect(new Set(assets)).toContain('ETH');
		expect(new Set(assets)).toContain('USDC');
	});

	it('names files that exist, and hides them from the reader', () => {
		render(AltShell, { props: { floatingCoins: true, children } });

		for (const src of coinSrcs()) expect(existsSync(`static${src}`), `missing ${src}`).toBe(true);
		// Decorative: the whole layer is aria-hidden, and no coin carries alt text.
		for (const img of document.querySelectorAll<HTMLImageElement>('img.alt-float')) {
			expect(img.getAttribute('alt')).toBe('');
			expect(img.closest('[aria-hidden="true"]')).not.toBeNull();
		}
	});

	it('draws nothing on a page that did not ask for them', () => {
		render(AltShell, { props: { children } });
		expect(coinSrcs()).toEqual([]);
	});
});
