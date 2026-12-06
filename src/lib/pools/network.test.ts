import { describe, expect, it } from 'vitest';
import { poolNetworkLabel } from './network';

describe('poolNetworkLabel', () => {
	const mainnet = 'Ethereum Mainnet';

	it('names Ethereum Mainnet for an ETH or USDC pool on mainnet', () => {
		expect(poolNetworkLabel(['ETH', 'HBD'], 1, false)).toBe(mainnet);
		expect(poolNetworkLabel(['USDC', 'HBD'], 1, false)).toBe(mainnet);
		expect(poolNetworkLabel(['ETH', 'USDC'], 1, false)).toBe(mainnet);
	});

	it('names Sepolia on testnet', () => {
		expect(poolNetworkLabel(['USDC', 'HBD'], 11155111, true)).toBe('Ethereum (Sepolia)');
	});

	it("names Bitcoin and Hive too, each following the app's network", () => {
		expect(poolNetworkLabel(['BTC', 'HBD'], 1, false)).toBe('Bitcoin Mainnet');
		expect(poolNetworkLabel(['BTC', 'HBD'], 11155111, true)).toBe('Bitcoin Testnet 3');
		expect(poolNetworkLabel(['HIVE', 'HBD'], 1, false)).toBe('Hive Mainnet');
		expect(poolNetworkLabel(['HIVE', 'HBD'], 11155111, true)).toBe('Hive Testnet');
	});

	it('names both sides of a pool bridged from two chains, once each', () => {
		expect(poolNetworkLabel(['ETH', 'BTC'], 1, false)).toBe(
			'Ethereum Mainnet \u00b7 Bitcoin Mainnet'
		);
		// ETH and USDC are the same chain: it is named once, not twice.
		expect(poolNetworkLabel(['ETH', 'USDC'], 1, false)).toBe(mainnet);
	});

	it('matches the symbol in any case', () => {
		expect(poolNetworkLabel(['usdc', 'hbd'], 1, false)).toBe(mainnet);
		expect(poolNetworkLabel(['btc', 'hbd'], 1, false)).toBe('Bitcoin Mainnet');
	});

	it('shows nothing for a pool of assets it cannot place', () => {
		// HBD alone is not Hive: it is the quote asset of every pool here, and a
		// Magi token's pool is not a Hive pool.
		expect(poolNetworkLabel(['STARPRO', 'HBD'], 1, false)).toBeNull();
		// a symbol that only contains ETH is not ETH
		expect(poolNetworkLabel(['WETHX', 'HBD'], 1, false)).toBeNull();
	});

	it('shows nothing for a chain it cannot name', () => {
		expect(poolNetworkLabel(['ETH', 'HBD'], 56, false)).toBeNull();
		// ...but a BTC side still names itself: it does not live on that chain.
		expect(poolNetworkLabel(['ETH', 'BTC'], 56, false)).toBe('Bitcoin Mainnet');
	});
});
