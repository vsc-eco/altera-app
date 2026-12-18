/**
 * The "Balance:" line under an amount field (withdraw, deposit, transfer).
 * Owner 17.12 drive: an ETH balance printed all 18 decimals
 * ("Balance: 0.017525370000000000 ETH" on the withdraw form).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';

const price = vi.hoisted(() => ({ usd: 0 }));
vi.mock('./convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('./convert')>()),
	usdPerUnit: vi.fn(async () => price.usd)
}));
import AmountInput from './AmountInput.svelte';
import { CoinAmount } from './CoinAmount';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

afterEach(cleanup);

const balanceLine = () =>
	(document.querySelector('.balance-amount')?.textContent ?? '').replace(/\s+/g, ' ').trim();

function show(coin: typeof Coin.eth, amount: string) {
	render(AmountInput, {
		props: {
			coinAmount: new CoinAmount(0, coin),
			coinOpts: [{ coin, network: Network.magi }],
			maxAmount: new CoinAmount(amount, coin)
		} as never
	});
}

describe('AmountInput: the Balance line', () => {
	it('ETH shows 8 places, rounded down, not 18', () => {
		show(Coin.eth, '0.017525378');
		expect(balanceLine()).toMatch(/^0\.01752537 ETH$/);
	});
	it('an asset with 8 places or fewer keeps all of them', () => {
		show(Coin.btc as never, '0.00007944');
		expect(balanceLine()).toMatch(/^0\.00007944 BTC$/);
	});
});

/** The "Approx. USD value" line. Owner 17.12 drive: a custom-token amount
 *  worth under a cent read "$0.00" (USD rounds to 2 places). */
describe('AmountInput: the USD line', () => {
	const usdLine = () =>
		(document.querySelector('.approx-usd')?.textContent ?? '').replace(/\s+/g, ' ').trim();
	async function typed(amount: string, usd: number) {
		price.usd = usd;
		render(AmountInput, {
			props: {
				coinAmount: new CoinAmount(amount, Coin.hive),
				coinOpts: [{ coin: Coin.hive, network: Network.magi }]
			} as never
		});
		for (let i = 0; i < 5; i++) await tick();
		await new Promise((r) => setTimeout(r, 0));
		await tick();
	}
	it('an amount worth under a cent reads "< $0.01", not "$0.00"', async () => {
		await typed('1', 0.004);
		expect(usdLine()).toBe('Approx. USD value: < $0.01');
	});
	it('an amount with no price shows no dollar figure', async () => {
		await typed('1', 0);
		expect(usdLine()).not.toContain('$0.00');
	});
	it('a normal amount still reads in dollars and cents', async () => {
		await typed('10', 0.3);
		expect(usdLine()).toBe('Approx. USD value: $3.00');
	});
});
