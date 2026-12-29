const PROBE_TIMEOUT_MS = 3000;

/**
 * How far behind the freshest responder a node may fall and still count as
 * "current", in each category's own freshness units.
 *
 * Freshness is a *correctness gate*, not the ranking key: a node that is a
 * block or two behind is serving the same data a user would see a moment
 * later, so letting that decide the pick traded real latency for an
 * invisible lead. Anything outside the tolerance is genuinely lagging and is
 * dropped regardless of how fast it answers.
 */
export const FRESHNESS_TOLERANCE = {
	indexer: 60_000, // ms of wall clock on contract_logs.ts
	vsc: 20, // blocks (~30s of chain)
	hive: 20 // blocks (~60s of chain)
} as const;

export interface ProbeResult {
	url: string;
	/** Category-specific recency: block height, or a timestamp in ms. */
	freshness: number;
	/** Round-trip time of the probe request, the ranking key. */
	latencyMs: number;
	/**
	 * A second, advisory check on the same node: Hive's `/health`, and for VSC
	 * whether the node can actually serve contract state. Never a reason to
	 * accept a stale node, and never fatal — `pickBest` ignores it when no
	 * candidate passes, so a transient failure can't leave us with no node.
	 */
	healthy?: boolean;
}

type Measurement = Omit<ProbeResult, 'url' | 'latencyMs'>;

/** Run one node's probe under the shared timeout, recording its round trip. */
function probeNode(
	url: string,
	measure: (signal: AbortSignal) => Promise<Measurement>
): Promise<ProbeResult> {
	const ctrl = new AbortController();
	const t = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
	const started = Date.now();
	return measure(ctrl.signal)
		.then((m) => ({ ...m, url, latencyMs: Date.now() - started }))
		.finally(() => clearTimeout(t));
}

async function postJson(
	url: string,
	body: unknown,
	signal: AbortSignal
): Promise<Record<string, unknown>> {
	const res = await fetch(url, {
		method: 'POST',
		// These probes run on OsaSwap's server (api/node-probe): a redirect would
		// send it to a host that is not on the list, so it counts as a failure.
		redirect: 'error',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
		signal
	});
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	return (await res.json()) as Record<string, unknown>;
}

/**
 * Fastest node among those that are current, or `nodes[0]` if none answered.
 *
 * Order of precedence: drop stale nodes, then (Hive) prefer nodes that serve
 * /health, then take the lowest latency. Ties keep list order.
 */
export function pickBest(
	nodes: string[],
	results: PromiseSettledResult<ProbeResult>[],
	tolerance: number
): string {
	const answered = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
	if (answered.length === 0) return nodes[0];

	const freshest = Math.max(...answered.map((r) => r.freshness));
	let candidates = answered.filter((r) => r.freshness >= freshest - tolerance);

	// /health is a tie-breaker among equally current nodes, never a reason to
	// accept a stale one — so it is applied after the freshness gate.
	const healthy = candidates.filter((r) => r.healthy !== false);
	if (healthy.length > 0) candidates = healthy;

	return candidates.reduce((a, b) => (b.latencyMs < a.latencyMs ? b : a)).url;
}

export async function probeIndexer(nodes: string[]): Promise<string> {
	const query = 'query{contract_logs(order_by:{ts:desc},limit:1){id log ts}}';
	const results = await Promise.allSettled(
		nodes.map((base) =>
			probeNode(base, async (signal): Promise<Measurement> => {
				const json = (await postJson(
					base.replace(/\/+$/, '') + '/v1/graphql',
					{ query },
					signal
				)) as { data?: { contract_logs?: Array<{ ts?: string }> } };
				const ts = json?.data?.contract_logs?.[0]?.ts;
				if (ts == null) throw new Error('no contract_logs');
				return { freshness: new Date(ts).getTime() };
			})
		)
	);
	return pickBest(nodes, results, FRESHNESS_TOLERANCE.indexer);
}

/**
 * Can this node answer a contract-state read at all?
 *
 * Being in sync is not the same as being able to serve state. A node can
 * report a current `last_processed_block` and still fail every
 * `getStateByKeys` — and the app reads contract state for the things that
 * matter most: DEX router registration, pool reserves, swap quotes. Ranking on
 * block height alone let such a node win auto-selection, after which the pools
 * page could only report that nothing was registered.
 *
 * Advisory, exactly like Hive's `/health`: it demotes, never disqualifies.
 * A `null` for the key is a fine answer — the question is whether the node
 * answers the SHAPE of the query, not what the router happens to hold.
 */
async function servesContractState(
	base: string,
	routerId: string,
	signal: AbortSignal
): Promise<boolean> {
	try {
		const json = (await postJson(
			base,
			{
				query: 'query($c:String!,$k:[String!]!){getStateByKeys(contractId:$c,keys:$k)}',
				variables: { c: routerId, k: ['asset-hbd'] }
			},
			signal
		)) as { data?: { getStateByKeys?: unknown } | null; errors?: unknown[] | null };
		if (json?.errors?.length) return false;
		const state = json?.data?.getStateByKeys;
		return state != null && typeof state === 'object';
	} catch {
		return false;
	}
}

export async function probeVscApi(nodes: string[], routerId?: string): Promise<string> {
	const query = 'query{localNodeInfo{last_processed_block}}';
	const results = await Promise.allSettled(
		nodes.map((origin) =>
			probeNode(origin, async (signal): Promise<Measurement> => {
				const base = origin.replace(/\/+$/, '') + '/api/v1/graphql';
				// Concurrent, not sequential: `probeNode` times the whole callback,
				// so running them in series would double every node's measured
				// latency and halve the budget before the shared 3s abort fires.
				// Side by side, the measurement stays one round trip wide and both
				// requests are ones the app really makes.
				const [json, healthy] = await Promise.all([
					postJson(base, { query }, signal) as Promise<{
						data?: { localNodeInfo?: { last_processed_block?: number } };
					}>,
					routerId ? servesContractState(base, routerId, signal) : Promise.resolve(undefined)
				]);
				const blk = json?.data?.localNodeInfo?.last_processed_block;
				if (blk == null) throw new Error('no localNodeInfo');
				return { freshness: Number(blk), healthy };
			})
		)
	);
	return pickBest(nodes, results, FRESHNESS_TOLERANCE.vsc);
}

export async function probeHiveRpc(nodes: string[]): Promise<string> {
	const results = await Promise.allSettled(
		nodes.map((origin) =>
			probeNode(origin, async (signal): Promise<Measurement> => {
				const base = origin.replace(/\/+$/, '');
				let healthy = false;
				try {
					const h = await fetch(base + '/health', { signal, redirect: 'error' });
					healthy = h.ok;
				} catch {
					healthy = false;
				}
				const json = (await postJson(
					base,
					{
						jsonrpc: '2.0',
						method: 'database_api.get_dynamic_global_properties',
						params: {},
						id: 1
					},
					signal
				)) as { result?: { head_block_number?: number } };
				const head = json?.result?.head_block_number;
				if (head == null) throw new Error('no head_block_number');
				return { freshness: Number(head), healthy };
			})
		)
	);
	return pickBest(nodes, results, FRESHNESS_TOLERANCE.hive);
}
