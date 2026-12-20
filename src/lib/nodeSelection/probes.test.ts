import { describe, it, expect, vi, afterEach } from 'vitest';
import { probeIndexer, probeVscApi, probeHiveRpc, pickBest } from './probes';

afterEach(() => vi.unstubAllGlobals());

/** Mainnet's DEX router — the contract the VSC probe reads state from. */
const ROUTER = 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45';

function mockFetch(handler: (url: string, init?: RequestInit) => unknown) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			const body = handler(url, init);
			if (body instanceof Error) throw body;
			return { ok: true, status: 200, json: async () => body } as Response;
		})
	);
}

describe('probeIndexer', () => {
	it('picks the node with the most recent contract_logs.ts', async () => {
		mockFetch((url) => {
			if (url.startsWith('https://old'))
				return { data: { contract_logs: [{ ts: '2026-05-01T00:00:00Z' }] } };
			return { data: { contract_logs: [{ ts: '2026-05-19T00:00:00Z' }] } };
		});
		const pick = await probeIndexer(['https://old.example', 'https://new.example']);
		expect(pick).toBe('https://new.example');
	});
	it('falls back to first node when all fail', async () => {
		mockFetch(() => new Error('down'));
		const pick = await probeIndexer(['https://a', 'https://b']);
		expect(pick).toBe('https://a');
	});
});

describe('probeVscApi', () => {
	it('picks the node with the highest last_processed_block', async () => {
		mockFetch((url) => {
			if (url.startsWith('https://lo'))
				return { data: { localNodeInfo: { last_processed_block: 100 } } };
			return { data: { localNodeInfo: { last_processed_block: 999 } } };
		});
		const pick = await probeVscApi(['https://lo.example', 'https://hi.example']);
		expect(pick).toBe('https://hi.example');
	});

	// Being in sync is not the same as being able to serve state. A node that
	// reports a current block and then fails every `getStateByKeys` used to win
	// auto-selection outright, after which the pools page could only report
	// that nothing was registered on the DEX.
	it('demotes a node that cannot serve contract state', async () => {
		// The bad node is given every other advantage — listed first AND much
		// faster — so only the state check can move the pick off it. Without
		// that check this test picks `nostate` on latency alone.
		mockFetchWithLatency(
			(url, init) => {
				if (!String(init?.body ?? '').includes('getStateByKeys'))
					return { data: { localNodeInfo: { last_processed_block: 500 } } };
				return url.startsWith('https://nostate')
					? { data: null, errors: [{ message: 'invalid cid: cid too short' }] }
					: { data: { getStateByKeys: { 'asset-hbd': '{"chain":"HIVE"}' } } };
			},
			(url) => (url.startsWith('https://nostate') ? 5 : 60)
		);
		const pick = await probeVscApi(['https://nostate.example', 'https://good.example'], ROUTER);
		expect(pick).toBe('https://good.example');
	});

	// `null` for the key is a real answer: the node served the query, the
	// router simply holds nothing under it. Rejecting that would disqualify
	// every healthy node on a chain whose router is empty.
	it('accepts a node that answers with a null for the key', async () => {
		// `nulls` answers the query and reports no value; `broken` cannot answer
		// at all and is the faster of the two. Treating a null as "cannot serve
		// state" would make both unhealthy, the tie-break would fall away, and
		// the pick would go to `broken` on latency.
		mockFetchWithLatency(
			(url, init) => {
				if (!String(init?.body ?? '').includes('getStateByKeys'))
					return { data: { localNodeInfo: { last_processed_block: 500 } } };
				return url.startsWith('https://nulls')
					? { data: { getStateByKeys: { 'asset-hbd': null } } }
					: new Error('down');
			},
			(url) => (url.startsWith('https://nulls') ? 60 : 5)
		);
		const pick = await probeVscApi(['https://broken.example', 'https://nulls.example'], ROUTER);
		expect(pick).toBe('https://nulls.example');
	});

	// Demote, never disqualify: if nothing can serve state we still have to
	// hand back a node, and the freshest/fastest one is the best guess left.
	it('still picks a node when none of them can serve state', async () => {
		// Both nodes are equally current and neither can serve state, so the
		// pick falls through to latency. Give `a` the round trip to win on, or
		// the assertion rides on which of two sub-millisecond probes happens to
		// cross a `Date.now()` boundary first — a coin flip on a loaded runner.
		// That ties keep list order is pinned on `pickBest` directly below.
		mockFetchWithLatency(
			(_url, init) =>
				String(init?.body ?? '').includes('getStateByKeys')
					? new Error('down')
					: { data: { localNodeInfo: { last_processed_block: 500 } } },
			(url) => (url.startsWith('https://a') ? 5 : 60)
		);
		const pick = await probeVscApi(['https://a.example', 'https://b.example'], ROUTER);
		expect(pick).toBe('https://a.example');
	});

	// The state check is a tie-breaker, applied after the freshness gate — it
	// must never rescue a node that is genuinely behind the chain.
	it('does not let a working state read rescue a stale node', async () => {
		mockFetch((url, init) => {
			const body = String(init?.body ?? '');
			if (body.includes('getStateByKeys')) {
				return url.startsWith('https://stale')
					? { data: { getStateByKeys: { 'asset-hbd': '{}' } } }
					: { data: null, errors: [{ message: 'no state' }] };
			}
			return {
				data: {
					localNodeInfo: { last_processed_block: url.startsWith('https://stale') ? 100 : 500 }
				}
			};
		});
		const pick = await probeVscApi(['https://stale.example', 'https://current.example'], ROUTER);
		expect(pick).toBe('https://current.example');
	});

	it('asks nothing extra when no router is given', async () => {
		const seen: string[] = [];
		mockFetch((_url, init) => {
			seen.push(String(init?.body ?? ''));
			return { data: { localNodeInfo: { last_processed_block: 500 } } };
		});
		await probeVscApi(['https://a.example'], undefined);
		expect(seen).toHaveLength(1);
		expect(seen[0]).not.toContain('getStateByKeys');
	});
});

