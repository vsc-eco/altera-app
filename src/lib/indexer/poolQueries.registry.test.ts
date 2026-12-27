/**
 * fetchPoolRegistry falls back to the last registry the indexer returned, so a
 * swap quote can still find its pool (and its reserves on the node) while the
 * indexer is down; without one the swap has no quote and is not sent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hasuraQueryMock = vi.fn();
vi.mock('./query', () => ({
	hasuraQuery: (...args: unknown[]) => hasuraQueryMock(...args)
}));
vi.mock('../../client', () => ({ isVscTestnet: () => false }));

const REGISTRY = {
	dex_pool_registry: [
		{ pool_contract: 'vsc1Boani', asset0: 'hbd', asset1: 'hive', fee_bps: 8 },
		{ pool_contract: 'vsc1BVb95', asset0: 'btc', asset1: 'hbd', fee_bps: 8 }
	]
};

async function freshModule() {
	vi.resetModules();
	return import('./poolQueries');
}

beforeEach(() => {
	hasuraQueryMock.mockReset();
	try {
		globalThis.localStorage?.clear?.();
	} catch {
		// no storage in this environment
	}
});

describe('fetchPoolRegistry fallback', () => {
	it('returns the indexer registry when it answers', async () => {
		const { fetchPoolRegistry } = await freshModule();
		hasuraQueryMock.mockResolvedValueOnce(REGISTRY);
		const rows = await fetchPoolRegistry();
		expect(rows.map((r) => r.contractId)).toEqual(['vsc1Boani', 'vsc1BVb95']);
	});

	it('uses the last registry when the indexer then fails', async () => {
		const { fetchPoolRegistry } = await freshModule();
		hasuraQueryMock.mockResolvedValueOnce(REGISTRY);
		await fetchPoolRegistry();
		hasuraQueryMock.mockRejectedValueOnce(new Error('indexer down'));
		const rows = await fetchPoolRegistry();
		expect(rows.map((r) => r.contractId)).toEqual(['vsc1Boani', 'vsc1BVb95']);
	});

	it('uses the last registry when the indexer answers empty', async () => {
		const { fetchPoolRegistry } = await freshModule();
		hasuraQueryMock.mockResolvedValueOnce(REGISTRY);
		await fetchPoolRegistry();
		hasuraQueryMock.mockResolvedValueOnce(null);
		const rows = await fetchPoolRegistry();
		expect(rows).toHaveLength(2);
	});

	it('an indexer that never answers: the last registry once the cap runs out, not an endless wait', async () => {
		vi.useFakeTimers();
		try {
			const { fetchPoolRegistry } = await freshModule();
			hasuraQueryMock.mockResolvedValueOnce(REGISTRY);
			await fetchPoolRegistry();
			hasuraQueryMock.mockReturnValueOnce(new Promise(() => {}));
			const p = fetchPoolRegistry();
			await vi.advanceTimersByTimeAsync(60_001);
			expect((await p).map((r) => r.contractId)).toEqual(['vsc1Boani', 'vsc1BVb95']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('an indexer that never answers, nothing cached: refused once the cap runs out, not an endless quote', async () => {
		vi.useFakeTimers();
		try {
			const { fetchPoolRegistry } = await freshModule();
			hasuraQueryMock.mockReturnValueOnce(new Promise(() => {}));
			const p = fetchPoolRegistry();
			const settled = expect(p).rejects.toThrow('no answer within 60000 ms');
			await vi.advanceTimersByTimeAsync(60_001);
			await settled;
		} finally {
			vi.useRealTimers();
		}
	});

	it('nothing cached, a slow indexer (40 s): its registry, as on main', async () => {
		vi.useFakeTimers();
		try {
			const { fetchPoolRegistry } = await freshModule();
			hasuraQueryMock.mockReturnValueOnce(
				new Promise((r) => setTimeout(() => r(REGISTRY), 40_000))
			);
			const p = fetchPoolRegistry();
			await vi.advanceTimersByTimeAsync(40_001);
			expect((await p).map((r) => r.contractId)).toEqual(['vsc1Boani', 'vsc1BVb95']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('the saved list with the pool priced stands in for a slow indexer, and its late answer then refreshes it', async () => {
		vi.useFakeTimers();
		try {
			const { fetchPoolRegistry } = await freshModule();
			hasuraQueryMock.mockResolvedValueOnce(REGISTRY);
			await fetchPoolRegistry();
			const NEWER = {
				dex_pool_registry: [
					...REGISTRY.dex_pool_registry,
					{ pool_contract: 'vsc1New', asset0: 'hbd', asset1: 'tkn', fee_bps: 8 }
				]
			};
			hasuraQueryMock.mockReturnValueOnce(new Promise((r) => setTimeout(() => r(NEWER), 8_000)));
			const p = fetchPoolRegistry({
				has: (rows) => rows.some((r) => r.contractId === 'vsc1Boani')
			});
			await vi.advanceTimersByTimeAsync(5_001);
			expect(await p).toHaveLength(2);
			await vi.advanceTimersByTimeAsync(3_000);
			hasuraQueryMock.mockRejectedValueOnce(new Error('indexer down'));
			expect(await fetchPoolRegistry()).toHaveLength(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it('a read that does not say what it needs (pool pages, token list): a slow indexer is waited for, as on main', async () => {
		vi.useFakeTimers();
		try {
			const { fetchPoolRegistry } = await freshModule();
			hasuraQueryMock.mockResolvedValueOnce(REGISTRY);
			await fetchPoolRegistry();
			const NEWER = {
				dex_pool_registry: [
					...REGISTRY.dex_pool_registry,
					{ pool_contract: 'vsc1New', asset0: 'hbd', asset1: 'tkn', fee_bps: 8 }
				]
			};
			hasuraQueryMock.mockReturnValueOnce(new Promise((r) => setTimeout(() => r(NEWER), 40_000)));
			let done = false;
			const p = fetchPoolRegistry().finally(() => (done = true));
			await vi.advanceTimersByTimeAsync(5_001);
			expect(done).toBe(false);
			await vi.advanceTimersByTimeAsync(35_000);
			expect(await p).toHaveLength(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it('a saved list without the pool the caller needs: a slow indexer is waited for, as on main', async () => {
		vi.useFakeTimers();
		try {
			const { fetchPoolRegistry } = await freshModule();
			hasuraQueryMock.mockResolvedValueOnce(REGISTRY);
			await fetchPoolRegistry();
			const NEWER = {
				dex_pool_registry: [
					...REGISTRY.dex_pool_registry,
					{ pool_contract: 'vsc1New', asset0: 'hbd', asset1: 'tkn', fee_bps: 8 }
				]
			};
			hasuraQueryMock.mockReturnValueOnce(new Promise((r) => setTimeout(() => r(NEWER), 8_000)));
			let done = false;
			const p = fetchPoolRegistry({
				has: (rows) => rows.some((r) => r.contractId === 'vsc1New')
			}).finally(() => (done = true));
			await vi.advanceTimersByTimeAsync(5_001);
			expect(done).toBe(false);
			await vi.advanceTimersByTimeAsync(3_000);
			expect((await p).map((r) => r.contractId)).toContain('vsc1New');
		} finally {
			vi.useRealTimers();
		}
	});

	it('with nothing cached, an indexer failure still surfaces', async () => {
		const { fetchPoolRegistry } = await freshModule();
		hasuraQueryMock.mockRejectedValueOnce(new Error('indexer down'));
		await expect(fetchPoolRegistry()).rejects.toThrow('indexer down');
	});
});
