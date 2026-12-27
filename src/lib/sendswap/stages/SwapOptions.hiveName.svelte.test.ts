/**
 * The receiver's Hive name check under mainnet weather. Hive nodes that do not
 * agree in time are asked again before the field says so (the error used to
 * need the name typed again), and the connected account itself is never asked
 * about: it signed in, and asking only added a way to refuse when Hive is slow.
 * The real SwapOptions, data sources stubbed as in SwapOptions.typedAmount.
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
	rates: (async () => null) as (...args: unknown[]) => Promise<unknown>,
	/** hiveAccountExists, one answer per call (the last repeats). */
	exists: [] as (boolean | 'unreachable' | 'slow')[],
	asked: [] as string[]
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
vi.mock('$lib/magiTransactions/bitcoin/swapDeposit', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/bitcoin/swapDeposit')>()),
	hiveAccountExists: async (name: string) => {
		h.asked.push(name);
		const a = h.exists.length > 1 ? h.exists.shift()! : h.exists[0];
		// 'slow': fails after 6 s, as when the nodes' limit runs out.
		if (a === 'slow') await new Promise((r) => setTimeout(r, 6_000));
		if (a === 'unreachable' || a === 'slow')
			throw new Error('The Hive nodes did not agree whether it exists.');
		return a;
	}
}));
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

/** Open /swap HIVE -> HBD kept on Magi with Advanced on, and type `to` as the receiver. */
async function typeReceiver(to: string) {
	const st = new SwapTxState();
	st.from = { coin: Coin.hive as never, network: Network.magi };
	st.to = { coin: Coin.hbd as never, network: Network.magi };
	h.state = st;
	render(SwapOptions, { props: { editStage: () => {} } as never });
	const box = screen.getByRole('checkbox', { name: 'Advanced' }) as HTMLInputElement;
	if (!box.checked) await fireEvent.click(box);
	await until(() => box.checked);
	st.from = { coin: Coin.hive as never, network: Network.magi };
	st.to = { coin: Coin.hbd as never, network: Network.magi };
	const field = (await screen.findByLabelText('Recipient address')) as HTMLTextAreaElement;
	await fireEvent.input(field, { target: { value: to } });
	return field;
}

const CANNOT = 'Could not check that Hive account. Try again.';

afterEach(() => {
	cleanup();
	h.pools = start();
	h.calls.length = 0;
	h.asked.length = 0;
	h.exists = [];
});

describe('SwapOptions: the receiver Hive name check', () => {
	it('Hive slow twice, then an answer: no error, asked three times', async () => {
		h.exists = ['unreachable', 'unreachable', true];
		await typeReceiver('bob');
		await until(() => h.asked.length === 3, 15_000);
		await new Promise((r) => setTimeout(r, 200));
		expect(screen.queryByText(CANNOT)).toBeNull();
		expect(h.asked).toEqual(['bob', 'bob', 'bob']);
	}, 25_000);

	it('Hive unreachable on every try: says so after the third', async () => {
		h.exists = ['unreachable'];
		await typeReceiver('bob');
		await screen.findByText(CANNOT, undefined, { timeout: 15_000 });
		expect(h.asked).toEqual(['bob', 'bob', 'bob']);
	}, 25_000);

	it("a check that waited out the nodes' limit: said at once, not tried again", async () => {
		h.exists = ['slow'];
		await typeReceiver('bob');
		await screen.findByText(CANNOT, undefined, { timeout: 10_000 });
		await new Promise((r) => setTimeout(r, 2_500));
		expect(h.asked).toEqual(['bob']);
	}, 25_000);

	it('a name Hive does not have: said at once, not asked again', async () => {
		h.exists = [false];
		await typeReceiver('bobb');
		await screen.findByText('There is no Hive account bobb.', undefined, { timeout: 5_000 });
		await new Promise((r) => setTimeout(r, 2_500));
		expect(h.asked).toEqual(['bobb']);
	}, 25_000);

	it('the connected account as the receiver: never asked about, even with Hive down', async () => {
		h.exists = ['unreachable'];
		await typeReceiver('alice');
		await new Promise((r) => setTimeout(r, 1_500));
		expect(h.asked).toEqual([]);
		expect(screen.queryByText(CANNOT)).toBeNull();
	}, 25_000);

	it('a name changed while Hive is retried: the old one is dropped', async () => {
		h.exists = ['unreachable'];
		const field = await typeReceiver('bob');
		await until(() => h.asked.length === 1, 5_000);
		h.exists = [true];
		await fireEvent.input(field, { target: { value: 'carol' } });
		await until(() => h.asked.includes('carol'), 5_000);
		await new Promise((r) => setTimeout(r, 4_500));
		expect(h.asked.filter((n) => n === 'bob')).toHaveLength(1);
		expect(screen.queryByText(CANNOT)).toBeNull();
	}, 25_000);
});
