/**
 * What the CONNECTED WALLET holds on its own chain, as opposed to what the
 * bridge holds for it on Magi.
 *
 * Two bugs this pins:
 *  - `connectedBal` had no `eth`/`usdc` field at all, so an EVM login's
 *    Ethereum balance was structurally absent and the swap card's "Ethereum
 *    Mainnet" source printed a confident 0 for a wallet with funds.
 *  - `getBalanceSmallestUnits` listed only Hive and BTC mainnet, so
 *    `eth_mainnet` fell through to the Magi column: the Max for an
 *    ETH-from-Ethereum swap was the user's MAGI ETH, a number from the wrong
 *    chain.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';

vi.mock('$lib/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/constants')>()),
	EVM_BRIDGE_ENABLED: true,
	EVM_BRIDGE_CONTRACT_ID: 'vsc1bridge'
}));
vi.mock('$lib/magiTransactions/dhive', () => ({
	DHive: { database: { getAccounts: async () => [] } }
}));

/** The on-chain reader, mocked: these tests are about the WIRING, not wagmi. */
const onChain = vi.fn();
vi.mock('$lib/cards/ConnectedWallet/evmOnChainBalances', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/cards/ConnectedWallet/evmOnChainBalances')>()),
	fetchEvmOnChainBalances: (address: string, chainId: number) => onChain(address, chainId)
}));

const { accountBalance, getBalanceSmallestUnits, startAccountPolling, stopAccountPolling } =
	await import('./currentBalance');
const { chainIdFromDid } = await import('$lib/cards/ConnectedWallet/evmOnChainBalances');
const { Coin, Network } = await import('$lib/sendswap/utils/sendOptions');

type AuthLike = Parameters<typeof startAccountPolling>[0];
const ADDRESS = '0x742d35Cc6634C0532925a3b844Bc454e4438f44e';
const evmLogin = {
	status: 'authenticated',
	value: {
		address: ADDRESS,
		did: `did:pkh:eip155:1:${ADDRESS}`,
		provider: 'reown',
		logout: async () => {},
		openSettings: () => {}
	}
} as unknown as AuthLike;
const hiveLogin = {
	status: 'authenticated',
	value: {
		address: 'alice',
		username: 'alice',
		did: 'hive:alice',
		provider: 'aioha',
		logout: async () => {},
		openSettings: () => {}
	}
} as unknown as AuthLike;

beforeEach(() => {
	onChain.mockReset();
	onChain.mockResolvedValue({ eth: 2_000_000_000_000_000_000, usdc: 7_500_000 });
	vi.stubGlobal(
		'fetch',
		vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						data: {
							getAccountBalance: { hbd: 0, hive: 0 },
							getAccountRC: { amount: 0, block_height: 1 },
							// Nothing on Magi: the wallet's own balance has to carry the card.
							getStateByKeys: {}
						}
					}),
					{ status: 200 }
				)
		)
	);
});

afterEach(() => {
	stopAccountPolling();
	vi.unstubAllGlobals();
	accountBalance.set({ ...get(accountBalance), connectedBal: undefined });
});

const settle = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
	await new Promise((r) => setTimeout(r, 20));
};

describe('on-chain EVM balances reach the store', () => {
	it('fills connectedBal.eth/usdc for an EVM login, from the DID chain', async () => {
		startAccountPolling(evmLogin);
		await settle();
		expect(onChain).toHaveBeenCalledWith(ADDRESS, 1);
		expect(get(accountBalance).connectedBal?.eth).toBe(2_000_000_000_000_000_000);
		expect(get(accountBalance).connectedBal?.usdc).toBe(7_500_000);
	});

	it('is not read at all for a Hive login, which has no EVM wallet', async () => {
		startAccountPolling(hiveLogin);
		await settle();
		expect(onChain).not.toHaveBeenCalled();
	});

	/** A failed read is absent, not zero: the picker must say "not known". */
	it('leaves an asset absent when its read failed', async () => {
		onChain.mockResolvedValue({ eth: 1_000_000_000 }); // usdc leg rejected
		startAccountPolling(evmLogin);
		await settle();
		const bal = get(accountBalance).connectedBal;
		expect(bal?.eth).toBe(1_000_000_000);
		expect(bal?.usdc).toBeUndefined();
	});
});

describe('getBalanceSmallestUnits: mainnet means the connected wallet', () => {
	const snapshot = {
		bal: {
			...{ hbd: 0, hive: 0, btc: 0, resource_credits: 0, last_tx_height: 0 },
			// The MAGI figures, deliberately different from the wallet's.
			eth: 999,
			usdc: 888
		},
		connectedBal: { hive: 0, hbd: 0, eth: 2_000_000_000_000_000_000, usdc: 7_500_000 }
	} as unknown as Parameters<typeof getBalanceSmallestUnits>[0];

	it('reads ETH on Ethereum from the wallet, not from Magi', () => {
		expect(getBalanceSmallestUnits(snapshot, Coin.eth, Network.ethMainnet)).toBe(
			2_000_000_000_000_000_000
		);
	});

	it('reads USDC on Ethereum from the wallet, not from Magi', () => {
		expect(getBalanceSmallestUnits(snapshot, Coin.usdc, Network.ethMainnet)).toBe(7_500_000);
	});

	it('still reads Magi from the Magi column', () => {
		expect(getBalanceSmallestUnits(snapshot, Coin.eth, Network.magi)).toBe(999);
	});

	it('is 0, not the Magi balance, when no wallet is connected', () => {
		const noWallet = { ...snapshot, connectedBal: undefined } as typeof snapshot;
		expect(getBalanceSmallestUnits(noWallet, Coin.eth, Network.ethMainnet)).toBe(0);
	});
});

describe('chainIdFromDid', () => {
	it('takes the chain out of an eip155 DID', () => {
		expect(chainIdFromDid('did:pkh:eip155:11155111:0xabc')).toBe(11155111);
	});

	it('falls back to Ethereum L1 for anything else', () => {
		expect(chainIdFromDid('hive:alice')).toBe(1);
		expect(chainIdFromDid(undefined)).toBe(1);
	});
});