// Ties are decided with a strict `<`, so the first node in the list keeps the
// pick. Asserted on `pickBest` with hand-built measurements: through a probe
// this property is only reachable by two real round trips landing in the same
// millisecond, which is not a thing a test can ask for.
describe('pickBest tie-breaking', () => {
	const measured = (url: string, latencyMs: number, healthy?: boolean) =>
		({ status: 'fulfilled', value: { url, freshness: 500, latencyMs, healthy } }) as const;

	it('keeps list order when latency ties', () => {
		const nodes = ['https://a.example', 'https://b.example'];
		const pick = pickBest(nodes, [measured(nodes[0], 7), measured(nodes[1], 7)], 20);
		expect(pick).toBe('https://a.example');
	});

	it('keeps list order when every node is equally unhealthy', () => {
		const nodes = ['https://a.example', 'https://b.example'];
		const pick = pickBest(nodes, [measured(nodes[0], 7, false), measured(nodes[1], 7, false)], 20);
		expect(pick).toBe('https://a.example');
	});
});

describe('probeHiveRpc', () => {
	it('ranks by head_block_number, /health only as tie-breaker', async () => {
		mockFetch((url, init) => {
			const isRpc = init?.method === 'POST';
			if (url.startsWith('https://lo')) {
				if (!isRpc) return {}; // /health 200 but lower block
				return { result: { head_block_number: 1000 } };
			}
			if (!isRpc) return new Error('no /health'); // hi: no health endpoint
			return { result: { head_block_number: 9999 } };
		});
		const pick = await probeHiveRpc(['https://lo.example', 'https://hi.example']);
		expect(pick).toBe('https://hi.example'); // higher head wins despite no /health
	});
	it('falls back to first node when all fail', async () => {
		mockFetch(() => new Error('down'));
		const pick = await probeHiveRpc(['https://h1', 'https://h2']);
		expect(pick).toBe('https://h1');
	});
});

/** Mock fetch where each host can be given its own artificial round trip. */
function mockFetchWithLatency(
	handler: (url: string, init?: RequestInit) => unknown,
	delayFor: (url: string) => number
) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			await new Promise((r) => setTimeout(r, delayFor(url)));
			const body = handler(url, init);
			if (body instanceof Error) throw body;
			return { ok: true, status: 200, json: async () => body } as Response;
		})
	);
}

describe('latency ranking', () => {
	it('prefers the faster node when both are equally current', async () => {
		mockFetchWithLatency(
			() => ({ data: { localNodeInfo: { last_processed_block: 500 } } }),
			(url) => (url.startsWith('https://slow') ? 60 : 5)
		);
		const pick = await probeVscApi(['https://slow.example', 'https://fast.example']);
		expect(pick).toBe('https://fast.example');
	});

	it('does not trade real latency for a one-block lead', async () => {
		// The regression this guards: ranking purely by freshness handed the
		// pick to a node 10x slower because it happened to be 1 block ahead.
		mockFetchWithLatency(
			(url) => ({
				data: {
					localNodeInfo: {
						last_processed_block: url.startsWith('https://slow') ? 501 : 500
					}
				}
			}),
			(url) => (url.startsWith('https://slow') ? 60 : 5)
		);
		const pick = await probeVscApi(['https://slow.example', 'https://fast.example']);
		expect(pick).toBe('https://fast.example');
	});

	it('still rejects a fast node that is genuinely behind', async () => {
		// Outside FRESHNESS_TOLERANCE.vsc (20 blocks) speed must not rescue it.
		mockFetchWithLatency(
			(url) => ({
				data: {
					localNodeInfo: {
						last_processed_block: url.startsWith('https://fast') ? 100 : 500
					}
				}
			}),
			(url) => (url.startsWith('https://fast') ? 5 : 60)
		);
		const pick = await probeVscApi(['https://fast.example', 'https://current.example']);
		expect(pick).toBe('https://current.example');
	});

	it('ranks the indexer by latency within the freshness tolerance', async () => {
		const now = Date.now();
		mockFetchWithLatency(
			(url) => ({
				data: {
					contract_logs: [
						{
							// 5s apart: well inside the 60s indexer tolerance.
							ts: new Date(url.startsWith('https://slow') ? now : now - 5_000).toISOString()
						}
					]
				}
			}),
			(url) => (url.startsWith('https://slow') ? 60 : 5)
		);
		const pick = await probeIndexer(['https://slow.example', 'https://fast.example']);
		expect(pick).toBe('https://fast.example');
	});
});
