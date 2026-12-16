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
	const seconds = networks.reduce((max, n) => (n ? Math.max(max, n.settlementSeconds) : max), -1);
	if (seconds < 0) return '';
	if (seconds <= 5) return 'Instant';
	if (seconds < 300) return 'About a minute';
	return `About ${Math.round(seconds / 60)} minutes`;
}

/**
 * How long a Bitcoin deposit takes to be credited on Magi mainnet. The oracle
 * relays a block once 2 more are on top of it (go-vsc-node
 * modules/oracle/chain/bitcoin.go, validityThreshold 2) and the BTC mapping
 * contract credits it 4 deep under its own tip (utxo-mapping
 * constants.MinConfirmationDepth, mainnet 4): about 6 Bitcoin blocks. Measured
 * 11-19 over 342 mainnet headers: about an hour at the median, up to two when
 * blocks are slow. "1 confirmation, about 10 minutes" told users a normal
 * deposit was lost.
 */
export const BTC_DEPOSIT_BLOCKS = 6;
export const BTC_DEPOSIT_TIME_LABEL = 'About an hour';
export const BTC_DEPOSIT_TIME_SENTENCE =
	'Deposits are credited after about 6 Bitcoin blocks: about an hour, up to two when blocks are slow.';

/**
 * How long an Ethereum deposit takes to be credited: Ethereum finality, then
 * the bridge proves the block. The deposit page's own figure
 * (EthereumDeposit.svelte), so the two screens say the same.
 */
export const EVM_DEPOSIT_TIME_LABEL = 'About 30 minutes';

/**
 * A swap's settlement time: the slowest network involved, except that a swap
 * PAID from Bitcoin or Ethereum waits for its deposit to be credited first:
 * the hour above rather than one block, and the half hour above rather than
 * "about a minute" (FX-11).
 */
export function swapSettlementLabel(args: {
	rail?: Network;
	from?: Network;
	to?: Network;
	btcInvolved?: boolean;
}): string {
	if (args.from?.value === Network.btcMainnet.value) return BTC_DEPOSIT_TIME_LABEL;
	if (args.from?.value === Network.ethMainnet.value) return EVM_DEPOSIT_TIME_LABEL;
	return settlementLabel([
		args.rail,
		args.btcInvolved ? Network.btcMainnet : undefined,
		args.to?.value === Network.ethMainnet.value ? Network.ethMainnet : undefined
	]);
}
