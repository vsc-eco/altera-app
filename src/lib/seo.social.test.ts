/**
 * The social cards: what a pasted link draws in Discord, Slack, X or iMessage.
 *
 * The whole app is `ssr: false`, so these tags are the ONLY thing a crawler
 * ever reads about a page — nothing in a route's `<svelte:head>` reaches it.
 * That makes the shell markers and the hook that swaps them load-bearing in a
 * way a `<title>` is not, and worth pinning.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	ALL_CARDS,
	DEFAULT_CARD,
	SITE_URL,
	cardOrigin,
	SOCIAL_END,
	SOCIAL_START,
	socialCard,
	socialTags,
	withSocialTags
} from './seo';

const root = resolve(__dirname, '../..');
const shell = readFileSync(resolve(root, 'src/app.html'), 'utf-8');

describe('socialCard', () => {
	it('gives each page its own card', () => {
		expect(socialCard('/pools').image).toBe('og/pools.png');
		expect(socialCard('/witness-assistant').image).toBe('og/witness.png');
		expect(socialCard('/custom-tokens').title).toMatch(/Magi tokens/);
	});

	it('a nested page inherits its section, not the generic card', () => {
		// The one deep link in the app worth pasting: a specific proposal.
		expect(socialCard('/witness-assistant/contract-update/vsc1Abc').image).toBe('og/witness.png');
		expect(socialCard('/transactions/mock').image).toBe('og/transactions.png');
		// Not a prefix match on the string — a sibling route must not be caught.
		expect(socialCard('/pools-something').image).toBe('og/default.png');
	});

	it('falls back to the swap card for the domain itself and for anything unknown', () => {
		expect(socialCard('/')).toBe(DEFAULT_CARD);
		expect(socialCard('/nothing-here')).toBe(DEFAULT_CARD);
		// A link pasted with a trailing slash is the same page.
		expect(socialCard('/pools/').image).toBe('og/pools.png');
	});

	it('every card points at an image that is really in static/', () => {
		for (const card of ALL_CARDS) {
			const file = resolve(root, 'static', card.image);
			expect(existsSync(file), card.image).toBe(true);
			// Under a megabyte: X refuses a card bigger than 5 MB and several
			// clients simply do not wait for one.
			expect(statSync(file).size, card.image).toBeLessThan(1_000_000);
		}
	});

	it('no two pages share a card, so a link is never mislabelled', () => {
		const images = ALL_CARDS.map((c) => c.image);
		expect(new Set(images).size).toBe(images.length);
	});
});

describe('socialTags', () => {
	it('builds its URLs from the origin it is given', () => {
		const tags = socialTags('/pools', 'https://dev.osaswap.com');
		expect(tags).toContain('content="https://dev.osaswap.com/og/pools.png"');
		expect(tags).toContain('content="https://dev.osaswap.com/pools"');
		expect(tags).not.toContain('osaswap.com/og/default.png');
	});

	it('names the page it was asked for, with absolute URLs', () => {
		const tags = socialTags('/stake');
		expect(tags).toContain(`content="${SITE_URL}/stake"`);
		expect(tags).toContain(`content="${SITE_URL}/og/stake.png"`);
		expect(tags).toContain('Stake HBD · OsaSwap');
		// Both vocabularies: X reads twitter:*, everything else og:*.
		expect(tags).toContain('property="og:title"');
		expect(tags).toContain('name="twitter:image"');
		expect(tags).toContain('name="twitter:card" content="summary_large_image"');
	});

	it('escapes what goes in an attribute', () => {
		// None of today's copy needs it; the guard is what keeps that true.
		const tags = socialTags('/');
		expect(tags).not.toMatch(/content="[^"]*"[^/>]*"/);
	});
});

describe('cardOrigin', () => {
	const req = (h: Record<string, string>) => new Headers(h);
	const url = new URL('https://whatever.example/');

	it('is the host that served the page', () => {
		// The bug this exists for: dev advertised production's copy of the
		// image, production was a release behind, the file 404'd and the embed
		// came through with no picture (owner 21.12).
		expect(cardOrigin(url, req({ host: 'dev.osaswap.com', 'x-forwarded-proto': 'https' }))).toBe(
			'https://dev.osaswap.com'
		);
		expect(cardOrigin(url, req({ host: 'osaswap.com', 'x-forwarded-proto': 'https' }))).toBe(
			'https://osaswap.com'
		);
		expect(cardOrigin(url, req({ host: 'dev.alterawallet.com' }))).toBe(
			'https://dev.alterawallet.com'
		);
	});

	it('prefers x-forwarded-host, and takes only the first forwarded value', () => {
		const h = req({
			host: 'internal:3000',
			'x-forwarded-host': 'osaswap.com',
			'x-forwarded-proto': 'https, http'
		});
		expect(cardOrigin(url, h)).toBe('https://osaswap.com');
	});

	it("refuses a host we do not serve, because Host is the caller's to set", () => {
		// Otherwise a request could name where our own image lives.
		expect(cardOrigin(url, req({ host: 'evil.example' }))).toBe(SITE_URL);
		expect(cardOrigin(url, req({ host: 'osaswap.com.evil.example' }))).toBe(SITE_URL);
		expect(cardOrigin(url, req({ host: 'notosaswap.com' }))).toBe(SITE_URL);
		expect(cardOrigin(url, req({ host: 'a b c' }))).toBe(SITE_URL);
		expect(cardOrigin(url, req({}))).toBe(SITE_URL);
	});

	it('keeps http only where http is what was spoken', () => {
		expect(cardOrigin(url, req({ host: 'localhost:5173', 'x-forwarded-proto': 'http' }))).toBe(
			'http://localhost:5173'
		);
		// Anything that is not plainly http is treated as https.
		expect(cardOrigin(url, req({ host: 'osaswap.com', 'x-forwarded-proto': 'javascript' }))).toBe(
			'https://osaswap.com'
		);
	});
});

describe('the shell and the swap', () => {
	it('app.html carries the markers the hook replaces between', () => {
		expect(shell).toContain(SOCIAL_START);
		expect(shell).toContain(SOCIAL_END);
		expect(shell.indexOf(SOCIAL_START)).toBeLessThan(shell.indexOf(SOCIAL_END));
	});

	it('the shell default is a real card, not a stale path', () => {
		// og-osaswap.png was the rebrand's card and carried the wrong mark.
		expect(shell).not.toContain('og-osaswap.png');
		expect(shell).toContain(`${SITE_URL}/${DEFAULT_CARD.image}`);
	});

	it("the shell's own copy is the swap card's, word for word", () => {
		// The shell is what a crawler reads if the hook ever stops running, and
		// the swap copy is written in both places: change one, change the other.
		const attr = (key: string) =>
			shell.match(new RegExp(`(?:property|name)="${key}"\\s+content="([^"]*)"`))?.[1];
		expect(attr('og:title')).toBe(DEFAULT_CARD.title);
		expect(attr('twitter:title')).toBe(DEFAULT_CARD.title);
		expect(attr('og:description')).toBe(DEFAULT_CARD.description);
		expect(attr('twitter:description')).toBe(DEFAULT_CARD.description);
		expect(attr('description')).toBe(DEFAULT_CARD.description);
	});

	it('replaces the whole block, leaving exactly one of each tag', () => {
		const out = withSocialTags(shell, '/pools');
		expect(out).toContain('og/pools.png');
		expect(out).not.toContain('og/default.png');
		expect([...out.matchAll(/property="og:image"/g)]).toHaveLength(1);
		expect([...out.matchAll(/name="twitter:title"/g)]).toHaveLength(1);
		expect([...out.matchAll(/<!-- social:start -->/g)]).toHaveLength(1);
		// Nothing outside the block moved.
		expect(out).toContain('%sveltekit.head%');
		expect(out).toContain('<meta name="theme-color" content="#6c5ce7" />');
	});

	it('swapping twice is the same as swapping once', () => {
		const once = withSocialTags(shell, '/market');
		expect(withSocialTags(once, '/market')).toBe(once);
	});

	it('leaves a chunk that does not hold both markers alone', () => {
		// `transformPageChunk` may be handed a piece of the document.
		const piece = '<div>body, no head here</div>';
		expect(withSocialTags(piece, '/pools')).toBe(piece);
		expect(withSocialTags(`x ${SOCIAL_START} y`, '/pools')).toBe(`x ${SOCIAL_START} y`);
	});
});
