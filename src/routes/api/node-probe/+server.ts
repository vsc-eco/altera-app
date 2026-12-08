import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { nodesFor, type Category, type Network } from '$lib/nodeSelection/env';
import { probeIndexer, probeVscApi, probeHiveRpc } from '$lib/nodeSelection/probes';
import { DEX_ROUTER_BY_NETWORK } from '$lib/dexRouterIds';

// The root layout sets `prerender = true`; opt out so this dynamic probe runs
// as a serverless function instead of being prerendered.
export const prerender = false;

/**
 * Server-side node health probe.
 *
 * The browser can't probe Hive RPC nodes (and several indexer/VSC nodes)
 * directly: they don't expose CORS headers for our origin, so every
 * client-side probe failed with a CORS error AND polluted the console on
 * every page load. Worse, the Hive auto-selection never actually worked in
 * the browser — it always fell through to the first env node.
 *
 * Running the probes server-to-server (where CORS doesn't apply) fixes both:
 * no console noise, and the freshness ranking is real. The browser just asks
 * "which node is freshest for this category?" and caches the answer.
 *
 *   GET /api/node-probe?category=indexer[&network=vsc-testnet]
 *   → { url: "<fastest current node base URL>" }
 *
 * The candidate node lists come from server-controlled env config
 * (PUBLIC_*_NODES with hardcoded fallbacks), not from the caller, so there's
 * no SSRF surface here — a client can only pick a category and a network,
 * never a target.
 */

const PROBE: Record<string, (n: string[], network: Network) => Promise<string>> = {
	indexer: (n) => probeIndexer(n),
	// The VSC probe also asks whether the node can serve contract state, which
	// needs a contract to ask about: the DEX router for the network being
	// probed. A node that is in sync but cannot answer a state read is demoted,
	// because almost everything the app does with a VSC node is a state read.
	vsc: (n, network) => probeVscApi(n, DEX_ROUTER_BY_NETWORK[network]),
	hive: (n) => probeHiveRpc(n)
};

export const GET: RequestHandler = async ({ url }) => {
	const category = url.searchParams.get('category') ?? '';
	const probe = PROBE[category];
	if (!probe) {
		throw error(400, "category must be 'indexer', 'vsc', or 'hive'");
	}
	// Anything other than an explicit testnet request probes mainnet, so a
	// malformed value can never point the probe at an unintended list.
	const network: Network =
		url.searchParams.get('network') === 'vsc-testnet' ? 'vsc-testnet' : 'vsc-mainnet';
	const nodes = nodesFor(category as Category, network);

	// probe* never rejects (Promise.allSettled inside); it falls back to
	// nodes[0] when nothing responds, so this can't throw under normal use.
	const best = await probe(nodes, network);
	return json({ url: best });
};
