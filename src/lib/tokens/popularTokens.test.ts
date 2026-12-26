/** What an empty Custom tab suggests, and what it must never suggest. */
import { beforeEach, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({
	/** Holders by contract id. */
	counts: {} as Record<string, number>,
	registry: [] as object[],
	/** The indexer answers with an error in place of the data. */
	error: false,
	asked: 0
}));

vi.mock('$lib/indexer/query', () => ({
	hasuraQuery: async (_query: string, variables: Record<string, string>) => {
		at.asked++;
		if (at.error) return null;
		const out: Record<string, { aggregate: { count: number } }> = {};
		for (const [key, id] of Object.entries(variables)) {
			out[`h${key.slice(1)}`] = { aggregate: { count: at.counts[id] ?? 0 } };
		}
		return out;
	}
}));
vi.mock('./customTokens', () => ({ fetchTokenRegistry: async () => at.registry }));

const { fetchPopularTokens, popularTokens } = await import('./popularTokens');

const token = (contractId: string, symbol: string, paused = false) => ({
	contractId,
	symbol,
	label: symbol.toUpperCase(),
	name: `${symbol} token`,
	decimals: 3,
	paused,
	owner: 'hive:alice'
});

beforeEach(() => {
	vi.resetModules();
	Object.assign(at, { counts: {}, registry: [], error: false, asked: 0 });
});

it('ranks by holders and leaves out what cannot be held', async () => {
	at.registry = [
		token('a', '3sp'),
		token('b', 'starpro'),
		token('c', 'ghost'), // nobody holds it
		token('d', 'frozen', true) // paused: every transfer on it aborts
	];
	at.counts = { a: 769, b: 9, c: 0, d: 500 };
	const popular = await fetchPopularTokens();
	expect(popular.map((t) => t.label)).toEqual(['3SP', 'STARPRO']);
	expect(popular[0].holders).toBe(769);
});

it('shows a symbol once, keeping the contract more people hold', async () => {
	// Mainnet has two contracts both called LASSECASH.
	at.registry = [token('lasse-old', 'lassecash'), token('lasse-live', 'lassecash')];
	at.counts = { 'lasse-old': 4, 'lasse-live': 41 };
	const popular = await fetchPopularTokens();
	expect(popular).toHaveLength(1);
	expect(popular[0].contractId).toBe('lasse-live');
});

it('stops at the limit', async () => {
	at.registry = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => token(id, id));
	at.counts = { a: 7, b: 6, c: 5, d: 4, e: 3, f: 2, g: 1 };
	expect(await fetchPopularTokens()).toHaveLength(5);
	expect(await fetchPopularTokens(2)).toHaveLength(2);
});

it('an indexer that does not answer suggests nothing, and is asked again', async () => {
	at.registry = [token('a', '3sp')];
	at.counts = { a: 769 };
	at.error = true;
	expect(await popularTokens()).toEqual([]);
	// The failure is not what gets cached: the next reader asks for real.
	at.error = false;
	expect((await popularTokens()).map((t) => t.label)).toEqual(['3SP']);
	// And that answer IS cached — one request for the two that follow.
	const before = at.asked;
	await popularTokens();
	await popularTokens();
	expect(at.asked).toBe(before);
});

it('asks nothing when the registry is empty', async () => {
	at.registry = [];
	expect(await fetchPopularTokens()).toEqual([]);
	expect(at.asked).toBe(0);
});
