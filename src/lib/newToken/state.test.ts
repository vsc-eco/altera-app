/** Where a new token stands, by what the router says, and what became of its money. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const chain = vi.hoisted(() => ({
	state: {} as Record<string, Record<string, string>>,
	rows: [] as object[] | null,
	paid: null as null | { block: number; orders?: Record<string, number> }
}));
vi.mock('$lib/migrate/state', () => ({
	chainNow: async () => ({ block: 1_000_000, rows: [], epoch: 7 }),
	readState: async (id: string, keys: string[]) =>
		Object.fromEntries(keys.map((k) => [k, chain.state[id]?.[k]]))
}));
vi.mock('$lib/migrate/files', () => ({
	fetchPaid: async () => {
		if (!chain.paid) throw new Error('away');
		return chain.paid;
	}
}));
vi.mock('$lib/indexer/query', () => ({
	hasuraQueryRaw: async () => ({
		data: chain.rows && { dex_listings: chain.rows },
		errors: chain.rows ? null : [{ message: '502' }]
	})
}));
vi.mock('$lib/queryOnce', () => ({ queryOnce: vi.fn() }));
vi.mock('$houdini', () => ({
	GetStateByKeysStore: class {},
	SimulateContractCallsStore: class {}
}));
vi.mock('../../client', () => ({ DEX_ROUTER_CONTRACT_ID: 'router', getHbdAssetName: () => 'HBD' }));

const { heldFor, moverOf, nameProblem, ordersOf, readNewToken } = await import('./state');
const order = { name: 'mycoin', ask: 'hive:alice:3:9:1:0:0:My coin' };
const step = async () => (await readNewToken(order, 'alice')).step;

beforeEach(() => {
	chain.state = {
		router: { 'lst-open': '1', 'lst-he': 'list', 'lst-block-btc': '1', 'asset-hive': '{}' },
		list: { mv: 'mover', 'r|leo': 'leofinance' }
	};
	[chain.rows, chain.paid] = [[], null];
});

it('is open once the DAO named who makes the tokens', async () => {
	expect(await moverOf()).toBe('mover');
	delete chain.state.list.mv;
	expect(await moverOf()).toBe('');
	chain.state.list.mv = 'mover';
	delete chain.state.router['lst-open'];
	expect(await moverOf()).toBe('');
	expect(await step()).toBe('closed');
});

it('is not offered what the router refuses', async () => {
	chain.state.router['lst-yes-soon'] = 'hive:bob:0:1:1:0:0:B';
	for (const [name, why] of [
		['btc', 'large coin'],
		['hive', 'already has'],
		['soon', 'already has'],
		['leo', 'Hive Engine token']
	])
		expect(await nameProblem(name)).toContain(why);
	expect(await nameProblem('mycoin')).toBe('');
});

it('is over once its pool has something in it', async () => {
	chain.state.router['lst-tok-mycoin'] = '1|vscT|vscP';
	chain.state.vscT = { owner: 'hive:mover' };
	expect(await step()).toBe('making');
	chain.state.vscT = { owner: 'hive:alice' };
	expect(await step()).toBe('done');
	chain.state.vscP = { total_lp: '7' };
	expect(await step()).toBe('over');
	// The name is somebody else's. Ours may still wait at the router.
	chain.state.vscT = { owner: 'hive:bob' };
	expect(await step()).toBe('taken');
	chain.state.vscT = { owner: 'hive:mover' };
	chain.state.router[`lst-pend-mycoin-${order.ask}`] = '1';
	expect(await step()).toBe('taken');
});

describe('what this account asked for', () => {
	const row = (name: string, state: string, since_block: number) => ({
		...{ name, state, since_block },
		token_contract_id: `hive:alice:0:1:1:0:0:${name}${since_block}`
	});
	it('is the newest for a name, and what still waits however old', async () => {
		chain.rows = [
			row('a', 'pending', 990_000),
			row('a', 'declined', 980_000),
			row('b', 'declined', 970_000),
			row('c', 'pending', 5),
			row('d', 'declined', 5),
			row('e', 'taken', 5)
		];
		expect((await ordersOf('alice')).map((o) => [o.name, o.since])).toEqual([
			['a', 990_000],
			['b', 970_000],
			['c', 5]
		]);
		chain.rows = null; // is not "nothing"
		await expect(ordersOf('alice')).rejects.toThrow('did not answer');
	});
	it('counts its money only when we can tell', async () => {
		const held = (since?: number) => heldFor(order, since);
		expect(await held(5)).toBeNull();
		chain.paid = { block: 100 };
		expect([await held(), await held(100), await held(99)]).toEqual([null, null, 0]);
		chain.paid.orders = { 'New token mycoin hive:alice:3:9:1:0:0:My coin': 20_000 };
		expect(await held()).toBe(20_000);
	});
});
