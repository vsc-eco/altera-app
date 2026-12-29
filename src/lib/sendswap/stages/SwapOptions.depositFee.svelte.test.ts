/**
 * DEPOSIT-PROOFFEE-1 on the swap card: a swap PAID FROM Ethereum is a deposit
 * first, and the bridge takes `pf-<asset>` out of it before routing, so the
 * pool only ever sees `amount - fee`.
 *
 * The expensive half of that is `min_amount_out`. Quoted on the full amount it
 * is a floor the swap cannot reach: the router misses it and sends the payment
 * back to Ethereum less fees. That is what filled 2026-12-26/27 with refunds.
 *
 * Pinned relationally rather than against a hard-coded figure: a swap of 15
 * USDC from Ethereum with a 0.15 fee must quote EXACTLY what a swap of 14.85
 * quotes with no fee, and must not quote what 15 does.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';

const h = vi.hoisted(() => ({
	auth: {
		status: 'authenticated',
		value: { did: 'hive:alice', username: 'alice', provider: 'aioha' } as Record<string, unknown>
	},
	state: null as unknown,
	/** Whether the DEPLOYED bridge charges it (testnet first). */
	feeActive: false
}));

const POOLS: Record<string, unknown> = {
	'HIVE/HBD': {
		contractId: 'pool-hive-hbd',
		asset0: 'hive',
		asset1: 'hbd',
		reserve0: 1_000_000_000n,
		reserve1: 250_000_000n
	},
	'HBD/USDC': {
		contractId: 'pool-hbd-usdc',
		asset0: 'hbd',
		asset1: 'usdc',
		reserve0: 100_000_000n,
		reserve1: 100_000_000_000n
	}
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
	fetchCustomTokens: async () => []
}));
vi.mock('$lib/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/constants')>()),
	get EVM_DEPOSIT_PROOF_FEE_ACTIVE() {
		return h.feeActive;
	}
}));
vi.mock('$lib/pools/swapCalc', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/pools/swapCalc')>();
	return {
		...real,
		fetchTypedPoolDepths: vi.fn(async (a: string, b: string) => {
			const p = POOLS[`${a.toUpperCase()}/${b.toUpperCase()}`];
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
const { default: SwapOptions } = await import('./SwapOptions.svelte');
const { evmProofFee } = await import('$lib/stores/currentBalance');

const until = async (cond: () => boolean, ms = 20_000) => {
	const t0 = Date.now();
	while (!cond()) {
		if (Date.now() - t0 > ms) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 25));
	}
};

/** Mount the card on a USDC -> HIVE swap paid from `network`, and wait for the
 *  quote it settles on. */
async function quote(amount: string, network: (typeof Network)[keyof typeof Network]) {
	const st = new SwapTxState();
	st.from = { coin: Coin.usdc, network } as never;
	st.to = { coin: Coin.hive, network: Network.hiveMainnet } as never;
	h.state = st;
	render(SwapOptions, { props: { editStage: vi.fn() } as never });
	// Typed, as a user does: the card drives its own amount state from the field.
	const sell = () => document.querySelectorAll('.swap-section')[0].querySelector('input')!;
	await until(() => !!document.querySelectorAll('.swap-section')[0]?.querySelector('input'));
	await new Promise((r) => setTimeout(r, 300));
	sell().focus();
	await fireEvent.input(sell(), { target: { value: amount } });
	await until(() => !!st.minAmountOut && st.minAmountOut !== '0');
	return {
		minAmountOut: st.minAmountOut as string,
		expectedOutput: st.expectedOutput as string,
		/** The source the card settled on: it rewrites one it cannot offer. */
		fromNetwork: (st.from as { network: { value: string } }).network.value
	};
}

beforeEach(() => {
	localStorage.clear();
	h.feeActive = false;
	evmProofFee.set({ eth: 0, usdc: 0 });
});
afterEach(() => {
	cleanup();
	h.state = null;
});

describe('the swap card quotes what the bridge will actually swap', () => {
	it('a swap paid from Ethereum is quoted on the amount less the proving fee', async () => {
		// What 14.85 USDC gets, with nothing taken off.
		const net = await quote('14.85', Network.ethMainnet);
		cleanup();
		// What 15 USDC gets when the bridge keeps 0.15 of it first.
		h.feeActive = true;
		evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
		const gross = await quote('15', Network.ethMainnet);

		expect(gross.minAmountOut).toBe(net.minAmountOut);
		expect(gross.expectedOutput).toBe(net.expectedOutput);
	}, 30_000);

	it('quoting the full amount would promise a floor the swap cannot reach', async () => {
		// The bug this fixes: with the fee ignored, 15 USDC quotes a higher
		// minimum than the 14.85 the pool is actually given, and the swap misses
		// it on chain.
		const ignored = await quote('15', Network.ethMainnet);
		cleanup();
		const real = await quote('14.85', Network.ethMainnet);
		expect(BigInt(ignored.minAmountOut)).toBeGreaterThan(BigInt(real.minAmountOut));
	}, 30_000);

	/** The card rewrites a source it cannot offer (with Advanced off it offers
	 *  mainnet chains only), so the two tests above are only about the Ethereum
	 *  source if the card really kept it. The Magi source pays no fee by
	 *  `paysDepositProofFee`, which depositProofFee.test.ts pins directly. */
	it('the tests above really are quoting an Ethereum source', async () => {
		const q = await quote('15', Network.ethMainnet);
		expect(q.fromNetwork).toBe(Network.ethMainnet.value);
	}, 30_000);

	it('the amount to receive typed: the input covers the proving fee as well', async () => {
		const receive = async () => {
			await quote('15', Network.ethMainnet);
			const st = h.state as InstanceType<typeof SwapTxState>;
			const buy = document.querySelectorAll('.swap-section')[1].querySelector('input')!;
			buy.focus();
			await fireEvent.input(buy, { target: { value: '100' } });
			await until(() => !!st.fromAmount && st.fromAmount !== '15');
			await new Promise((r) => setTimeout(r, 300));
			return { pays: Number(st.fromAmount), gets: st.expectedOutput };
		};
		const free = await receive();
		cleanup();
		h.feeActive = true;
		evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
		const charged = await receive();
		expect(charged.gets).toBe(free.gets);
		expect(charged.pays).toBeCloseTo(free.pays + 0.15, 6);
	}, 30_000);
});
