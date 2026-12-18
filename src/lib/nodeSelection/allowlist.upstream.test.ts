import { describe, expect, it } from 'vitest';
import { isAllowedNodeUrl, isAllowedUpstreamUrl } from './allowlist';

// ALTERA-GQL-LOCALHOST-SSRF-1 (audit 2026-11 row 55): the server proxy never
// forwards to the OsaSwap host itself (any loopback form) in production.
describe('isAllowedUpstreamUrl', () => {
	const loopbacks = [
		'http://localhost:27017',
		'https://localhost:8443',
		'http://127.0.0.1:6379',
		'https://127.0.0.1:2375',
		'http://[::1]:5432',
		'http://2130706433:80',
		'http://127.1:22',
		'http://0.0.0.0:8080',
		'https://10.0.0.5',
		'http://foo.localhost:3000'
	];
	for (const u of loopbacks) {
		it(`refuses ${u} in production`, () => expect(isAllowedUpstreamUrl(u)).toBe(false));
	}
	it('still allows the node providers', () => {
		expect(isAllowedUpstreamUrl('https://api.okinoko.io')).toBe(true);
		expect(isAllowedUpstreamUrl('https://vsc.techcoderx.com')).toBe(true);
		expect(isAllowedUpstreamUrl('https://magi.milohpr.com')).toBe(true);
	});
	it('refuses http and foreign hosts', () => {
		expect(isAllowedUpstreamUrl('http://api.okinoko.io')).toBe(false);
		expect(isAllowedUpstreamUrl('https://evil.example')).toBe(false);
		expect(isAllowedUpstreamUrl('https://okinoko.io.evil.example')).toBe(false);
	});
	it('dev server keeps the local-node flow', () => {
		expect(isAllowedUpstreamUrl('http://localhost:8080', true)).toBe(true);
		expect(isAllowedUpstreamUrl('http://10.0.0.5:8080', true)).toBe(false);
	});
	it('the browser-side override rule is unchanged', () => {
		expect(isAllowedNodeUrl('http://localhost:8080')).toBe(true);
	});
});
