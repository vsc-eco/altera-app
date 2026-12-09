/**
 * INDEXER-REGISTRY-FIRSTMATCH-1: the swap is priced on the pool the DEX router
 * swaps the pair through. The indexer registry lists any contract that logged
 * pool_init (an un-upgraded indexer still does), and the first row for a pair
 * used to win: the min-out was priced on that contract's reserves while the
 * router executed on the real pool.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ROUTER = 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45';
const REAL = 'vsc1RealBtcHbdPool';
const FAKE = 'vsc1FakeBtcHbdPool';

const state: Record<string, Record<string, string | null>> = {};
let routerDown = false;
const queryOnceMock = vi.fn(
	async (_store: unknown, opts: { variables: { contractId: string; keys: string[] } }) => {
		const { contractId, keys } = opts.variables;
		if (contractId === ROUTER && routerDown) throw new Error('node down');
		const s = state[contractId] ?? {};
		return { data: { getStateByKeys: Object.fromEntries(keys.map((k) => [k, s[k] ?? null])) } };
	}
);
vi.mock('$lib/queryOnce', () => ({
	queryOnce: (...a: unknown[]) => queryOnceMock(...(a as [unknown, never]))
}));
vi.mock('$houdini', () => ({ GetStateByKeysStore: class {} }));
vi.mock('../../client', () => ({ DEX_ROUTER_CONTRACT_ID: ROUTER, isVscTestnet: () => false }));
vi.mock('./poolsData', () => ({
	fetchPoolRegistry: async () => [
		{ contractId: FAKE, symbols: ['btc', 'hbd'], feeBps: 8 },
		{ contractId: REAL, symbols: ['btc', 'hbd'], feeBps: 8 }
	],
	fetchPoolLiquiditySnapshot: async (id: string) =>
		id === FAKE ? { reserve0: 1, reserve1: 1000000 } : { reserve0: 2350856, reserve1: 1515285 }
}));

const { fetchTypedPoolDepths, findPoolByPair } = await import('./swapCalc');

beforeEach(() => {
	routerDown = false;
	state[ROUTER] = { 'pool-btc-hbd': REAL };
	state[REAL] = { r0: (2349826).toString(16), r1: (1513412).toString(16) };
	state[FAKE] = { r0: '1', r1: (1000000).toString(16) };
});
afterEach(() => queryOnceMock.mockClear());

describe('pricing uses the pool the router swaps through', () => {
	it('fetchTypedPoolDepths: the router pool, not the first registry row', async () => {
		const d = await fetchTypedPoolDepths('HBD', 'BTC');
		expect(d?.contractId).toBe(REAL);
		expect(d?.reserve0).toBe(2349826n);
		expect(d?.reserve1).toBe(1513412n);
	});

	it('findPoolByPair: the router pool', async () => {
		expect(await findPoolByPair('hbd', 'btc')).toBe(REAL);
	});

	it('no pool when the router has none for the pair', async () => {
		state[ROUTER] = {};
		expect(await fetchTypedPoolDepths('hbd', 'btc')).toBeNull();
		expect(await findPoolByPair('hbd', 'btc')).toBeNull();
	});

	it('router unreadable: the registry row for the pair, as before', async () => {
		routerDown = true;
		expect((await fetchTypedPoolDepths('hbd', 'btc'))?.contractId).toBe(FAKE);
	});
});
