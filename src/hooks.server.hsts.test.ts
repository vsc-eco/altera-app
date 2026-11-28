import { describe, expect, it } from 'vitest';
import { handle } from './hooks.server';

// ALTERA-CSP-PERMISSIVE-1 (row 69b, HSTS part): https responses carry HSTS,
// plain http (local dev) does not.
async function headersFor(url: string) {
	const event = { url: new URL(url) } as never;
	const resolve = async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
	const res = await handle({ event, resolve } as never);
	return res.headers;
}

describe('security headers', () => {
	it('sends HSTS over https', async () => {
		expect((await headersFor('https://altera.example/')).get('Strict-Transport-Security')).toBe('max-age=31536000');
	});
	it('sends no HSTS over http', async () => {
		expect((await headersFor('http://localhost:5173/')).get('Strict-Transport-Security')).toBeNull();
	});
	it('keeps the existing headers', async () => {
		const h = await headersFor('https://altera.example/');
		expect(h.get('X-Frame-Options')).toBe('DENY');
		expect(h.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
	});
});
