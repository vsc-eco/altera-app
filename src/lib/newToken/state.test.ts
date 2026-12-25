/** Each chain state leads to one step, and each step signs what the router takes. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryOnceMock = vi.fn();
vi.mock('$lib/queryOnce', () => ({ queryOnce: (...a: unknown[]) => queryOnceMock(...a) }));
const hive = vi.hoisted(() => ({ getAccounts: vi.fn() }));
vi.mock('$lib/magiTransactions/dhive', () => ({
	DHive: {
		database: { ...hive, getDynamicGlobalProperties: async () => ({ head_block_number: 1000 }) },
		call: async (api: string) => {
			if (api === 'condenser_api') return [];
			throw new Error('Hive decides');
		}
	}
}));
const magi = vi.hoisted(() => ({ rc: 10_000, hbd: 0 }));
vi.mock('$lib/vscQuery', () => ({
	vscQuery: async () => ({
		getAccountRC: { amount: magi.rc },
		getAccountBalance: { hbd: magi.hbd }
	})
}));
vi.mock('$houdini', () => ({
	GetStateByKeysStore: class State {},
	ContractsByStore: class Contracts {},
	SimulateContractCallsStore: class Simulate {}
}));
vi.mock('../../client', () => ({
	DEX_ROUTER_CONTRACT_ID: 'router',
	vscNetworkId: 'vsc-mainnet',
	getHbdAssetName: () => 'HBD',
	getHiveAssetName: () => 'HIVE',
	isVscTestnet: () => false
}));
const files = vi.hoisted(() => ({ pools: {} as Record<string, string> }));
vi.mock('$lib/migrate/files', () => ({
	fetchBuilds: async () => ({
		epoch: 7,
		builds: Object.fromEntries(
			['token', 'new', 'stake', 'pool'].map((k) => [k, { code: `code-${k}`, proof: `proof-${k}` }])
		)
	}),
	fetchPools: async () => files.pools
}));

const { nameProblem, NEW, ownTokens, readNewToken, setUp } = await import('./state');
const { callFor, deployBuild } = await import('$lib/migrate/calls');
const { rememberDeploy } = await import('$lib/migrate/state');
const { contractIdOf } = await import('$lib/migrate/lists');

const me = 'hive:alice';
const own = { id: 'vscT', symbol: 'MYCOIN' };
let state: Record<string, Record<string, string>>;
let contracts: Array<{ id: string; code: string; owner: string }>;
let block: number;
const saved = new Map<string, string>();

beforeEach(() => {
	block = 1000;
	files.pools = {};
	saved.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => saved.get(k) ?? null,
		setItem: (k: string, v: string) => saved.set(k, v)
	});
	contracts = [{ id: 'vscT', code: 'code-new', owner: me }];
	state = {
		router: { 'lst-open': '1', 'lst-he': 'list', 'lst-block-btc': '1', 'asset-hive': '{}' },
		list: { 'r|leo': 'leofinance' },
		vscT: { isInit: '1', token_symbol: 'MYCOIN' }
	};
	queryOnceMock.mockImplementation(async (store: object, { variables: v }) => {
		if (store.constructor.name === 'State') {
			const of = state[v.contractId];
			return of
				? {
						data: {
							getStateByKeys: Object.fromEntries(v.keys.map((k: string) => [k, of[k] ?? null]))
						}
					}
				: { data: { getStateByKeys: null }, errors: [{ message: 'cid too short' }] };
		}
		const rows = contracts.filter((c) => (v.id ? c.id === v.id : c.code === v.code));
		return {
			data: {
				findContract: rows.length ? rows : null,
				localNodeInfo: { epoch: 7, last_processed_block: block }
			}
		};
	});
});

const step = async (o: typeof own | null = own) => (await readNewToken(o, me)).step;

describe('a brand-new token', () => {
	it('is made, listed, held until the approval, and gets its pool', async () => {
		contracts = [];
		expect(await step(null)).toBe('deploy_token');
		rememberDeploy(NEW, 'new', 'ab'.repeat(20), 990);
		expect(await readNewToken(null, me)).toMatchObject({ step: 'deploy_token', sent: true });
		const id = contractIdOf('ab'.repeat(20));
		contracts = [{ id, code: 'code-new', owner: me }];
		expect(await readNewToken(null, me)).toMatchObject({ step: 'init_token', token: id });
		state[id] = { isInit: '1', token_symbol: 'MYCOIN' };
		expect(await ownTokens(me)).toEqual([{ id, symbol: 'MYCOIN' }]);
		// The next one is another contract.
		expect(await readNewToken(null, me)).toMatchObject({ step: 'deploy_token' });

		const t = { id, symbol: 'MYCOIN' };
		expect(await step(t)).toBe('list_token');
		state.router[`lst-pend-mycoin-${id}`] = '1';
		expect(await step(t)).toBe('approval');
		delete state.router[`lst-pend-mycoin-${id}`];
		state.router[`lst-no-mycoin-${id}`] = 'No website.';
		expect(await readNewToken(t, me)).toMatchObject({ step: 'declined', why: 'No website.' });
		delete state.router[`lst-no-mycoin-${id}`];
		state.router['asset-mycoin'] = '{}';
		state.router['lst-tok-mycoin'] = `1|${id}|`;
		expect(await step(t)).toBe('deploy_pool');
		contracts.push({ id: 'vscP', code: 'code-pool', owner: me });
		expect(await readNewToken(t, me)).toMatchObject({ step: 'init_pool', pool: 'vscP' });
		state.vscP = { mv: '1', a0n: 'hbd', a1n: 'mycoin', a1m: id, rtr: 'router' };
		expect(await readNewToken(t, me)).toMatchObject({ step: 'list_pool', pool: 'vscP' });
		state.router['lst-tok-mycoin'] = `1|${id}|vscP`;
		expect(await step(t)).toBe('done');
	});

	it('is not offered what the router refuses', async () => {
		for (const [name, why] of [
			['btc', 'large coin'],
			['hive', 'already has'],
			['leo', 'Hive Engine token']
		])
			expect(await nameProblem(name)).toContain(why);
		expect(await nameProblem('mycoin')).toBe('');
		// Another token of this name was approved first.
		state.router['asset-mycoin'] = '{}';
		state.router['lst-tok-mycoin'] = '1|vscOther|';
		expect(await readNewToken(own, me)).toMatchObject({ step: 'refused' });
		delete state.router['lst-open'];
		expect(await step(null)).toBe('closed');
	});

	it("does not take another account's contract, or the pool of a migrated token", async () => {
		contracts = [
			{ id: 'vscX', code: 'code-new', owner: 'hive:bob' },
			{ id: 'vscP', code: 'code-pool', owner: me }
		];
		expect(await step(null)).toBe('deploy_token');
		expect(await ownTokens(me)).toEqual([]);
		state.router['asset-mycoin'] = '{}';
		state.router['lst-tok-mycoin'] = '1|vscT|';
		files.pools = { leo: 'vscP' };
		expect(await step()).toBe('deploy_pool');
		// A pool of this token on another router does not count either.
		state.vscP = { mv: '1', a1m: 'vscT', rtr: 'elsewhere' };
		expect(await step()).toBe('deploy_pool');
	});
});

describe('what is signed', () => {
	const good = { symbol: 'MYCOIN', name: 'My coin', decimals: '3', max: '1000000', now: '2.5' };
	it('sets the token up in base units', () => {
		const s = setUp(good);
		if ('problem' in s) throw new Error(s.problem);
		expect(s.calls('vscT').map((c) => [c.contract, c.action, JSON.parse(c.payload)])).toEqual([
			['vscT', 'init', { name: 'My coin', symbol: 'MYCOIN', decimals: 3, maxSupply: '1000000000' }],
			['vscT', 'mint', { amount: '2500' }]
		]);
		const none = setUp({ ...good, now: '' });
		expect('calls' in none && none.calls('vscT').length).toBe(1);
	});
	it.each([
		[{ symbol: 'my' }, 'symbol'],
		[{ symbol: 'A.B' }, 'symbol'],
		[{ name: ' ' }, 'name'],
		[{ decimals: '19' }, 'Decimals'],
		[{ max: '1.0001' }, 'decimals'],
		[{ max: '0', now: '0' }, 'ever be'],
		[{ now: '1000001' }, 'more now']
	])('refuses %o', (change, why) => {
		const s = setUp({ ...good, ...change });
		expect('problem' in s && s.problem).toContain(why);
	});

	it('lists the token and its pool on the router', () => {
		const t = { name: 'mycoin', list: '', token: 'vscT', pool: 'vscP' };
		expect(callFor({ ...t, step: 'list_token' })).toEqual({
			contract: 'router',
			action: 'list_token',
			payload: '{"name":"mycoin","contract":"vscT"}'
		});
		expect(JSON.parse(callFor({ ...t, step: 'init_pool' })!.payload)).toEqual({
			asset0: 'hbd',
			asset1: 'mycoin',
			asset1_mapping_contract: 'vscT',
			fee_bps: 8,
			router_contract: 'router'
		});
		expect(callFor({ ...t, step: 'list_pool' })!.payload).toBe('{"token":"mycoin","pool":"vscP"}');
	});

	it('deploys the build without pause, not the migration build', async () => {
		const signed: unknown[] = [];
		const wallet = {
			signAndBroadcastTx: async (ops: unknown[]) => {
				signed.push(...ops);
				return { success: true, result: 'cd'.repeat(20) };
			}
		};
		const go = () =>
			deployBuild(wallet as never, 'alice', 'new', NEW, { name: 'MYCOIN', description: '' });
		const poor = [{ hbd_balance: '9.500 HBD', balance: '0.000 HIVE' }];
		hive.getAccounts.mockResolvedValue(poor);
		await expect(go()).rejects.toMatchObject({
			title: 'Your Hive wallet has 9.500 HBD. The fee for the contract is 10.000.',
			fix: { kind: 'open', href: '/swap' }
		});
		magi.hbd = 7000; // the rest is on Magi: one click brings it over
		await expect(go()).rejects.toMatchObject({ fix: { kind: 'toHive', hbd: 0.5, needHbd: 10 } });
		expect(signed).toEqual([]);
		hive.getAccounts.mockRejectedValueOnce(new Error('node down')); // stops nobody
		await go();
		const [[, create], [, fee]] = signed as Array<[string, Record<string, string>]>;
		expect(JSON.parse(create.json)).toMatchObject({ code: 'code-new', owner: 'alice' });
		expect(fee).toMatchObject({ amount: '10.000 HBD', from: 'alice' });
	});
});
