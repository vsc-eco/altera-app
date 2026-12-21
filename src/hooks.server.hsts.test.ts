import { describe, expect, it } from 'vitest';
import { handle } from './hooks.server';

// ALTERA-CSP-PERMISSIVE-1 (row 69b, HSTS part): https responses carry HSTS,
// plain http (local dev) does not.
//
// The fake event carries a real `Request`: the hook reads its headers to work
// out which host to build a social card from, and a stub without one threw.
// Passing `resolve` its options matters too — that is where the card swap
// happens, so a stub that drops them would let a broken one through.
async function respond(url: string, headers: Record<string, string> = {}) {
	const request = new Request(url, { headers });
	const event = { url: new URL(url), request } as never;
	const resolve = async (
		_e: unknown,
		opts?: { transformPageChunk?: (i: { html: string }) => string }
	) =>
		new Response(opts?.transformPageChunk?.({ html: SHELL }) ?? SHELL, {
			headers: { 'content-type': 'text/html' }
		});
	return handle({ event, resolve } as never);
}
const SHELL = [
	'<html><head>',
	'<!-- social:start -->',
	'<meta property="og:image" content="https://osaswap.com/og/default.png" />',
	'<!-- social:end -->',
	'</head></html>'
].join('\n');

const headersFor = async (url: string) => (await respond(url)).headers;

describe('security headers', () => {
	it('sends HSTS over https', async () => {
		expect((await headersFor('https://altera.example/')).get('Strict-Transport-Security')).toBe(
			'max-age=31536000'
		);
	});
	it('sends no HSTS over http', async () => {
		expect(
			(await headersFor('http://localhost:5173/')).get('Strict-Transport-Security')
		).toBeNull();
	});
	it('keeps the existing headers', async () => {
		const h = await headersFor('https://altera.example/');
		expect(h.get('X-Frame-Options')).toBe('DENY');
		expect(h.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
	});
});

describe('the social card the hook writes in', () => {
	it('is the page’s own, on the host that served it', async () => {
		const body = await (await respond('https://dev.osaswap.com/pools')).text();
		expect(body).toContain('content="https://dev.osaswap.com/og/pools.png"');
	});

	it('falls back to the canonical site for a host we do not serve', async () => {
		const body = await (await respond('https://evil.example/pools')).text();
		expect(body).toContain('content="https://osaswap.com/og/pools.png"');
	});
});
