/**
 * Mainnet flakiness: a swap's reserves and its router pool come from the page's
 * node first; when it fails or is slow, every other listed node is asked too
 * and the first answer wins, the page node's late one included. One node
 * failing or hanging used to stop every swap on the page (the indexer stood in
 * before, and its reserves were 0.2% to 2.6% off the chain on mainnet 25.12),
 * and a slow connection must still get its quote, as on main. Never the
 * indexer for a swap's price.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ROUTER = 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45';
const POOL = 'vsc1BVb95YKRHAEy24XgRSaW4L6d9vB88AdwjM';
const FAKE_POOL = 'vsc1BfakePoolListedFirstForThePair00000';
const OKI = 'https://api.okinoko.io';
const TCX = 'https://vsc.techcoderx.com';
const MILO = 'https://magi.milohpr.com';

const R0 = 2349826;
const R1 = 1513412;
const hex = (n: number) => n.toString(16);
/** Slower than any cut-off but the cap (mainnet stall plus 20 s: 35 s). */
const SLOW_MS = 40_000;

type Mode = 'ok' | 'fail' | 'slow' | 'hang' | 'empty';
/** The page node (Houdini): 'fail' throws at once, 'slow' answers after 40 s,
 *  'hang' never answers. */
let page: Mode = 'ok';
let routerOnPage: Mode = 'ok';
/** The other nodes (fetch through the proxy); unset = 'fail'. */
const others = new Map<string, Mode>();
const asked: string[] = [];
/** The Hive head, and how far each node is behind it. */
let hiveHead: number | null = 1000;
const behind = new Map<string, number>();

const stateFor = (contractId: string, keys: string[], mode: Mode) =>
	mode === 'empty'
		? { r0: null, r1: null }
		: contractId === ROUTER
			? Object.fromEntries(keys.map((k) => [k, k === 'pool-btc-hbd' ? POOL : null]))
			: { r0: hex(R0), r1: hex(R1) };

const queryOnceMock = vi.fn(
	async (_store: unknown, opts: { variables: { contractId: string; keys: string[] } }) => {
		const { contractId, keys } = opts.variables;
		const mode = contractId === ROUTER ? routerOnPage : page;
		if (mode === 'hang') return new Promise(() => {});
		if (mode === 'fail') throw new Error('state read failed');
		if (mode === 'slow') await new Promise((r) => setTimeout(r, SLOW_MS));
		return { data: { getStateByKeys: stateFor(contractId, keys, mode) } };
	}
);
const snapshotMock = vi.fn(async () => ({ reserve0: R0, reserve1: 1 }));
const registryOpts: { has?: (rows: { contractId: string; symbols: string[] }[]) => boolean }[] = [];

vi.mock('$lib/queryOnce', () => ({
	queryOnce: (...a: unknown[]) => queryOnceMock(...(a as [unknown, never]))
}));
vi.mock('$houdini', () => ({ GetStateByKeysStore: class {} }));
vi.mock('../../client', () => ({
	DEX_ROUTER_CONTRACT_ID: ROUTER,
	isVscTestnet: () => false,
	GQL_PROXY_VSC: '/api/gql?service=vsc',
	gqlUpstreamHeaders: (base: string) => ({
		'content-type': 'application/json',
		'x-gql-upstream': base
	}),
	currentGqlUrl: OKI
}));
vi.mock('$lib/nodeSelection/agreedRead', () => ({
	agreementNodes: () => [OKI, TCX, MILO],
	hiveHeadBlock: async () => hiveHead
}));
vi.mock('./poolsData', () => ({
	// A pool_init row for the pair listed before the routed one
	// (INDEXER-REGISTRY-FIRSTMATCH-1).
	fetchPoolRegistry: async (opts: (typeof registryOpts)[number] = {}) => (
		registryOpts.push(opts),
		[
			{ contractId: FAKE_POOL, symbols: ['btc', 'hbd'], feeBps: 8 },
			{ contractId: POOL, symbols: ['btc', 'hbd'], feeBps: 8 }
		]
	),
	fetchPoolLiquiditySnapshot: () => snapshotMock()
}));

