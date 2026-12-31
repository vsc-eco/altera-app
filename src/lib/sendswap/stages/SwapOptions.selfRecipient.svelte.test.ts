/**
 * Who the recipient field opens on (owner 31.12).
 *
 * A Bitcoin wallet swapping BTC into HBD and keeping it on Magi is paying
 * ITSELF: the router credits `did:pkh:bip122:…`, which is built from the very
 * address the wallet is signed in with. The field opened empty anyway, so the
 * reader had to find their own address and paste it in — reported from
 * dev.osaswap.com with a MetaMask Bitcoin account.
 *
 * It opens on that address now, for a Bitcoin and an EVM login alike, and ONLY
 * while the payout stays on Magi: on Bitcoin or Ethereum "the receiver is
 * never the wallet" (17.12) still holds, and FX-6 pins it.
 *
 * The real SwapOptions, data sources stubbed as in SwapOptions.hiveName.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';

const BTC_ADDR = 'bc1qm882035g7sx8mva7808g8zuup65k9j87fv9hlk';
const EVM_ADDR = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';

const btcLogin = {
	status: 'authenticated',
	value: {
		did: `did:pkh:bip122:000000000019d6689c085ae165831e93:${BTC_ADDR}`,
		address: BTC_ADDR,
		provider: 'reown'
	} as Record<string, unknown>
};
const evmLogin = {
	status: 'authenticated',
	value: {
		did: `did:pkh:eip155:1:${EVM_ADDR}`,
		// Lower case on the store, as a wallet hands it over: the field must
		// still show the checksummed form the DID carries.
		address: EVM_ADDR.toLowerCase(),
		provider: 'reown'
	} as Record<string, unknown>
};

const h = vi.hoisted(() => ({
	auth: null as unknown as { status: string; value: Record<string, unknown> },
	pools: {} as Record<string, unknown>,
	state: null as unknown
}));
h.auth = {
	status: 'authenticated',
	value: { did: 'hive:alice', username: 'alice', provider: 'aioha' }
};
h.pools = {
	'BTC/HBD': {
		contractId: 'pool-btc-hbd',
		asset0: 'btc',
		asset1: 'hbd',
		reserve0: 100_000_000n,
		reserve1: 90_000_000n
	},
	'HIVE/HBD': {
		contractId: 'pool-hive-hbd',
		asset0: 'hive',
		asset1: 'hbd',
		reserve0: 1_000_000_000n,
		reserve1: 250_000_000n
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
vi.mock('$lib/pools/swapCalc', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/pools/swapCalc')>();
	return {
		...real,
		fetchTypedPoolDepths: vi.fn(async (a: string, b: string) => {
			const p = h.pools[`${a.toUpperCase()}/${b.toUpperCase()}`];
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

const field = () =>
	screen.getByRole('textbox', { name: 'Recipient address' }) as HTMLTextAreaElement;

/** BTC -> HBD with the payout kept on Magi, as a user sets it: Advanced on
 *  (the card drags a Magi pair off Magi while the switch is off,
 *  `leaveMagi`), then the Buy half's own "on Magi" switch — settlement is
 *  `destNetworkChoice`'s to decide, not something `txState.to` can state. */
async function openOnMagi() {
	const st = new SwapTxState();
	st.from = { coin: Coin.btc as never, network: Network.magi };
	st.to = { coin: Coin.hbd as never, network: Network.magi };
	h.state = st;
	render(SwapOptions, { props: { editStage: () => {} } as never });
	const box = screen.getByRole('checkbox', { name: 'Advanced' }) as HTMLInputElement;
	if (!box.checked) await fireEvent.click(box);
	await waitFor(() => expect(box.checked).toBe(true));
	st.from = { coin: Coin.btc as never, network: Network.magi };
	await fireEvent.click(await screen.findByRole('button', { name: 'Buy on Magi' }));
	await waitFor(() => expect(st.to?.network.value).toBe(Network.magi.value));
	await new Promise((r) => setTimeout(r, 300));
	return st;
}

/** BTC -> HIVE, mainnet to mainnet: the payout leaves Magi. */
async function openOnMainnet() {
	const st = new SwapTxState();
	st.from = { coin: Coin.btc as never, network: Network.btcMainnet };
	st.to = { coin: Coin.hive as never, network: Network.hiveMainnet };
	h.state = st;
	render(SwapOptions, { props: { editStage: () => {} } as never });
	await new Promise((r) => setTimeout(r, 300));
	return st;
}

afterEach(() => {
	cleanup();
	h.auth = {
		status: 'authenticated',
		value: { did: 'hive:alice', username: 'alice', provider: 'aioha' }
	};
});

describe('SwapOptions: the recipient field opens on the signed-in account', () => {
	it('a Bitcoin wallet keeping the payout on Magi: its own address, and the router is paid it', async () => {
		h.auth = btcLogin;
		const st = await openOnMagi();
		await waitFor(() => expect(field().value).toBe(BTC_ADDR));
		expect(st.toUsername).toBe(BTC_ADDR);
		// Still just a value: clearing it is allowed, and nothing writes it back.
		await fireEvent.input(field(), { target: { value: '' } });
		await new Promise((r) => setTimeout(r, 200));
		expect(field().value).toBe('');
		expect(st.toUsername).toBe('');
	});

	it('an EVM wallet on Magi: the checksummed address from the DID, not the wallet casing', async () => {
		h.auth = evmLogin;
		await openOnMagi();
		await waitFor(() => expect(field().value).toBe(EVM_ADDR));
	});

	it('a Hive login on Magi keeps its own name (19.12), not an address', async () => {
		await openOnMagi();
		await waitFor(() => expect(field().value).toBe('alice'));
	});

	it('a typed recipient is never written over by the prefill', async () => {
		h.auth = btcLogin;
		const st = await openOnMagi();
		await waitFor(() => expect(field().value).toBe(BTC_ADDR));
		const someoneElse = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
		await fireEvent.input(field(), { target: { value: someoneElse } });
		await new Promise((r) => setTimeout(r, 300));
		expect(field().value).toBe(someoneElse);
		expect(st.toUsername).toBe(someoneElse);
	});

	it('a payout LEAVING Magi still opens empty, wallet login and all (17.12)', async () => {
		h.auth = btcLogin;
		const st = await openOnMainnet();
		expect(field().value).toBe('');
		expect(st.toUsername).toBe('');
	});
});
