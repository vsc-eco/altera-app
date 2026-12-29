/** The same chain and tokens as he-migration watch/watch_test.go: both must find the same. */
import { beforeEach, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({
	list: {} as Record<string, string>,
	router: {} as Record<string, string>,
	pages: [] as object[][],
	most: 0
}));
vi.mock('$lib/migrate/heNodes', () => ({
	PAGE: 11,
	heFind: async (_: string, __: string, q: { _id: { $gt: number } }) =>
		at.pages
			.flat()
			.filter((t) => (t as { _id: number })._id > q._id.$gt)
			.slice(0, 11)
}));
vi.mock('$lib/migrate/state', () => ({
	readState: async (id: string, keys: string[]) => {
		at.most = Math.max(at.most, keys.length);
		const of = id === 'router' ? at.router : at.list;
		return Object.fromEntries(keys.map((k) => [k, of[k]]));
	}
}));
vi.mock('../../client', () => ({ DEX_ROUTER_CONTRACT_ID: 'router' }));
const { behind, reserve } = await import('./names');

const tokens: Array<[string, string]> = [
	['SAME', 'alice'],
	['MOVED', 'newowner'],
	['FRESH', 'bob'],
	['A.B', 'carol'],
	['SWAP.BTC', 'honey-swap'],
	['PEPE', 'frog'],
	['HIVE', 'dave'],
	['LIVE', 'newowner'],
	['RUNS', 'newowner'],
	['TWO.X', 'eve'],
	['DOT.S', 'newowner']
];
beforeEach(() => {
	at.most = 0;
	at.pages = [tokens.map(([symbol, issuer], i) => ({ _id: i + 1, symbol, issuer }))];
	at.list = {
		'r|same': 'alice',
		'r|moved': 'oldowner',
		'r|live': 'oldowner',
		'f|live': 'T',
		'r|runs': 'oldowner',
		'c|runs': 'T',
		'r|twox': 'frank',
		'r|dots': 'oldowner|DOT.S'
	};
	at.router = { 'lst-he': 'list', 'lst-open': '1', 'lst-block-pepe': '1', 'asset-hive': '{}' };
});

it('finds what is new and what changed hands, and nothing that stays', async () => {
	expect(await behind()).toEqual({
		list: 'list',
		fresh: [
			{ symbol: 'FRESH', issuer: 'bob' },
			{ symbol: 'A.B', issuer: 'carol' }
		],
		moved: [
			{ symbol: 'MOVED', issuer: 'newowner', was: 'oldowner' },
			{ symbol: 'DOT.S', issuer: 'newowner', was: 'oldowner' }
		]
	});
	delete at.router['lst-open']; // before listing opens the reservations are not in yet
	expect(await behind()).toEqual({ list: 'list', fresh: [], moved: [] });
});

it('asks for no more than a node answers, however many tokens there are', async () => {
	at.pages = [
		Array.from({ length: 350 }, (_, i) => ({ _id: i + 1, symbol: `T${i}`, issuer: 'bob' }))
	];
	expect((await behind()).fresh).toHaveLength(350);
	expect(at.most).toBe(100);
});

it('signs as many rows as one call holds', () => {
	const rows = [
		{ symbol: 'A.B', issuer: 'carol' },
		{ symbol: 'NEW', issuer: 'bob' }
	];
	expect(reserve('list', rows)).toEqual({
		call: { contract: 'list', action: 'reserve', payload: 'A.B:carol,NEW:bob' },
		count: 2
	});
	const many = reserve('list', Array(1000).fill({ symbol: 'ABCDEFGHIJ', issuer: 'account' }));
	expect(many.count).toBe(368);
	expect(many.call.payload.length).toBeLessThanOrEqual(7000);
	expect(reserve('list', []).count).toBe(0);
});
