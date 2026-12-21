/**
 * SWAP-STALE-QUOTE-1, every pool kind: the 30 s refresh re-reads the BTC/HBD
 * pool, the EVM pools (ETH/HBD, HBD/USDC) and each custom token's pool, not
 * only HIVE/HBD. For each, an open /swap quotes what a freshly opened page
 * quotes after that pool moves. The real SwapOptions, with only its data
 * sources stubbed: pool reserves come from a mutable "chain".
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
	state: null as unknown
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
	getExchangeRates: async () => null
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

/** The pool `key` moves; the open page must quote what a fresh page quotes. */
async function movesWithThePool(from: C, to: C, amount: string, key: string, moved: Partial<Pool>) {
	vi.useFakeTimers({ toFake: ['setInterval'] });
	const open = await openSwap(from, to, amount);
	const atOpen = open.minAmountOut!;

	h.pools[key] = { ...(h.pools[key] as Pool), ...moved };
	const fetches = h.calls.length;
	vi.advanceTimersByTime(30_000);
	await until(() => h.calls.length > fetches);
	await until(() => open.minAmountOut !== atOpen, 5_000).catch(() => {});
	const refreshed = open.minAmountOut;

	cleanup();
	vi.useRealTimers();
	const fresh = await openSwap(from, to, amount);
	expect(fresh.minAmountOut).not.toBe(atOpen); // the move changes the quote
	expect(refreshed).toBe(fresh.minAmountOut);
}

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	h.pools = start();
	h.down = [];
	h.calls.length = 0;
});

/** A refresh the node does not answer for pool `key`: the open page keeps
 *  that pool's last reserves, so it still quotes what it quoted. */
async function keepsThePoolWhenItDoesNotAnswer(
	from: C,
	to: C,
	amount: string,
	key: string,
	moved: Partial<Pool>
) {
	vi.useFakeTimers({ toFake: ['setInterval'] });
	const open = await openSwap(from, to, amount);
	const atOpen = open.minAmountOut!;
	const outAtOpen = open.toAmount;

	h.down = [key];
	h.pools[key] = { ...(h.pools[key] as Pool), ...moved };
	const fetches = h.calls.length;
	vi.advanceTimersByTime(30_000);
	await until(() => h.calls.length > fetches + 1);
	await new Promise((r) => setTimeout(r, 300));
	open.fromAmount = amount; // the quote is recomputed on the pools the page now holds
	await new Promise((r) => setTimeout(r, 300));
	expect(open.minAmountOut).toBe(atOpen);
	expect(open.toAmount).toBe(outAtOpen);
}

describe('/swap re-reads every pool kind while it is open (SWAP-STALE-QUOTE-1)', () => {
	it('BTC/HBD: after the pool moves, the open page quotes what a fresh page quotes', async () => {
		// BTC gets ~10% dearer in HBD.
		await movesWithThePool(Coin.btc, Coin.hbd, '0.01', 'BTC/HBD', {
			reserve0: 95_000_000n,
			reserve1: 99_000_000n
		});
	}, 90_000);

	it('ETH/HBD (EVM pool): after the pool moves, the open page quotes what a fresh page quotes', async () => {
		await movesWithThePool(Coin.eth, Coin.hbd, '0.1', 'ETH/HBD', {
			reserve0: 95n * 10n ** 18n,
			reserve1: 330_000_000n
		});
	}, 90_000);

	it('a custom token pool: after the pool moves, the open page quotes what a fresh page quotes', async () => {
		await movesWithThePool(customTokenCoin(token), Coin.hbd, '10', 'TKN/HBD', {
			reserve0: 9_500_000n,
			reserve1: 55_000_000n
		});
	}, 90_000);

	it('ETH/HBD (EVM pool): a refresh the node does not answer keeps the last reserves', async () => {
		await keepsThePoolWhenItDoesNotAnswer(Coin.eth, Coin.hbd, '0.1', 'ETH/HBD', {
			reserve0: 95n * 10n ** 18n,
			reserve1: 330_000_000n
		});
	}, 90_000);

	it('a custom token pool: a refresh the node does not answer keeps the last reserves', async () => {
		await keepsThePoolWhenItDoesNotAnswer(customTokenCoin(token), Coin.hbd, '10', 'TKN/HBD', {
			reserve0: 9_500_000n,
			reserve1: 55_000_000n
		});
	}, 90_000);

	it('one pool that does not answer does not stop the other pools from refreshing', async () => {
		vi.useFakeTimers({ toFake: ['setInterval'] });
		const open = await openSwap(Coin.hive, Coin.hbd, '1000');
		const atOpen = open.minAmountOut!;

		// A custom pool stops answering while HIVE gets ~10% dearer in HBD.
		h.down = ['TKN/HBD'];
		h.pools['HIVE/HBD'] = {
			...(h.pools['HIVE/HBD'] as Pool),
			reserve0: 950_000_000n,
			reserve1: 275_000_000n
		};
		const fetches = h.calls.length;
		vi.advanceTimersByTime(30_000);
		await until(() => h.calls.length > fetches + 1);
		await until(() => open.minAmountOut !== atOpen, 5_000).catch(() => {});
		const refreshed = open.minAmountOut;

		cleanup();
		vi.useRealTimers();
		h.down = []; // the reference page opens with every pool up
		const fresh = await openSwap(Coin.hive, Coin.hbd, '1000');
		expect(fresh.minAmountOut).not.toBe(atOpen);
		expect(refreshed).toBe(fresh.minAmountOut);
	}, 90_000);
});
