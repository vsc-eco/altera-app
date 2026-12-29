/**
 * Contract state from the listed Magi nodes other than the page's own.
 *
 * The page reads chain state from one node (client.ts, picked by the node
 * probe when the page loads). A swap's price and its router pool come from
 * that node first; when it fails, or has not answered in NODE_READ_TIMEOUT_MS,
 * every other listed node is asked at once and the first usable answer wins,
 * the page node's own late one included. So one node failing no longer stops
 * every swap on the page, and a slow connection (mainnet 25.12: every node
 * took 6 to 15 s during a network stall) still gets its answer, as on main.
 * Read through the proxy as readAgreed reads (it forwards only to allowlisted
 * nodes).
 */
import { TimeoutError, withinMs } from '$lib/withinMs';
import { GQL_PROXY_VSC, currentGqlUrl, gqlUpstreamHeaders } from '../../client';
import { agreementNodes, hiveHeadBlock } from '$lib/nodeSelection/agreedRead';
import { FRESHNESS_TOLERANCE } from '$lib/nodeSelection/probes';

/** How long the page node has before the others are asked too (mainnet
 *  25.12: about 1 s at worst on each node, outside a network stall). */
export const NODE_READ_TIMEOUT_MS = 5_000;
/** How long any of them is waited for in all. It only ends a hang: a slow
 *  connection still gets its answer (main waits as long as the request lives),
 *  a node that never answers no longer holds the quote for minutes. */
export const NODE_READ_CAP_MS = 60_000;

const STATE_QUERY = `query GetStateByKeys($contractId: String!, $keys: [String!]!, $encoding: String) {
	getStateByKeys(contractId: $contractId, keys: $keys, encoding: $encoding)
	localNodeInfo { last_processed_block }
}`;

/** getStateByKeys from one node; throws when it has no state, does not answer
 *  within NODE_READ_CAP_MS, or is behind Hive (a node that catches up answers
 *  with old prices). With no Hive head readable, every answer counts. */
export async function stateFromNode(
	node: string,
	contractId: string,
	keys: string[],
	encoding: string | undefined,
	hiveHead: Promise<number | null>
): Promise<Record<string, unknown>> {
	const res = await fetch(GQL_PROXY_VSC, {
		method: 'POST',
		headers: gqlUpstreamHeaders(node),
		body: JSON.stringify({
			query: STATE_QUERY,
			variables: encoding ? { contractId, keys, encoding } : { contractId, keys }
		}),
		signal: AbortSignal.timeout(NODE_READ_CAP_MS)
	});
	const json = (await res.json()) as {
		data?: {
			getStateByKeys?: Record<string, unknown> | null;
			localNodeInfo?: { last_processed_block?: number } | null;
		};
	};
	const state = json?.data?.getStateByKeys;
	if (!state || typeof state !== 'object') throw new Error(`${node}: no state`);
	const block = Number(json.data?.localNodeInfo?.last_processed_block ?? 0);
	const head = await hiveHead;
	if (head !== null && block < head - FRESHNESS_TOLERANCE.vsc)
		throw new Error(`${node}: at block ${block}, Hive is at ${head}`);
	return state;
}

/** The listed Magi nodes other than the one the page reads from. */
export function otherNodes(): string[] {
	const page = currentGqlUrl.replace(/\/+$/, '');
	return agreementNodes().filter((n) => n !== page);
}

/**
 * The first answer `pick` accepts from the other listed nodes, all asked at
 * once; `pick` throws to pass on a node's state. Rejects when none gives one.
 */
export async function firstFromOtherNodes<T>(
	contractId: string,
	keys: string[],
	encoding: string | undefined,
	pick: (state: Record<string, unknown>) => T
): Promise<T> {
	const nodes = otherNodes();
	if (nodes.length === 0) throw new Error('no other node is listed');
	const head = hiveHeadBlock();
	return Promise.any(
		nodes.map(async (node) => pick(await stateFromNode(node, contractId, keys, encoding, head)))
	);
}

/**
 * The page node's answer when it comes within NODE_READ_TIMEOUT_MS. Otherwise:
 * after a failure the other nodes' first answer, after a slow start the first
 * of the page node and the others, until NODE_READ_CAP_MS. Rejects when none
 * gives one.
 */
export async function pageThenOthers<T>(page: Promise<T>, others: () => Promise<T>): Promise<T> {
	try {
		return await withinMs(page, NODE_READ_TIMEOUT_MS);
	} catch (err) {
		if (!(err instanceof TimeoutError)) return withinMs(others(), NODE_READ_CAP_MS);
	}
	return withinMs(Promise.any([page, others()]), NODE_READ_CAP_MS - NODE_READ_TIMEOUT_MS);
}
