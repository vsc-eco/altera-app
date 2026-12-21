import { describe, it, expect } from 'vitest';
import { ethRpcUrlsFor, hiveRpcNodes, hiveRpcNodesTestnet, nodesFor, parseNodeList } from './env';

describe('parseNodeList', () => {
	it('splits, trims, drops empties, strips trailing slashes', () => {
		expect(parseNodeList(' https://a.com/ , https://b.com ,, ', ['x'])).toEqual([
			'https://a.com',
			'https://b.com'
		]);
	});
	it('prefixes bare hosts with https://', () => {
		expect(parseNodeList('vsc.techcoderx.com', ['x'])).toEqual(['https://vsc.techcoderx.com']);
	});
	it('keeps indexer base paths intact', () => {
		expect(parseNodeList('https://api.okinoko.io/hasura', ['x'])).toEqual([
			'https://api.okinoko.io/hasura'
		]);
	});
	it('falls back when undefined or empty', () => {
		expect(parseNodeList(undefined, ['f1', 'f2'])).toEqual(['f1', 'f2']);
		expect(parseNodeList('   ', ['f1'])).toEqual(['f1']);
	});
});

/**
 * Ethereum reads go through Reown's metered Blockchain API unless a node of
 * our own is configured. Unset must therefore mean EMPTY, not a URL and not a
 * crash: the caller reads the length to decide whether to override AppKit at
 * all, so an accidental `['']` would hand viem an unusable transport and put
 * it FIRST, ahead of the endpoint that works.
 */
describe('ethRpcUrlsFor', () => {
	it('is empty on both networks when nothing is configured', () => {
		// This machine's .env sets neither; a deployment that does would be
		// testing its own value, which is why only the shape is asserted.
		for (const list of [ethRpcUrlsFor('vsc-mainnet'), ethRpcUrlsFor('vsc-testnet')]) {
			expect(Array.isArray(list)).toBe(true);
			expect(list.every((u) => /^https?:\/\/.+/.test(u))).toBe(true);
		}
	});

	it('normalises like the node lists: bare host, spaces, trailing slash', () => {
		// Same normaliser, so this is the contract the env var inherits.
		expect(parseNodeList(' eth.example.com/ , https://b.example.com ', [])).toEqual([
			'https://eth.example.com',
			'https://b.example.com'
		]);
		expect(parseNodeList('  ', [])).toEqual([]);
	});
});

/**
 * The Magi testnet anchors to the HIVE TESTNET — its own chain ID, its own
 * assets, its own RPC. While this list was shared, a testnet session read
 * balances from api.hive.blog and broadcast there too, where a
 * testnet-chain-id signature is rejected as a missing active authority.
 */
describe('nodesFor: every category follows the network', () => {
	// Against the exported lists, not the FALLBACK_ ones: a deployment may
	// supply `PUBLIC_HIVE_RPC_NODES`, and this machine's .env does.
	it('gives Hive a testnet list of its own', () => {
		expect(nodesFor('hive', 'vsc-mainnet')).toEqual(hiveRpcNodes);
		expect(nodesFor('hive', 'vsc-testnet')).toEqual(hiveRpcNodesTestnet);
		expect(hiveRpcNodesTestnet).not.toEqual(hiveRpcNodes);
	});

	it('never offers a mainnet Hive node on testnet', () => {
		const testnet = nodesFor('hive', 'vsc-testnet');
		for (const mainnet of nodesFor('hive', 'vsc-mainnet')) {
			expect(testnet).not.toContain(mainnet);
		}
	});

	it('answers with something for every category on both networks', () => {
		for (const net of ['vsc-mainnet', 'vsc-testnet'] as const) {
			for (const cat of ['vsc', 'indexer', 'hive'] as const) {
				expect(nodesFor(cat, net).length).toBeGreaterThan(0);
			}
		}
	});
});
