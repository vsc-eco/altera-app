/**
 * The DEX router contract, per network.
 *
 * Kept apart from `$lib/../client` so the server can read it too: `client.ts`
 * resolves the live id from localStorage and builds a Houdini client at module
 * load, neither of which belongs in a server route. The node probe needs the
 * id to ask a candidate node for real contract state, so the two have to share
 * one definition — a second copy of a contract id is a drift hazard, and this
 * one decides whether a pool looks routable.
 */
export const DEX_ROUTER_BY_NETWORK = {
	'vsc-mainnet': 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45',
	'vsc-testnet': 'vsc1Bens5nrhnbbHEUftCWaLPYegDx9LGLXEUP'
} as const;
