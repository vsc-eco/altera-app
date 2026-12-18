import { afterEach, describe, expect, it, vi } from 'vitest';
import { chainIdFromDid } from './evmOnChainBalances';

const net = vi.hoisted(() => ({ testnet: false }));
vi.mock('../../../client', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../../client')>()),
	isVscTestnet: () => net.testnet
}));
vi.mock('$lib/constants', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/constants')>();
	return {
		...real,
		get ETH_CHAIN_ID() {
			return net.testnet ? 11155111 : 1;
		}
	};
});

const did = 'did:pkh:eip155:1:0x9804b6E1958A8e325471D81125E232AEB1Da5b90';

describe('chainIdFromDid', () => {
	afterEach(() => {
		net.testnet = false;
	});

	it('reads Ethereum mainnet for a Magi Ethereum identity on mainnet', () => {
		expect(chainIdFromDid(did)).toBe(1);
	});

	it('reads Sepolia for the same identity on the Magi testnet (Magi names it eip155:1 there too)', () => {
		net.testnet = true;
		expect(chainIdFromDid(did)).toBe(11155111);
	});

	it('keeps any other chain a DID names, and falls back to the network chain without one', () => {
		net.testnet = true;
		expect(chainIdFromDid('did:pkh:eip155:137:0x9804b6E1958A8e325471D81125E232AEB1Da5b90')).toBe(
			137
		);
		expect(chainIdFromDid(undefined)).toBe(11155111);
		net.testnet = false;
		expect(chainIdFromDid(undefined)).toBe(1);
	});
});
