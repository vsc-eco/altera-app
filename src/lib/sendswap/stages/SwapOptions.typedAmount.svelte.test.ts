/**
 * The amount the swap takes after a Sell token change. Found by the SDK
 * widget's user flows (24.12): the old amount, converted into the new token by
 * a price read that answered late, replaced the amount typed meanwhile (typed
 * 0.1 STARPRO, signed 0.063: the earlier 5,000 3SP converted). The real
 * SwapOptions, data sources stubbed as in SwapOptions.refresh-pools.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';

type Pool = {
	contractId: string;
	asset0: string;
	asset1: string;
	reserve0: bigint;
	reserve1: bigint;
};

const start = (): Record<string, Pool> => ({
	'HIVE/HBD': {
		contractId: 'pool-hive-hbd',
		asset0: 'hive',
		asset1: 'hbd',
		reserve0: 1_000_000_000n,
		reserve1: 250_000_000n
	},
	'BTC/HBD': {
		contractId: 'pool-btc-hbd',
		asset0: 'btc',
		asset1: 'hbd',
		reserve0: 100_000_000n,
		reserve1: 90_000_000n
	},
	'ETH/HBD': {
		contractId: 'pool-eth-hbd',
		asset0: 'eth',
		asset1: 'hbd',
		reserve0: 100n * 10n ** 18n,
		reserve1: 300_000_000n
	},
	'HBD/USDC': {
		contractId: 'pool-hbd-usdc',
		asset0: 'hbd',
		asset1: 'usdc',
		reserve0: 100_000_000n,
		reserve1: 100_000_000_000n
	},
	'TKN/HBD': {
		contractId: 'pool-tkn-hbd',
		asset0: 'tkn',
		asset1: 'hbd',
		reserve0: 10_000_000n,
		reserve1: 50_000_000n
	},
	// A second custom token, so a refresh can find one custom pool answering
	// and the other not.
	'TK2/HBD': {
		contractId: 'pool-tk2-hbd',
		asset0: 'tk2',
		asset1: 'hbd',
		reserve0: 20_000_000n,
		reserve1: 40_000_000n
	}
});

const h = vi.hoisted(() => ({
	auth: {
		status: 'authenticated',
		value: { did: 'hive:alice', username: 'alice', provider: 'aioha' } as Record<string, unknown>
	},
	pools: {} as Record<string, unknown>,
	down: [] as string[],
	calls: [] as string[],
	state: null as unknown,
	/** Exchange rates: none by default (a conversion gives 0), or held. */
	rates: (async () => null) as (...args: unknown[]) => Promise<unknown>
}));
h.pools = start();

const token = {
	symbol: 'tkn',
	label: 'TKN',
	name: 'Test token',
	decimals: 3,
	contractId: 'vsc1TestToken',
	poolContractId: 'pool-tkn-hbd',
	routerRegistered: true
};
const token2 = {
	...token,
	symbol: 'tk2',
	label: 'TK2',
	name: 'Second token',
	contractId: 'vsc1TestToken2',
	poolContractId: 'pool-tk2-hbd'
};

vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () => h.auth
}));
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: (...args: unknown[]) => h.rates(...args)
}));
vi.mock('$lib/tokens/customTokens', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/tokens/customTokens')>()),
	fetchCustomTokens: async () => [token, token2]
}));
vi.mock('$lib/pools/swapCalc', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/pools/swapCalc')>();
	return {
		...real,
		fetchTypedPoolDepths: vi.fn(async (a: string, b: string) => {
			h.calls.push(`${a}/${b}`);
			const key = `${a.toUpperCase()}/${b.toUpperCase()}`;
			if (h.down.includes(key)) throw new Error('node unreachable');
			const p = h.pools[key];
			return p ? { ...(p as object) } : null;
		})
	};
});
vi.mock('$lib/sendswap/utils/txState.svelte', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/sendswap/utils/txState.svelte')>();
	return { ...real, useSwapState: () => h.state };
});

const { SwapTxState } = await import('$lib/sendswap/utils/txState.svelte');
const { Coin, Network } = await import('$lib/sendswap/utils/sendOptions');
const { customTokenCoin } = await import('$lib/tokens/customTokens');
const { default: SwapOptions } = await import('./SwapOptions.svelte');

