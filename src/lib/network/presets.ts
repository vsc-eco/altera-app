/**
 * Mainnet, Testnet, Custom — the chain-level half of App Preferences.
 *
 * Everything under here was already network-aware: `nodesFor` keeps a node
 * list per network, `select.ts` scopes its probe cache by network, `client.ts`
 * switches the DEX router contract on it, and `auth/hive` picks the Hive RPC
 * and chain ID from it. The one thing missing was a way to SET it: the only
 * route to `vsc-network-id` was a free-text "Magi Custom Network ID" box in
 * Advanced, and typing `vsc-testnet` into it moved the Magi half while leaving
 * the Hive chain ID, the asset names and the Hive RPC on mainnet — which fails
 * as "missing active authority" on the first broadcast, several screens later.
 *
 * A network is therefore applied as a SET, never field by field. `PRESETS`
 * below is that set, and it is also what "Custom" is measured against: the
 * choice is custom exactly when the stored values are not some preset's.
 *
 * Node URLs are deliberately NOT part of a preset. Those come from
 * `nodeSelection/env.ts`, which already lists them per network and ranks them
 * by latency — a preset that pinned one would freeze the choice at whatever
 * was reachable on the day it was written.
 */
import { keyMagiIndexer, keyTbd, keyTests, keyVscGql, keyVscNetworkId } from '../../client';
import { keyHiveApiList, keyHiveNetworkId } from '$lib/magiTransactions/dhive';
import { MODE_KEY, type Category } from '$lib/nodeSelection/select';

export type NetworkId = 'vsc-mainnet' | 'vsc-testnet';
export type NetworkChoice = NetworkId | 'custom';

export type NetworkPreset = {
	id: NetworkId;
	label: string;
	/** One line, for the control itself. */
	blurb: string;
	/** The Hive L1 chain the Magi network anchors to. Empty means dhive's
	 *  built-in default, which is Hive mainnet. */
	hiveChainId: string;
	/** What HIVE and HBD are called on that chain. */
	hiveAsset: string;
	hbdAsset: string;
};

/** The Hive testnet's chain ID, as `system-config.go` declares it for the
 *  Magi testnet and `auth/hive` already passes to `aioha.setChainId()`. */
export const HIVE_TESTNET_CHAIN_ID =
	'18dcf0a285365fc58b71f18b3d3fec954aa0c141c44e4e5cb4cf777b9eab274e';

export const PRESETS: Record<NetworkId, NetworkPreset> = {
	'vsc-mainnet': {
		id: 'vsc-mainnet',
		label: 'Mainnet',
		blurb: 'The real network. Real funds, real HIVE and HBD.',
		// Left empty rather than spelled out: dhive's own default IS Hive
		// mainnet, and an empty box is what every existing install has.
		hiveChainId: '',
		hiveAsset: 'HIVE',
		hbdAsset: 'HBD'
	},
	'vsc-testnet': {
		id: 'vsc-testnet',
		label: 'Testnet',
		blurb: 'The test network, on the Hive testnet. Play money called TESTS and TBD.',
		hiveChainId: HIVE_TESTNET_CHAIN_ID,
		hiveAsset: 'TESTS',
		hbdAsset: 'TBD'
	}
};

export const NETWORK_IDS: NetworkId[] = ['vsc-mainnet', 'vsc-testnet'];

/** The four values a preset owns, as they sit in storage. */
export type NetworkSettings = {
	networkId: string;
	hiveChainId: string;
	hiveAsset: string;
	hbdAsset: string;
};

/** Minimal `localStorage` shape, so this is testable without a DOM. */
export type Store = {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
};

export function readNetworkSettings(store: Store): NetworkSettings {
	return {
		networkId: store.getItem(keyVscNetworkId)?.trim() || 'vsc-mainnet',
		hiveChainId: store.getItem(keyHiveNetworkId)?.trim() || '',
		hiveAsset: store.getItem(keyTests)?.trim() || 'HIVE',
		hbdAsset: store.getItem(keyTbd)?.trim() || 'HBD'
	};
}

/** Does `settings` say exactly what `preset` says? */
export function matchesPreset(settings: NetworkSettings, preset: NetworkPreset): boolean {
	return (
		settings.networkId === preset.id &&
		settings.hiveChainId === preset.hiveChainId &&
		settings.hiveAsset === preset.hiveAsset &&
		settings.hbdAsset === preset.hbdAsset
	);
}

/**
 * Which of the three the control should show.
 *
 * Custom covers both halves of "not a preset": an unknown network ID, and a
 * known one whose chain ID or asset names have been edited by hand. It does
 * NOT consider the node overrides — pointing Magi at your own node while
 * staying on mainnet is still mainnet, and those are shown on their own.
 */
export function currentNetworkChoice(settings: NetworkSettings): NetworkChoice {
	for (const id of NETWORK_IDS) {
		if (matchesPreset(settings, PRESETS[id])) return id;
	}
	return 'custom';
}

const NODE_CATEGORIES: Category[] = ['vsc', 'indexer', 'hive'];
const MANUAL_KEY: Record<Category, string> = {
	vsc: keyVscGql,
	indexer: keyMagiIndexer,
	hive: keyHiveApiList
};

/**
 * Write a whole network at once.
 *
 * The node overrides are cleared back to auto as part of it: they are URLs on
 * the network being left, so carrying them over points the new network at the
 * old one's nodes — the exact half-switched state this function exists to
 * prevent. Auto then resolves against `nodesFor(cat, network)`, which has the
 * right list for whichever network this just became.
 */
export function applyNetworkPreset(store: Store, preset: NetworkPreset) {
	store.setItem(keyVscNetworkId, preset.id);
	store.setItem(keyHiveNetworkId, preset.hiveChainId);
	store.setItem(keyTests, preset.hiveAsset);
	store.setItem(keyTbd, preset.hbdAsset);
	for (const cat of NODE_CATEGORIES) {
		store.removeItem(MANUAL_KEY[cat]);
		store.setItem(MODE_KEY[cat], 'auto');
	}
}

/** Write hand-edited chain settings, leaving the node choices alone. */
export function applyCustomNetwork(store: Store, settings: NetworkSettings) {
	store.setItem(keyVscNetworkId, settings.networkId.trim() || 'vsc-mainnet');
	store.setItem(keyHiveNetworkId, settings.hiveChainId.trim());
	store.setItem(keyTests, settings.hiveAsset.trim() || 'HIVE');
	store.setItem(keyTbd, settings.hbdAsset.trim() || 'HBD');
}