function otherNode(
	url: string,
	init: { headers: Record<string, string>; body: string; signal: AbortSignal }
) {
	expect(url).toBe('/api/gql?service=vsc');
	const node = init.headers['x-gql-upstream'];
	asked.push(node);
	const { variables } = JSON.parse(init.body);
	const mode = others.get(node) ?? 'fail';
	if (mode === 'fail') return Promise.reject(new TypeError('fetch failed'));
	const reply = () =>
		new Response(
			JSON.stringify({
				data: {
					getStateByKeys: stateFor(variables.contractId, variables.keys, mode),
					localNodeInfo: { last_processed_block: 1000 - (behind.get(node) ?? 0) }
				}
			})
		);
	if (mode === 'ok' || mode === 'empty') return Promise.resolve(reply());
	return new Promise((resolve, reject) => {
		init.signal.addEventListener('abort', () => reject(init.signal.reason));
		if (mode === 'slow') setTimeout(() => resolve(reply()), SLOW_MS);
	});
}

beforeEach(() => {
	page = 'ok';
	routerOnPage = 'ok';
	others.clear();
	behind.clear();
	hiveHead = 1000;
	asked.length = 0;
	registryOpts.length = 0;
	vi.stubGlobal('fetch', vi.fn(otherNode));
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	queryOnceMock.mockClear();
	snapshotMock.mockClear();
});

const { fetchTypedPoolDepths } = await import('./swapCalc');
const { NODE_READ_TIMEOUT_MS, NODE_READ_CAP_MS } = await import('./stateFromNodes');

/** AbortSignal.timeout runs on a real timer; drive it from the fake clock. */
function fakeClock() {
	vi.useFakeTimers();
	vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
		const c = new AbortController();
		setTimeout(() => c.abort(new DOMException('timed out', 'TimeoutError')), ms);
		return c.signal;
	});
}

const pageReads = () =>
	queryOnceMock.mock.calls.filter((c) => c[1].variables.contractId === POOL).length;

