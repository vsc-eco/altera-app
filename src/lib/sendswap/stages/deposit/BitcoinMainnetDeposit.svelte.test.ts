/**
 * ALTERA-BTC-BOT-SINGLE-SOURCE-1: the deposit page shows a BTC address only
 * through requestBtcSwapDepositAddress, which refuses any address that is not
 * the BTC contract's own (depositAddress.test.ts covers the check itself).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/svelte';

const h = vi.hoisted(() => ({
	auth: {
		status: 'authenticated',
		value: { did: 'hive:alice', username: 'alice', provider: 'aioha' } as Record<string, unknown>
	},
	request: vi.fn()
}));
vi.mock('$lib/auth/store', () => ({ getAuth: () => () => h.auth }));
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));
vi.mock('$lib/magiTransactions/bitcoin/swapDeposit', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/bitcoin/swapDeposit')>()),
	requestBtcSwapDepositAddress: h.request
}));

const { default: BitcoinMainnetDeposit } = await import('./BitcoinMainnetDeposit.svelte');
const ADDRESS = 'bc1qadx2rd4qew3nalscqcdjeq4tfshy0m3ruxdmd8xwya38gtzrux4shp44hf';

beforeEach(() => {
	h.request.mockReset();
});
const inputs = (c: HTMLElement) =>
	[...c.querySelectorAll('input,textarea')].map((i) => (i as HTMLInputElement).value);

describe('BitcoinMainnetDeposit: the address comes only from the checked request', () => {
	it("asks for the account's deposit_to address and shows the checked one", async () => {
		h.request.mockResolvedValue(ADDRESS);
		const { container } = render(BitcoinMainnetDeposit);
		await waitFor(() => expect(inputs(container)).toContain(ADDRESS));
		expect(h.request).toHaveBeenCalledWith('deposit_to=hive:alice', 'mainnet');
	});

	it('a refused address: the reason is shown, no address and no QR', async () => {
		h.request.mockRejectedValue(new Error("not the Bitcoin contract's address"));
		const { container } = render(BitcoinMainnetDeposit);
		await waitFor(() =>
			expect(container.textContent).toContain("not the Bitcoin contract's address")
		);
		expect(inputs(container).some((v) => v.startsWith('bc1'))).toBe(false);
		expect(container.querySelector('img[src^="data:image/png"]')).toBeNull();
	});
});
