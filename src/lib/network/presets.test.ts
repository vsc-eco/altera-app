import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	HIVE_TESTNET_CHAIN_ID,
	NETWORK_IDS,
	PRESETS,
	applyCustomNetwork,
	applyNetworkPreset,
	currentNetworkChoice,
	matchesPreset,
	readNetworkSettings,
	type Store
} from './presets';

class Mem implements Store {
	m = new Map<string, string>();
	getItem(k: string) {
		return this.m.has(k) ? this.m.get(k)! : null;
	}
	setItem(k: string, v: string) {
		this.m.set(k, v);
	}
	removeItem(k: string) {
		this.m.delete(k);
	}
}

describe('readNetworkSettings', () => {
	it('reads mainnet out of an empty store', () => {
		expect(readNetworkSettings(new Mem())).toEqual({
			networkId: 'vsc-mainnet',
			hiveChainId: '',
			hiveAsset: 'HIVE',
			hbdAsset: 'HBD'
		});
	});

	it('reads back whatever a preset wrote', () => {
		const s = new Mem();
		applyNetworkPreset(s, PRESETS['vsc-testnet']);
		expect(readNetworkSettings(s)).toEqual({
			networkId: 'vsc-testnet',
			hiveChainId: HIVE_TESTNET_CHAIN_ID,
			hiveAsset: 'TESTS',
			hbdAsset: 'TBD'
		});
	});
});

describe('currentNetworkChoice', () => {
	it('names a preset the settings match exactly', () => {
		for (const id of NETWORK_IDS) {
			const s = new Mem();
			applyNetworkPreset(s, PRESETS[id]);
			expect(currentNetworkChoice(readNetworkSettings(s))).toBe(id);
		}
	});

	it('is mainnet for a store nothing has been written to', () => {
		expect(currentNetworkChoice(readNetworkSettings(new Mem()))).toBe('vsc-mainnet');
	});

	/**
	 * The state this page exists to stop: `vsc-network-id` moved to the
	 * testnet by hand while the chain ID, tickers and Hive RPC stayed on
	 * mainnet. It is not testnet — it is a custom network that happens to be
	 * named one, and calling it Testnet in the UI would hide the mismatch.
	 */
	it('calls a half-switched network custom, not testnet', () => {
		const s = new Mem();
		applyNetworkPreset(s, PRESETS['vsc-testnet']);
		s.setItem('hive-network-id', '');
		expect(currentNetworkChoice(readNetworkSettings(s))).toBe('custom');
	});

	it('calls a renamed ticker custom too', () => {
		const s = new Mem();
		applyNetworkPreset(s, PRESETS['vsc-mainnet']);
		s.setItem('prefs-tests', 'POINTS');
		expect(currentNetworkChoice(readNetworkSettings(s))).toBe('custom');
	});

	it('calls an unknown network ID custom', () => {
		const s = new Mem();
		s.setItem('vsc-network-id', 'vsc-devnet');
		expect(currentNetworkChoice(readNetworkSettings(s))).toBe('custom');
	});
});

describe('applyNetworkPreset', () => {
	/**
	 * Node overrides are URLs on the network being LEFT. Carrying them over
	 * points the new network at the old one's servers, which is the same
	 * half-switched state by another route.
	 */
	it('clears every node override back to automatic', () => {
		const s = new Mem();
		s.setItem('vsc-gql-url', 'https://my-mainnet-node.example');
		s.setItem('node-mode-vsc', 'manual');
		s.setItem('magi-indexer-url', 'https://my-indexer.example');
		s.setItem('node-mode-indexer', 'manual');
		s.setItem('hive-api', 'https://api.hive.blog');
		s.setItem('node-mode-hive', 'manual');

		applyNetworkPreset(s, PRESETS['vsc-testnet']);

		for (const key of ['vsc-gql-url', 'magi-indexer-url', 'hive-api']) {
			expect(s.getItem(key)).toBeNull();
		}
		for (const key of ['node-mode-vsc', 'node-mode-indexer', 'node-mode-hive']) {
			expect(s.getItem(key)).toBe('auto');
		}
	});

	it('round-trips between the two networks without residue', () => {
		const s = new Mem();
		applyNetworkPreset(s, PRESETS['vsc-testnet']);
		applyNetworkPreset(s, PRESETS['vsc-mainnet']);
		expect(currentNetworkChoice(readNetworkSettings(s))).toBe('vsc-mainnet');
		// Mainnet's chain ID is dhive's own default, written as empty.
		expect(s.getItem('hive-network-id')).toBe('');
		expect(s.getItem('prefs-tests')).toBe('HIVE');
	});
});

describe('applyCustomNetwork', () => {
	it('writes what it is given and leaves the node choices alone', () => {
		const s = new Mem();
		s.setItem('node-mode-vsc', 'manual');
		s.setItem('vsc-gql-url', 'https://mine.example');
		applyCustomNetwork(s, {
			networkId: 'vsc-devnet',
			hiveChainId: 'abc',
			hiveAsset: 'TESTS',
			hbdAsset: 'TBD'
		});
		expect(s.getItem('vsc-network-id')).toBe('vsc-devnet');
		expect(s.getItem('node-mode-vsc')).toBe('manual');
		expect(s.getItem('vsc-gql-url')).toBe('https://mine.example');
	});

	it('falls back rather than storing an empty network or ticker', () => {
		const s = new Mem();
		applyCustomNetwork(s, { networkId: '  ', hiveChainId: ' ', hiveAsset: '', hbdAsset: '' });
		expect(readNetworkSettings(s)).toEqual({
			networkId: 'vsc-mainnet',
			hiveChainId: '',
			hiveAsset: 'HIVE',
			hbdAsset: 'HBD'
		});
	});
});

describe('matchesPreset', () => {
	it('needs all four values, not just the network ID', () => {
		const base = {
			networkId: 'vsc-testnet',
			hiveChainId: HIVE_TESTNET_CHAIN_ID,
			hiveAsset: 'TESTS',
			hbdAsset: 'TBD'
		};
		expect(matchesPreset(base, PRESETS['vsc-testnet'])).toBe(true);
		expect(matchesPreset({ ...base, hbdAsset: 'HBD' }, PRESETS['vsc-testnet'])).toBe(false);
	});
});

/**
 * Drift guard. The chain ID is declared in three places that must agree, and
 * two of them are not TypeScript: `system-config.go`'s TestnetConfig on the
 * node, and `auth/hive`, which passes it to `aioha.setChainId()` so MetaMask
 * Snap will sign. A mismatch is invisible until a broadcast is rejected.
 */
describe('the testnet chain ID is the one the rest of the app signs with', () => {
	it('matches auth/hive', () => {
		const src = readFileSync(resolve(process.cwd(), 'src/lib/auth/hive/index.ts'), 'utf-8');
		expect(src).toContain(HIVE_TESTNET_CHAIN_ID);
	});

	it('is a 64-character hex string', () => {
		expect(HIVE_TESTNET_CHAIN_ID).toMatch(/^[0-9a-f]{64}$/);
	});
});
