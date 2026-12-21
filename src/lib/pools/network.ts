/**
 * The network a pool's assets live on, named under the pool's pair.
 *
 * ETH and USDC on Magi are mapped by the EVM bridge from Ethereum (Sepolia on
 * testnet) and from nowhere else. An EVM address is the same on every EVM
 * chain, so ETH or USDC sent to the bridge on another one (BSC, Base,
 * Arbitrum...) lands at an address the bridge never reads and can never send
 * back from (it signs only transactions for its own chain id). Naming the
 * network next to the pool says which ETH and USDC these are.
 *
 * BTC and HIVE are named for the plainer reason: on testnet they are not the
 * coins they look like, and a row reading `BTC:HBD` with no network under it
 * was the only thing on the page that did not say so.
 */

/** Pool symbols (upper case, as poolsData builds them) bridged from Ethereum. */
const ETHEREUM_ASSETS: ReadonlySet<string> = new Set(['ETH', 'USDC']);

/** The names Network.ethMainnet.label uses (sendOptions.ts): chain 1 as wallets
 *  name it (MetaMask, chainlist.org). */
const NETWORKS: Readonly<Record<number, string>> = {
	1: 'Ethereum Mainnet',
	11155111: 'Ethereum (Sepolia)'
};

/**
 * The network(s) to show for a pool, or null when it names none.
 *
 * `chainId` is the bridge's chain (constants.ETH_CHAIN_ID) and `testnet` is
 * whether OsaSwap is on the Magi testnet (`isVscTestnet()`) — both passed in
 * rather than read here, so this stays a pure function with a unit test.
 *
 * A pool of two bridged assets names both, in the order the sides are given:
 * one of them would be a half-truth about where to send.
 */
export function poolNetworkLabel(
	symbols: readonly string[],
	chainId: number,
	testnet: boolean
): string | null {
	const names: string[] = [];
	for (const raw of symbols) {
		const symbol = raw.toUpperCase();
		let name: string | undefined;
		if (ETHEREUM_ASSETS.has(symbol)) name = NETWORKS[chainId];
		else if (symbol === 'BTC') name = testnet ? 'Bitcoin Testnet 3' : 'Bitcoin Mainnet';
		// HIVE, not HBD: every pool here is quoted in HBD, so matching it too
		// would label a Magi token's pool (STARPRO:HBD) as Hive — the one chain
		// that token is NOT from.
		else if (symbol === 'HIVE') name = testnet ? 'Hive Testnet' : 'Hive Mainnet';
		if (name && !names.includes(name)) names.push(name);
	}
	return names.length ? names.join(' \u00b7 ') : null;
}