describe('a swap is priced on chain reserves from any listed node', () => {
	it('the page node answers: its reserves, no other node asked', async () => {
		const d = await fetchTypedPoolDepths('BTC', 'HBD');
		expect(d).toMatchObject({ contractId: POOL, reserve0: BigInt(R0), reserve1: BigInt(R1) });
		expect(asked).toEqual([]);
	});

	it('the page node failing: the reserves of another listed node, never the indexer', async () => {
		page = 'fail';
		others.set(TCX, 'fail');
		others.set(MILO, 'ok');
		const d = await fetchTypedPoolDepths('BTC', 'HBD');
		expect(d).toMatchObject({ contractId: POOL, reserve0: BigInt(R0), reserve1: BigInt(R1) });
		expect(asked.sort()).toEqual([MILO, TCX]);
		expect(snapshotMock).not.toHaveBeenCalled();
		// One retry of the page node after its quick failure.
		expect(pageReads()).toBe(2);
	});

	it('the page node never answering: the others are asked once its wait runs out', async () => {
		fakeClock();
		page = 'hang';
		others.set(TCX, 'ok');
		others.set(MILO, 'hang');
		const p = fetchTypedPoolDepths('BTC', 'HBD');
		await vi.advanceTimersByTimeAsync(NODE_READ_TIMEOUT_MS - 1);
		expect(asked).toEqual([]);
		await vi.advanceTimersByTimeAsync(2);
		expect(await p).toMatchObject({ contractId: POOL, reserve1: BigInt(R1) });
		expect(pageReads()).toBe(1);
	});

	it('the page node slow (40 s), the others failing: its late answer, as on main', async () => {
		fakeClock();
		page = 'slow';
		const p = fetchTypedPoolDepths('BTC', 'HBD');
		await vi.advanceTimersByTimeAsync(SLOW_MS + 10);
		expect(await p).toMatchObject({ contractId: POOL, reserve0: BigInt(R0) });
		expect(asked.sort()).toEqual([MILO, TCX]);
	});

	it('a slow connection, every node taking 40 s: the quote, as on main', async () => {
		fakeClock();
		page = 'slow';
		others.set(TCX, 'slow');
		others.set(MILO, 'slow');
		const p = fetchTypedPoolDepths('BTC', 'HBD');
		await vi.advanceTimersByTimeAsync(SLOW_MS + 10);
		expect(await p).toMatchObject({ contractId: POOL, reserve1: BigInt(R1) });
	});

	it('the page node failing, the others slow (40 s): their answer, not a refusal', async () => {
		fakeClock();
		page = 'fail';
		others.set(TCX, 'slow');
		others.set(MILO, 'slow');
		const p = fetchTypedPoolDepths('BTC', 'HBD');
		await vi.advanceTimersByTimeAsync(SLOW_MS + 600);
		expect(await p).toMatchObject({ contractId: POOL, reserve0: BigInt(R0) });
	});

	it('a node with no reserves is passed over for one that has them', async () => {
		page = 'fail';
		others.set(TCX, 'empty');
		others.set(MILO, 'ok');
		expect(await fetchTypedPoolDepths('BTC', 'HBD')).toMatchObject({ reserve0: BigInt(R0) });
	});

	it('the page node with no reserves for the pool: the others asked at once, no retry', async () => {
		page = 'empty';
		others.set(TCX, 'ok');
		expect(await fetchTypedPoolDepths('BTC', 'HBD')).toMatchObject({ reserve0: BigInt(R0) });
		expect(pageReads()).toBe(1);
	});

	it('every node failing: no reserves (the swap is refused), the indexer never asked', async () => {
		page = 'fail';
		expect(await fetchTypedPoolDepths('BTC', 'HBD')).toBeNull();
		expect(snapshotMock).not.toHaveBeenCalled();
	});

	it('every node hanging: no reserves once the cap runs out, not an endless quote', async () => {
		fakeClock();
		page = 'hang';
		others.set(TCX, 'hang');
		others.set(MILO, 'hang');
		let done = false;
		const p = fetchTypedPoolDepths('BTC', 'HBD').finally(() => (done = true));
		await vi.advanceTimersByTimeAsync(NODE_READ_CAP_MS - 100);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(200);
		expect(await p).toBeNull();
	});

	it('the router read hanging on the page node: the routed pool from another node, never the first registry row', async () => {
		fakeClock();
		routerOnPage = 'hang';
		others.set(TCX, 'ok');
		others.set(MILO, 'ok');
		const p = fetchTypedPoolDepths('BTC', 'HBD');
		await vi.advanceTimersByTimeAsync(NODE_READ_TIMEOUT_MS + 10);
		expect((await p)?.contractId).toBe(POOL);
	});

	it('two pairs asked for at once, the router read failing on the page node: one read per other node answers both', async () => {
		routerOnPage = 'fail';
		others.set(TCX, 'ok').set(MILO, 'ok');
		const { routerPoolFor } = await import('./routerRegistry');
		const both = Promise.all([routerPoolFor('hbd', 'btc'), routerPoolFor('hbd', '3sp')]);
		expect(await both).toEqual([POOL, null]);
		expect(asked.sort()).toEqual([MILO, TCX]);
	});

	it('a saved pool list without the routed pool does not stand in: the indexer is waited for', async () => {
		await fetchTypedPoolDepths('BTC', 'HBD');
		const { has } = registryOpts[0];
		expect(has?.([{ contractId: FAKE_POOL, symbols: ['btc', 'hbd'] }])).toBe(false);
		expect(has?.([{ contractId: POOL, symbols: ['hbd', 'btc'] }])).toBe(true);
	});

	it('display callers that ask for it still get the snapshot when no node has the reserves', async () => {
		page = 'fail';
		const d = await fetchTypedPoolDepths('BTC', 'HBD', { indexerFallback: true });
		expect(d?.reserve1).toBe(1n);
	});

	it('a node far behind Hive gives no price; a few blocks behind is current', async () => {
		page = 'fail';
		others.set(TCX, 'ok');
		others.set(MILO, 'ok');
		behind.set(TCX, 21);
		behind.set(MILO, 21);
		expect(await fetchTypedPoolDepths('BTC', 'HBD')).toBeNull();
		behind.set(MILO, 20);
		expect((await fetchTypedPoolDepths('BTC', 'HBD'))?.reserve0).toBe(BigInt(R0));
	});

	it('without a Hive head every node counts, as before', async () => {
		page = 'fail';
		others.set(TCX, 'ok');
		behind.set(TCX, 500);
		hiveHead = null;
		expect((await fetchTypedPoolDepths('BTC', 'HBD'))?.reserve0).toBe(BigInt(R0));
	});
});
