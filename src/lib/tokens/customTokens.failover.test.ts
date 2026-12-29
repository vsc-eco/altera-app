/**
 * Mainnet flakiness: the custom token list reads each pool's token binding and
 * the router's registrations from the page's node, then from every other
 * listed node when it fails or is slow. On the page node alone, one node
 * failing withheld every custom token, and at Swap (send() reads the list
 * again) that refused every swap into or out of one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ROUTER = 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45';
const POOL = 'vsc1BirUSGK2jm1zDQgVmuUysJ8UFKnTrnGXQf';
const TOKEN = 'vsc1TokenContract3sp000000000000000000';
const OKI = 'https://api.okinoko.io';
const TCX = 'https://vsc.techcoderx.com';
const MILO = 'https://magi.milohpr.com';

type Mode = 'ok' | 'fail' | 'errors' | 'hang';
let page: { binding: Mode; router: Mode } = { binding: 'ok', router: 'ok' };
const others = new Map<string, Mode>();

const stateFor = (contractId: string) =>
	contractId === ROUTER
		? { 'asset-3sp': 'x', 'asset-hbd': 'y', 'pool-3sp-hbd': POOL }
		: { a0n: '3sp', a1n: 'hbd', a0m: TOKEN, a1m: '', rtr: ROUTER };

const queryOnceMock = vi.fn(
	async (_store: unknown, opts: { variables: { contractId: string } }) => {
		const { contractId } = opts.variables;
		const mode = contractId === ROUTER ? page.router : page.binding;
		if (mode === 'hang') return new Promise(() => {});
		if (mode === 'fail') throw new Error('state read failed');
		if (mode === 'errors')
			return { data: { getStateByKeys: null }, errors: [{ message: 'cid too short' }] };
		return { data: { getStateByKeys: stateFor(contractId) } };
	}
);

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
	hiveHeadBlock: async () => null
}));
vi.mock('$lib/indexer/poolQueries', () => ({
	fetchPoolRegistry: async () => [{ contractId: POOL, symbols: ['3sp', 'hbd'], feeBps: 8 }]
}));
vi.mock('$lib/indexer/query', () => ({
	hasuraQuery: async () => ({
		magi_token_overview: [
			{ contract_id: TOKEN, symbol: '3SP', name: 'Three Speak', decimals: 3, paused: false }
		]
	})
}));

beforeEach(() => {
	page = { binding: 'ok', router: 'ok' };
	others.clear();
	vi.stubGlobal(
		'fetch',
		vi.fn(
			(
				_url: string,
				init: { headers: Record<string, string>; body: string; signal: AbortSignal }
			) => {
				const mode = others.get(init.headers['x-gql-upstream']) ?? 'fail';
				if (mode === 'fail') return Promise.reject(new TypeError('fetch failed'));
				if (mode === 'hang')
					return new Promise((_, reject) =>
						init.signal.addEventListener('abort', () => reject(init.signal.reason))
					);
				const { variables } = JSON.parse(init.body);
				return Promise.resolve(
					new Response(JSON.stringify({ data: { getStateByKeys: stateFor(variables.contractId) } }))
				);
			}
		)
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

const { fetchCustomTokens, fetchPoolTokens } = await import('./customTokens');

describe('the custom token list reads from any listed node', () => {
	it('the page node answers: the token, routable', async () => {
		expect((await fetchCustomTokens()).map((t) => t.symbol)).toEqual(['3sp']);
	});

	it('the router read failing on the page node: another node says it is routable', async () => {
		page.router = 'fail';
		others.set(MILO, 'ok');
		expect((await fetchCustomTokens()).map((t) => t.symbol)).toEqual(['3sp']);
	});

	it('the page node answering the router read with GraphQL errors: another node is asked', async () => {
		page.router = 'errors';
		others.set(TCX, 'ok');
		expect((await fetchCustomTokens()).map((t) => t.symbol)).toEqual(['3sp']);
	});

	it('the pool binding failing on the page node: another node binds the token', async () => {
		page.binding = 'fail';
		others.set(TCX, 'ok');
		expect((await fetchPoolTokens()).map((t) => t.contractId)).toEqual([TOKEN]);
	});

	it('the page node hanging on the router read: the others after its wait, the token routable', async () => {
		vi.useFakeTimers();
		vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
			const c = new AbortController();
			setTimeout(() => c.abort(new DOMException('timed out', 'TimeoutError')), ms);
			return c.signal;
		});
		page.router = 'hang';
		others.set(MILO, 'ok');
		const p = fetchCustomTokens();
		await vi.advanceTimersByTimeAsync(5_010);
		expect((await p).map((t) => t.symbol)).toEqual(['3sp']);
	});

	it('no listed node can read the router: withheld (unreadable), as before', async () => {
		page.router = 'fail';
		expect(await fetchCustomTokens()).toEqual([]);
		expect((await fetchPoolTokens()).map((t) => t.routerRegistered)).toEqual([false]);
	});
});
