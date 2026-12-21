/**
 * The account chip's picture.
 *
 * The redesign shell drew the account's initial on a purple disc and never
 * asked for a picture, so every Hive account that has set one showed a letter
 * instead (owner 19.12: "the users avatar image is not showing"). These lock
 * the three outcomes: a picture when there is one, the initial when there is
 * not, and the initial again when the picture will not load — a broken-image
 * icon in the header being worse than the letter it replaced.
 */
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const h: { pic: string | null; did: string } = {
	pic: null,
	did: 'hive:tibfox'
};

vi.mock('$app/state', () => ({
	page: { url: new URL('https://dev.alterawallet.com/') }
}));
vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () => ({
		status: 'authenticated',
		value: { did: h.did, username: 'tibfox', provider: 'aioha' }
	})
}));
vi.mock('$lib/auth/hive/getProfilePicUrl', () => ({
	getProfilePicUrl: async () => h.pic
}));

const { default: AltShell } = await import('./AltShell.svelte');

beforeAll(() => {
	(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
});
afterEach(() => {
	cleanup();
	h.pic = null;
});

const children = createRawSnippet(() => ({ render: () => '<main>page</main>' }));
const mount = () => render(AltShell, { props: { children } as never });
/** The chip's disc: the picture if there is one, else the letter. */
const chip = () => document.querySelector('.avatar') as HTMLElement;
const pic = () => document.querySelector('.avatar img') as HTMLImageElement | null;

describe("the account chip shows the account's own picture", () => {
	it('a Hive account with a profile image: the disc is that image', async () => {
		h.pic = 'https://images.hive.blog/u/tibfox/avatar/small';
		mount();
		await waitFor(() => expect(pic()).not.toBeNull());
		expect(pic()!.getAttribute('src')).toBe('https://images.hive.blog/u/tibfox/avatar/small');
		// Decorative: the account name sits beside it, so it is not announced twice.
		expect(pic()!.getAttribute('alt')).toBe('');
		expect(chip().textContent?.trim()).toBe('');
	});

	it('no picture set: the initial, as before', async () => {
		h.pic = null;
		mount();
		await new Promise((r) => setTimeout(r, 50));
		expect(pic()).toBeNull();
		expect(chip().textContent?.trim()).toBe('T');
	});

	it('a picture that will not load falls back to the initial, not a broken image', async () => {
		h.pic = 'https://images.hive.blog/u/tibfox/avatar/small';
		mount();
		await waitFor(() => expect(pic()).not.toBeNull());
		await fireEvent.error(pic()!);
		await waitFor(() => expect(pic()).toBeNull());
		expect(chip().textContent?.trim()).toBe('T');
	});

	it('the picture is used in the menu under the chip too', async () => {
		h.pic = 'https://images.hive.blog/u/tibfox/avatar/small';
		mount();
		await waitFor(() => expect(pic()).not.toBeNull());
		await fireEvent.click(screen.getByRole('button', { expanded: false, name: /tibfox/ }));
		await waitFor(() => expect(document.querySelectorAll('.avatar img').length).toBe(2));
	});
});
