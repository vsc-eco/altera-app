/**
 * The deposit page's empty rail: how long a deposit takes to show. Bitcoin is
 * about 6 blocks (getNetwork.ts BTC_DEPOSIT_TIME_SENTENCE), not ten minutes:
 * FX-11 fixed the page, its timeline and FAQ, and this hint still said ten.
 */
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/svelte';

vi.mock('../recentTxs.svelte', () => ({
	useRecentTxs: () => ({ txs: [], loading: false, unauth: false })
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const { default: DepositSidebar } = await import('./DepositSidebar.svelte');
const body = () => (document.body.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('Deposit sidebar: no deposits yet', () => {
	it('says Bitcoin takes about an hour (6 blocks), not ten minutes', () => {
		render(DepositSidebar);
		expect(body()).toContain('No deposits yet');
		expect(body()).toMatch(/about an hour for Bitcoin \(6 blocks\)/);
		expect(body()).not.toMatch(/ten minutes|10 minutes/);
	});
});