const until = async (cond: () => boolean, ms = 20_000) => {
	const t0 = Date.now();
	while (!cond()) {
		if (Date.now() - t0 > ms) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 25));
	}
};

type C = { value: string };
/** Open /swap for `amount` of `from` -> `to` and wait for its first quote. */
async function openSwap(from: C, to: C, amount: string) {
	const st = new SwapTxState();
	st.from = { coin: from as never, network: Network.magi };
	st.to = { coin: to as never, network: Network.magi };
	st.fromAmount = amount;
	h.state = st;
	const before = h.calls.length;
	render(SwapOptions, { props: { editStage: () => {} } as never });
	// A Magi pair is reached through Advanced, so switch it on and pick the
	// pair, as a user does. Advanced is remembered now (owner 21.12), so this
	// ensures rather than toggles: a second open in the same test file inherits
	// the first one's choice, and a blind click would switch it back off.
	const box = screen.getByRole('checkbox', { name: 'Advanced' }) as HTMLInputElement;
	if (!box.checked) await fireEvent.click(box);
	await until(() => box.checked);
	st.from = { coin: from as never, network: Network.magi };
	st.to = { coin: to as never, network: Network.magi };
	await until(() => h.calls.length > before + 1);
	await new Promise((r) => setTimeout(r, 300));
	// The user types the amount once the pools are in.
	const sell = document.querySelector('.swap-section input') as HTMLInputElement;
	sell.focus();
	await fireEvent.input(sell, { target: { value: amount } });
	await until(() => !!st.minAmountOut);
	return st;
}

afterEach(() => {
	cleanup();
	h.pools = start();
	h.calls.length = 0;
	h.rates = async () => null;
});

describe('SwapOptions: a Sell token change while the old amount converts', () => {
	it('the amount typed after the change is the one the swap takes', async () => {
		const st = await openSwap(customTokenCoin(token), Coin.hbd, '5');
		expect(st.fromAmount).toBe('5');
		// From now on every price read waits until released.
		const held: ((v: unknown) => void)[] = [];
		h.rates = () => new Promise((resolve) => held.push(resolve));
		st.from = { coin: customTokenCoin(token2) as never, network: Network.magi };
		await until(() => held.length > 0);
		const sell = document.querySelector('.swap-section input') as HTMLInputElement;
		sell.focus();
		await fireEvent.input(sell, { target: { value: '2' } });
		await until(() => st.fromAmount === '2');
		// The late answers: 1 TKN = 0.5 TK2, so the old 5 would read 2.5.
		const rate = new Proxy({}, { get: () => 0.5 });
		for (const answer of held) answer(rate);
		await new Promise((r) => setTimeout(r, 500));
		expect(st.fromAmount).toBe('2');
		expect((document.querySelector('.swap-section input') as HTMLInputElement).value).toBe('2');
	});
	it('two quick Sell token changes answered out of order: the later token wins', async () => {
		const st = await openSwap(customTokenCoin(token), Coin.hbd, '5');
		// Every price read waits; the answer depends on the coin converted to.
		const held: { to: string; answer: (v: unknown) => void }[] = [];
		h.rates = (_via: unknown, _from: unknown, to: unknown) =>
			new Promise((resolve) => held.push({ to: (to as { value: string }).value, answer: resolve }));
		const rate = (r: number) => new Proxy({}, { get: () => r });
		st.from = { coin: customTokenCoin(token2) as never, network: Network.magi };
		await until(() => held.some((x) => x.to === customTokenCoin(token2).value));
		st.from = { coin: Coin.hive as never, network: Network.magi };
		await until(() => held.some((x) => x.to === Coin.hive.value));
		// HIVE's answer first (5 TKN = 20 HIVE), the earlier TK2 one last (2.5).
		for (const x of held.filter((x) => x.to === Coin.hive.value)) x.answer(rate(4));
		await new Promise((r) => setTimeout(r, 300));
		for (const x of held.filter((x) => x.to !== Coin.hive.value)) x.answer(rate(0.5));
		await new Promise((r) => setTimeout(r, 500));
		expect(st.from?.coin.value).toBe(Coin.hive.value);
		expect(st.fromAmount).toBe('20');
	});
});
