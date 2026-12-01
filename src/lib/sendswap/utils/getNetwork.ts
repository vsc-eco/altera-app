import { type CoinOnNetwork, type IntermediaryNetwork, Network } from './sendOptions';

export function getIntermediaryNetwork(
	from: CoinOnNetwork,
	to: CoinOnNetwork
): IntermediaryNetwork {
	if (throughLightning(from, to)) {
		return Network.lightning;
	}
	if (throughHive(from, to)) {
		return Network.hiveMainnet;
	}
	if (throughMagi(from, to)) {
		return Network.magi;
	}
	return Network.unknown;
}

function throughLightning(from: CoinOnNetwork, to: CoinOnNetwork) {
	return (
		from.network.value == Network.lightning.value || to.network.value == Network.lightning.value
	);
}

// A plain Hive transfer: the same coin from one Hive account to another. HIVE
// to HBD on Hive is a swap: it goes through Magi (deposit, then the router pays
// out on Hive). On this rail send() signs a Hive transfer of the OUTPUT coin, so
// a swap here paid the receiver from the wallet's own HBD and swapped nothing.
function throughHive(from: CoinOnNetwork, to: CoinOnNetwork) {
	return (
		from.network.value == Network.hiveMainnet.value &&
		to.network.value == Network.hiveMainnet.value &&
		from.coin.value == to.coin.value
	);
}

function throughMagi(from: CoinOnNetwork, to: CoinOnNetwork) {
	if (throughHive(from, to)) {
		return false;
	}
	// Ethereum like BTC mainnet: a withdrawal to it is a Magi call (the EVM
	// bridge's unmapETH / unmapERC20). Without it the rail was unknown and the
	// withdrawal failed "Unsupported transaction" before anything was signed.
	const magiSupportedNetworks: string[] = [
		Network.magi.value,
		Network.hiveMainnet.value,
		Network.btcMainnet.value,
		Network.ethMainnet.value
	];
	return (
		magiSupportedNetworks.includes(from.network.value) &&
		magiSupportedNetworks.includes(to.network.value)
	);
}

/**
 * Human-readable ETA for a TX that touches the given networks. Picks the
 * slowest network's `settlementSeconds` and formats it. `undefined` entries
 * (e.g. an unset `rail`) are skipped. Returns the empty string when no network
 * is provided.
 */
export function settlementLabel(networks: (Network | undefined)[]): string {
	const seconds = networks.reduce(
		(max, n) => (n ? Math.max(max, n.settlementSeconds) : max),
		-1
	);
	if (seconds < 0) return '';
	if (seconds <= 5) return 'Instant';
	if (seconds < 300) return 'About a minute';
	return `About ${Math.round(seconds / 60)} minutes`;
}
