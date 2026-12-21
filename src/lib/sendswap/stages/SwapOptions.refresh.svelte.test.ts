/**
 * SWAP-STALE-QUOTE-1: /swap read the pool reserves once, when the page opened,
 * and kept quoting (and storing the min_amount_out the review signs) from them
 * however far the pool moved. The real SwapOptions here, with only its data
 * sources stubbed: pool reserves come from a mutable "chain".
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';

const h = vi.hoisted(() => ({
	auth: {
		status: 'authenticated',
		value: { did: 'hive:alice', username: 'alice', provider: 'aioha' } as Record<string, unknown>
	},
	reserves: { HIVE: 1_000_000_000n, HBD: 250_000_000n } as Record<string, bigint>,
	down: false,
	calls: [] as string[],
	state: null as unknown
}));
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
	fetchCustomTokens: async () => []
}));
vi.mock('$lib/pools/swapCalc', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/pools/swapCalc')>();
	return {
		...real,
		fetchTypedPoolDepths: vi.fn(async (a: string, b: string) => {
			h.calls.push(`${a}/${b}`);
			if (a === 'HIVE' && b === 'HBD') {
				if (h.down) throw new Error('node unreachable');
				return {
					contractId: 'pool-hive-hbd',
					asset0: 'hive',
					asset1: 'hbd',
					reserve0: h.reserves.HIVE,
					reserve1: h.reserves.HBD
				};
			}
			if (a === 'BTC' && b === 'HBD')
				return {
					contractId: 'pool-btc-hbd',
					asset0: 'btc',
					asset1: 'hbd',
					reserve0: 1_000_000n,
					reserve1: 900_000_000n
				};
			// Both EVM pools exist, as on mainnet: the first load waits for them
			// (and skips refreshes until it settles), so without them the page
			// would still be loading when the 30 s refresh fires.
			if (a === 'ETH' && b === 'HBD')
				return {
					contractId: 'pool-eth-hbd',
					asset0: 'eth',
					asset1: 'hbd',
					reserve0: 100n * 10n ** 18n,
					reserve1: 300_000_000n
				};
			if (a === 'HBD' && b === 'USDC')
				return {
					contractId: 'pool-hbd-usdc',
					asset0: 'hbd',
					asset1: 'usdc',
					reserve0: 100_000_000n,
					reserve1: 100_000_000_000n
				};
			return null;
		})
	};
});
vi.mock('$lib/sendswap/utils/txState.svelte', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/sendswap/utils/txState.svelte')>();
	return { ...real, useSwapState: () => h.state };
});

const { SwapTxState } = await import('$lib/sendswap/utils/txState.svelte');
const { Coin, Network } = await import('$lib/sendswap/utils/sendOptions');
const { default: SwapOptions } = await import('./SwapOptions.svelte');

const until = async (cond: () => boolean, ms = 20_000) => {
	const t0 = Date.now();
	while (!cond()) {
		if (Date.now() - t0 > ms) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 25));
	}
};

/** Open /swap for 1,000 HIVE -> HBD and wait for its first quote. */
async function openSwap() {
	const st = new SwapTxState();
	st.from = { coin: Coin.hive, network: Network.magi };
	st.to = { coin: Coin.hbd, network: Network.magi };
	st.fromAmount = '1000';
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
	st.from = { coin: Coin.hive, network: Network.magi };
	st.to = { coin: Coin.hbd, network: Network.magi };
	await until(() => h.calls.length > before + 1);
	await new Promise((r) => setTimeout(r, 300));
	// The user types the amount once the pools are in.
	const sell = document.querySelector('.swap-section input') as HTMLInputElement;
	sell.focus();
	await fireEvent.input(sell, { target: { value: '1000' } });
	await until(() => !!st.minAmountOut);
	return st;
}

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	h.reserves = { HIVE: 1_000_000_000n, HBD: 250_000_000n };
	h.down = false;
	h.calls.length = 0;
});

describe('/swap re-reads the pool while it is open (SWAP-STALE-QUOTE-1)', () => {
	it('after the pool moves, the open page quotes what a freshly opened page quotes', async () => {
		vi.useFakeTimers({ toFake: ['setInterval'] });
		const open = await openSwap();
		const atOpen = open.minAmountOut!;

		// The chain moves: HIVE gets ~10% dearer in HBD.
		h.reserves = { HIVE: 950_000_000n, HBD: 275_000_000n };
		const fetches = h.calls.length;
		vi.advanceTimersByTime(30_000);
		await until(() => open.minAmountOut !== atOpen);
		expect(h.calls.length).toBeGreaterThan(fetches);

		cleanup();
		vi.useRealTimers();
		const fresh = await openSwap();
		expect(open.minAmountOut).toBe(fresh.minAmountOut);
		expect(BigInt(open.minAmountOut!)).toBeGreaterThan(BigInt(atOpen));
	}, 60_000);

	it('a refresh the node does not answer keeps the last reserves', async () => {
		vi.useFakeTimers({ toFake: ['setInterval'] });
		const open = await openSwap();
		const atOpen = open.minAmountOut!;

		h.down = true;
		h.reserves = { HIVE: 950_000_000n, HBD: 275_000_000n };
		const fetches = h.calls.length;
		vi.advanceTimersByTime(30_000);
		await until(() => h.calls.length > fetches);
		await new Promise((r) => setTimeout(r, 200));
		expect(open.minAmountOut).toBe(atOpen);
	}, 60_000);
});
