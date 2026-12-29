import { describe, expect, it } from 'vitest';
import { isPublicRoute } from './publicRoutes';

describe('isPublicRoute', () => {
	it('lets a logged-out visitor see swap and pools', () => {
		expect(isPublicRoute('/')).toBe(true);
		expect(isPublicRoute('/pools')).toBe(true);
		// `/login` is gone — a 308 to `/` (routes/login/+server.ts), not a page.
		expect(isPublicRoute('/login')).toBe(false);
	});

	it('lets a logged-out visitor open Preferences', () => {
		// Theme, network preset and the server URLs are all browser-local and
		// read before any account exists — and the cog that opens the page is
		// in the header logged out too (owner 21.12).
		expect(isPublicRoute('/preferences')).toBe(true);
	});

	it('lets the link issuers are sent explain itself', () => {
		expect(isPublicRoute('/migrate')).toBe(true);
	});

	it('lets the menu entry for a new token explain itself', () => {
		expect(isPublicRoute('/custom-tokens')).toBe(true);
	});

	it('shows anybody what waits for magi.dao', () => {
		expect(isPublicRoute('/approvals')).toBe(true);
	});

	it('keeps everything that shows an account behind the guard', () => {
		for (const p of [
			'/portfolio',
			'/transactions',
			'/transfer',
			'/deposit',
			'/withdraw',
			'/stake',
			'/dashboard'
		]) {
			expect(isPublicRoute(p)).toBe(false);
		}
	});
});
