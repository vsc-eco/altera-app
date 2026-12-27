/**
 * A swap is priced, and its min_amount_out signed, on chain reserves or
 * not at all. The indexer's liquidity snapshot used to stand in whenever the
 * node's state read failed, so one node failing its state reads handed the
 * price to the indexer (a lower min, room for a sandwich). The token rates
 * (display only) may still use the snapshot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ROUTER = 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45';
const POOL = 'vsc1BVb95YKRHAEy24XgRSaW4L6d9vB88AdwjM';

let stateDown = false;
const queryOnceMock = vi.fn(
	async (_store: unknown, opts: { variables: { contractId: string; keys: string[] } }) => {
		const { contractId, keys } = opts.variables;
		if (contractId === ROUTER) return { data: { getStateByKeys: { [keys[0]]: POOL } } };
		if (stateDown) throw new Error('state read failed');
		const s: Record<string, string> = { r0: (2349826).toString(16), r1: (1513412).toString(16) };
		return { data: { getStateByKeys: Object.fromEntries(keys.map((k) => [k, s[k] ?? null])) } };
	}
);
const snapshotMock = vi.fn(async () => ({ reserve0: 2349826, reserve1: 1 }));
vi.mock('$lib/queryOnce', () => ({
	queryOnce: (...a: unknown[]) => queryOnceMock(...(a as [unknown, never]))
}));
vi.mock('$houdini', () => ({ GetStateByKeysStore: class {} }));
vi.mock('../../client', () => ({ DEX_ROUTER_CONTRACT_ID: ROUTER, isVscTestnet: () => false }));
vi.mock('./poolsData', () => ({
	fetchPoolRegistry: async () => [{ contractId: POOL, symbols: ['btc', 'hbd'], feeBps: 8 }],
	fetchPoolLiquiditySnapshot: () => snapshotMock()
}));

const { fetchTypedPoolDepths, resolveSwapRoute } = await import('./swapCalc');

beforeEach(() => {
	stateDown = false;
});
afterEach(() => {
	queryOnceMock.mockClear();
	snapshotMock.mockClear();
});

describe('swap reserves come from chain state', () => {
	it('chain state read: those reserves', async () => {
		const d = await fetchTypedPoolDepths('BTC', 'HBD');
		expect(d?.reserve1).toBe(1513412n);
	});

	it('chain state failing: no reserves, the indexer snapshot is never asked', async () => {
		stateDown = true;
		expect(await fetchTypedPoolDepths('BTC', 'HBD')).toBeNull();
		expect(await resolveSwapRoute('BTC', 'HBD')).toBeNull();
		expect(snapshotMock).not.toHaveBeenCalled();
	});

	it('display callers that ask for it still get the snapshot', async () => {
		stateDown = true;
		const d = await fetchTypedPoolDepths('BTC', 'HBD', { indexerFallback: true });
		expect(d?.reserve1).toBe(1n);
	});
});
