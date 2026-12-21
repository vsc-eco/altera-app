/**
 * Owner 17.12: the swap card opens on what the connected wallet pays from
 * itself. A Hive wallet (Keychain, HiveAuth, Ledger, ...) opens on HIVE on
 * Hive, an EVM wallet (MetaMask, WalletConnect, ...) on ETH on Ethereum, a
 * Bitcoin wallet (Leather, Xverse, ...) on BTC on Bitcoin. A source the wallet
 * already pays from is kept; a pick made after the login is never undone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync } from 'svelte';

const h = vi.hoisted(() => ({
	auth: null as unknown as { value: Record<string, unknown> }
}));

vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () => h.auth.value
}));
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/') } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/tokens/customTokens', () => ({
	fetchCustomTokens: async () => [],
	customTokenCoin: vi.fn()
}));
vi.mock('$lib/sendswap/utils/sendUtils', () => ({ scanForBalance: vi.fn() }));
vi.mock('$lib/sendswap/StepsMachine.svelte', async () => ({
	default: (await import('$lib/sendswap/testing/TxStateProbe.svelte')).default
}));
vi.mock('$lib/sendswap/stages/TransferSidebar.svelte', async () => ({
	default: (await import('$lib/sendswap/testing/StubStage.svelte')).default
}));

const { default: SendSwap } = await import('$lib/sendswap/SendSwap.svelte');
const { txStateProbe } = await import('$lib/sendswap/testing/txStateProbe');
const { SWAP_PAGE_PREF_KEY } = await import('$lib/sendswap/utils/swapPersistence');

const hive = {
	status: 'authenticated',
	value: { did: 'hive:alice', username: 'alice', provider: 'aioha', address: 'alice' }
};
const evm = {
	status: 'authenticated',
	value: {
		did: 'did:pkh:eip155:1:0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
		address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
		provider: 'reown'
	}
};
const btc = {
	status: 'authenticated',
	value: {
		did: 'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
		address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
		provider: 'reown'
	}
};

/** Open the swap page for `login`; returns "coin/network" of each side. */
function open(login: unknown) {
	const auth = $state({ value: login as Record<string, unknown> });
	h.auth = auth;
	render(SendSwap, { txType: 'swap' });
	flushSync();
	const st = txStateProbe.state!;
	const pair = () => ({
		from: `${st.from?.coin.value}/${st.from?.network.value}`,
		to: `${st.to?.coin.value}/${st.to?.network.value}`
	});
	return { auth, st, pair };
}
const store = (fromCoin: string, fromNetwork: string, toCoin: string, toNetwork: string) =>
	localStorage.setItem(
		SWAP_PAGE_PREF_KEY,
		JSON.stringify({ fromCoin, fromNetwork, toCoin, toNetwork })
	);

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe('the swap page opens on the connected wallet’s own asset', () => {
	it('logged out: BTC on Bitcoin to HIVE on Hive, as before', () => {
		const { pair } = open({ status: 'none' });
		expect(pair()).toEqual({ from: 'btc/btc_mainnet', to: 'hive/hive_mainnet' });
	});

	it('a Hive wallet: HIVE on Hive, paid into BTC', () => {
		const { pair } = open(hive);
		expect(pair()).toEqual({ from: 'hive/hive_mainnet', to: 'btc/btc_mainnet' });
	});

	it('an EVM wallet: ETH on Ethereum', () => {
		const { pair } = open(evm);
		expect(pair()).toEqual({ from: 'eth/eth_mainnet', to: 'hive/hive_mainnet' });
	});

	it('a Bitcoin wallet: BTC on Bitcoin', () => {
		const { pair } = open(btc);
		expect(pair()).toEqual({ from: 'btc/btc_mainnet', to: 'hive/hive_mainnet' });
	});

	it('a stored source the wallet pays from is kept (a Hive wallet’s HBD)', () => {
		store('hbd', 'hive_mainnet', 'usdc', 'eth_mainnet');
		const { pair } = open(hive);
		expect(pair().from).toBe('hbd/hive_mainnet');
	});

	it('a stored source the wallet cannot pay from is replaced (HBD for an EVM wallet)', () => {
		store('hbd', 'hive_mainnet', 'btc', 'btc_mainnet');
		const { pair } = open(evm);
		expect(pair()).toEqual({ from: 'eth/eth_mainnet', to: 'btc/btc_mainnet' });
	});

	it('a stored Magi source goes to its own chain when the wallet pays there', () => {
		store('hbd', 'magi', 'btc', 'btc_mainnet');
		const { pair } = open(hive);
		expect(pair().from).toBe('hbd/hive_mainnet');
	});

	it('the login landing after the page opened moves the source then', () => {
		const { auth, pair } = open({ status: 'pending' });
		expect(pair().from).toBe('btc/btc_mainnet');
		auth.value = evm;
		flushSync();
		expect(pair().from).toBe('eth/eth_mainnet');
	});

	it('switching to another wallet moves the source to its asset', () => {
		const { auth, pair } = open(hive);
		expect(pair().from).toBe('hive/hive_mainnet');
		auth.value = evm;
		flushSync();
		expect(pair().from).toBe('eth/eth_mainnet');
	});

	it('a custom token picked before the login survives it', async () => {
		// Custom tokens are pickable with Advanced off (owner 21.12), and
		// logged out is exactly when one gets picked — so the login that
		// follows must not replace it with whatever the wallet holds. It is not
		// in the static catalog and has no chain but Magi, so there is nothing
		// to move it to anyway.
		const { auth, st, pair } = open({ status: 'pending' });
		const { Network } = await import('$lib/sendswap/utils/sendOptions');
		st.from = {
			coin: { value: 'tkn', label: 'TKN', unit: 'TKN', icon: '', decimalPlaces: 3 },
			network: Network.magi
		};
		flushSync();
		auth.value = hive as unknown as Record<string, unknown>;
		flushSync();
		expect(pair().from).toBe('tkn/magi');
	});

	it('a pick made after the login is not undone', async () => {
		const { st, pair } = open(hive);
		const { Coin, Network } = await import('$lib/sendswap/utils/sendOptions');
		st.from = { coin: Coin.btc, network: Network.btcMainnet };
		flushSync();
		expect(pair().from).toBe('btc/btc_mainnet');
	});
});
