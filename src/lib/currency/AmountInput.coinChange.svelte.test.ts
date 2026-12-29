/**
 * A coin change converts the old amount into the new coin, and that answer
 * comes later (a price read). Found by the SDK widget's user flows (24.12):
 * after a Sell token change, the amount typed meanwhile was overwritten by the
 * late conversion (typed 0.1 STARPRO, the swap took 0.063, the old 5,000 3SP
 * converted), and the keystroke itself was swallowed by the coin-change guard.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';

vi.mock('./convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('./convert')>()),
	usdPerUnit: vi.fn(async () => 0)
}));
import AmountInput from './AmountInput.svelte';
import { CoinAmount } from './CoinAmount';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

type Pending = { coin: Coin; answer: (amount: string) => void };
let pending: Pending[] = [];

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	pending = [];
});

/** Every conversion waits until the test answers it. */
function holdConversions() {
	vi.spyOn(CoinAmount.prototype, 'convertTo').mockImplementation(function (coin: Coin) {
		return new Promise((resolve) => {
			pending.push({ coin, answer: (amount) => resolve(new CoinAmount(amount, coin) as never) });
		}) as never;
	});
}

async function settle() {
	for (let i = 0; i < 6; i++) await tick();
	await new Promise((r) => setTimeout(r, 0));
	await tick();
}

const opts = (coin: Coin) => [{ coin, network: Network.magi }];
const box = () => document.querySelector('input') as HTMLInputElement;

async function start(onAmountChange = vi.fn()) {
	holdConversions();
	const view = render(AmountInput, {
		props: {
			coinAmount: new CoinAmount('5000', Coin.hive),
			coinOpts: opts(Coin.hive),
			onAmountChange
		} as never
	});
	await settle();
	return { ...view, onAmountChange };
}

describe('AmountInput: a coin change converts the old amount', () => {
	it('shows the old amount in the new coin when nothing is typed', async () => {
		const { rerender } = await start();
		await rerender({ coinOpts: opts(Coin.hbd) } as never);
		await settle();
		expect(pending.map((p) => p.coin.value)).toEqual([Coin.hbd.value]);
		pending[0].answer('0.063');
		await settle();
		expect(box().value).toBe('0.063');
	});

	it('an amount typed while it converts stands, and counts as typed', async () => {
		const { rerender, onAmountChange } = await start();
		await rerender({ coinOpts: opts(Coin.hbd) } as never);
		await settle();
		box().focus();
		await fireEvent.input(box(), { target: { value: '0.1' } });
		await settle();
		pending[0].answer('0.063');
		await settle();
		expect(box().value).toBe('0.1');
		const last = onAmountChange.mock.calls.at(-1)?.[0] as CoinAmount<Coin> | undefined;
		expect(last?.toAmountString()).toBe('0.1');
		expect(last?.coin.value).toBe(Coin.hbd.value);
	});

	it('two quick coin changes: the earlier answer arriving last does not win', async () => {
		const { rerender } = await start();
		await rerender({ coinOpts: opts(Coin.hbd) } as never);
		await settle();
		await rerender({ coinOpts: opts(Coin.btc) } as never);
		await settle();
		expect(pending.map((p) => p.coin.value)).toEqual([Coin.hbd.value, Coin.btc.value]);
		pending[1].answer('0.00001');
		await settle();
		pending[0].answer('0.063');
		await settle();
		expect(box().value).toBe('0.00001');
	});
});
