/**
 * The page reads from the chain where a migration stands. Each row here is a
 * chain state and the one step it must lead to, plus what that step signs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from './fixture/expected.json';

const queryOnceMock = vi.fn();
vi.mock('$lib/queryOnce', () => ({ queryOnce: (...a: unknown[]) => queryOnceMock(...a) }));
vi.mock('$lib/magiTransactions/dhive', () => ({
	DHive: { database: { getAccounts: async () => [{ hbd_balance: '20.000 HBD' }] } }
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
	isVscTestnet: () => false
}));
const files = vi.hoisted(() => ({
	builds: {
		epoch: 7,
		builds: { token: { code: 'T', proof: 'pt' }, stake: { code: 'S', proof: 'ps' } }
	},
	pools: {} as Record<string, string>
}));
vi.mock('./files', () => ({
	fetchBuilds: async () => files.builds,
	fetchPools: async () => files.pools
}));

const { readMigration, rememberDeploy } = await import('./state');
const { callFor, cancelCall, deploy, send, sendBatches } = await import('./calls');
const { contractIdOf } = await import('./lists');

type Rows = Record<string, string>;
let state: Record<string, Rows>;
let contracts: Array<{ id: string; code: string; owner: string }>;
let block: number;
let rc: { used: number[]; have: number; refuse?: string };
const saved = new Map<string, string>();

beforeEach(() => {
	block = 1000;
	contracts = [];
	files.pools = {};
	rc = { used: [], have: 1e9 };
	saved.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => saved.get(k) ?? null,
		setItem: (k: string, v: string) => saved.set(k, v)
	});
	state = {
		router: { 'lst-open': '1', 'lst-he': 'list' },
		list: { net: 'mainnet', 'r|leo': 'leofinance', 'r|swapfix': 'fixture|SWAP.FIX' }
	};
	queryOnceMock.mockImplementation(async (store: object, { variables: v }) => {
		switch (store.constructor.name) {
			case 'State': {
				const of = state[v.contractId];
				if (!of) {
					// a contract nobody has called yet
					return {
						data: { getStateByKeys: null },
						errors: [{ message: 'invalid cid: cid too short' }]
					};
				}
				return {
					data: {
						getStateByKeys: Object.fromEntries(v.keys.map((k: string) => [k, of[k] ?? null]))
					}
				};
			}
			case 'Contracts':
				return {
					data: {
						// a node answers null, not [], when there is none
						findContract: ((rows) => (rows.length ? rows : null))(
							contracts
								.filter((c) => (v.id ? c.id === v.id : c.code === v.code))
								.slice(v.offset, v.offset + v.limit)
						),
						localNodeInfo: { epoch: 7, last_processed_block: block }
					}
				};
			default:
				return {
					data: {
						simulateContractCalls: v.input.calls.map((_: unknown, i: number) => ({
							success: !rc.refuse,
							err_msg: rc.refuse,
							rc_used: rc.used[i] ?? 1000
						})),
						getAccountRC: { amount: rc.have }
					}
				};
		}
	});
});
afterEach(() => vi.unstubAllGlobals());

const leo = () => readMigration('LEO', 'leofinance');
const entry = '900|LeoFinance|3|1000|600|0|2|1|' + 'a'.repeat(64) + '|';
const claimed = () => Object.assign(state.list, { 'q|leo': '900', 'e|leo': entry, 'c|leo': 'tok' });

describe('readMigration', () => {
	it('walks a token without staking from the click to the pool', async () => {
		const at = async () => (await leo()).step;
		expect(await at()).toBe('request');
		state.list['q|leo'] = '900';
		expect(await at()).toBe('snapshot');
		state.list['e|leo'] = entry;
		expect(await at()).toBe('deploy_token');
		contracts = [{ id: 'tok', code: 'T', owner: 'hive:leofinance' }];
		expect(await leo()).toMatchObject({ step: 'start', token: 'tok' });
		claimed();
		state.tok = { mig: 'run', mig_cur: '3|250|zed|h' };
		expect(await leo()).toMatchObject({ step: 'token_batches', batch: 3 });
		state.tok = { mig: 'done' };
		expect(await at()).toBe('finalize');
		delete state.list['c|leo'];
		state.list['f|leo'] = 'tok';
		expect(await leo()).toMatchObject({ step: 'list_token', token: 'tok' });
		state.router['lst-pend-leo-tok'] = '1';
		expect(await at()).toBe('approval');
		state.router['lst-tok-leo'] = '1|tok|';
		expect(await at()).toBe('pool');
		files.pools = { leo: 'pool' };
		expect(await leo()).toMatchObject({ step: 'init_pool', pool: 'pool' });
		state.pool = { mv: '1' };
		expect(await at()).toBe('list_pool');
		state.router['lst-tok-leo'] = '1|tok|pool';
		expect(await leo()).toMatchObject({ step: 'done', pool: 'pool' });
	});

	it('puts the staking contract in between', async () => {
		const fix = () => readMigration('SWAP.FIX', 'fixture');
		Object.assign(state.list, {
			'q|swapfix': '900',
			'e|swapfix': expected.entry,
			'c|swapfix': 'tok'
		});
		state.tok = { mig: 'run', mig_cur: '0|0||h' };
		expect((await fix()).step).toBe('deploy_stake');
		contracts = [
			{ id: 'used', code: 'S', owner: 'hive:fixture' },
			{ id: 'other', code: 'S', owner: 'hive:somebody' },
			{ id: 'stk', code: 'S', owner: 'hive:fixture' }
		];
		state.used = { cfg: 'x' };
		expect(await fix()).toMatchObject({ step: 'attach_stake', stake: 'stk' });
		state.list['s|swapfix'] = 'stk';
		expect((await fix()).step).toBe('token_batches');
		state.tok = { mig: 'done' };
		state.stk = { cfg: 'x', mig: 'run', mig_cur: '1|60|0|s|x|h' };
		expect(await fix()).toMatchObject({ step: 'stake_batches', batch: 1 });
		state.list['sd|swapfix'] = '1';
		expect((await fix()).step).toBe('finalize');
	});

	it('says why somebody cannot go on', async () => {
		expect((await readMigration('LEO', 'mallory')).step).toBe('not_issuer');
		expect((await readMigration('NOPE', 'leofinance')).step).toBe('unknown');
		// SWAPFIX is another Hive Engine token than SWAP.FIX, with the same name here.
		expect((await readMigration('SWAPFIX', 'fixture')).step).toBe('unknown');
		// A blocked name nobody holds a reservation for, and wrapped coins.
		state.router['lst-block-pepe'] = '1';
		expect((await readMigration('PEPE', 'leofinance')).step).toBe('stays');
		expect((await readMigration('SWAP.BTC', 'leofinance')).step).toBe('stays');
		expect((await readMigration('MOTA.SWAP', 'leofinance')).step).toBe('stays');
		// LASSECASH came to Magi before: said before the first fee, on the DAO's list or not.
		state.router['asset-leo'] = state.router['asset-nope'] = '{"chain":"MAGI"}';
		expect((await leo()).step).toBe('taken');
		expect((await readMigration('NOPE', 'leofinance')).step).toBe('taken');
		delete state.router['asset-leo'];
		state.list.stop = '1';
		expect((await leo()).step).toBe('stopped');
		delete state.router['lst-open'];
		expect((await leo()).step).toBe('closed');
	});

	it('tells a large coin from its own listing', async () => {
		expect(await leo()).toMatchObject({ step: 'request', byApproval: false });
		state.router['lst-block-leo'] = '1';
		expect(await leo()).toMatchObject({ step: 'request', byApproval: true });
		// Once listed the name is registered, by this very token.
		Object.assign(state.router, { 'asset-leo': '{}', 'lst-tok-leo': '1|tok|pool' });
		expect((await leo()).step).toBe('done');
	});

	it('asks again once the request is a day old', async () => {
		Object.assign(state.list, { 'q|leo': '900', 'e|leo': entry });
		block = 900 + 28_800;
		expect((await leo()).step).toBe('deploy_token');
		block++;
		expect(await leo()).toMatchObject({ step: 'request', lapsed: true, entry: null });
	});

	it('does not offer a second deploy while one is on its way', async () => {
		Object.assign(state.list, { 'q|leo': '900', 'e|leo': entry });
		const tx = 'ab'.repeat(20);
		rememberDeploy('leo', 'token', tx, 1000);
		block = 1099;
		expect(await leo()).toMatchObject({ step: 'deploy_token', sent: true });
		contracts = [{ id: contractIdOf(tx), code: 'T', owner: 'hive:leofinance' }];
		expect(await leo()).toMatchObject({ step: 'start', token: contractIdOf(tx) });
		contracts = [];
		block = 1100; // it never came
		expect(await leo()).toMatchObject({ step: 'deploy_token', lost: true });
		expect((await leo()).sent).toBeUndefined();
	});

	it('finds the contract past the first hundred with this code', async () => {
		Object.assign(state.list, { 'q|leo': '900', 'e|leo': entry });
		contracts = Array.from({ length: 230 }, (_, i) => ({
			id: `c${i}`,
			code: 'T',
			owner: i === 220 ? 'hive:leofinance' : 'hive:somebody'
		}));
		expect(await leo()).toMatchObject({ step: 'start', token: 'c220' });
	});

	it('throws instead of guessing when the node does not answer', async () => {
		queryOnceMock.mockResolvedValue({ data: null });
		await expect(leo()).rejects.toThrow(/did not answer/);
	});
});

describe('what is signed', () => {
	const signed = vi.fn(async (..._: unknown[]) => ({ success: true, result: 'tx1' }));
	const wallet = { signAndBroadcastTx: signed } as never;
	const m = (step: string, more = {}) =>
		({
			step,
			name: 'leo',
			symbol: 'LEO',
			list: 'list',
			token: 'tok',
			pool: 'pool',
			...more
		}) as never;
	beforeEach(() => signed.mockClear());

	it('ties the pool to the token, HBD first or second', () => {
		expect(JSON.parse(callFor(m('init_pool'))!.payload)).toEqual({
			asset0: 'hbd',
			asset1: 'leo',
			asset1_mapping_contract: 'tok',
			fee_bps: 8,
			router_contract: 'router'
		});
		expect(JSON.parse(callFor(m('init_pool', { name: 'abc' }))!.payload)).toMatchObject({
			asset0: 'abc',
			asset1: 'hbd',
			asset0_mapping_contract: 'tok'
		});
	});

	it('cancels on the list before the claim, on the token after it, never once live', () => {
		expect(cancelCall(m('snapshot'))).toMatchObject({ contract: 'list', action: 'cancel' });
		expect(cancelCall(m('finalize'))).toMatchObject({
			contract: 'tok',
			action: 'cancel_migration'
		});
		for (const step of ['request', 'list_token', 'pool', 'done'])
			expect(cancelCall(m(step))).toBeNull();
	});

	it('signs nothing Magi would refuse, and nothing the RC do not reach for', async () => {
		const call = callFor(m('request'))!;
		rc.refuse = 'new migrations are stopped';
		await expect(send(wallet, 'leofinance', call)).rejects.toThrow('new migrations are stopped');
		rc = { used: [4000], have: 5200 };
		await expect(send(wallet, 'leofinance', call)).rejects.toThrow(/5,201 RC.*has 5,200/s);
		expect(signed).not.toHaveBeenCalled();
		rc.have = 5201;
		expect(await send(wallet, 'leofinance', call)).toBe('tx1');
	});

	it('sends as many batches as fit the RC, five at most, with the posting key', async () => {
		const list = { hashes: [], payloads: Array.from({ length: 9 }, (_, i) => `p${i}`) };
		const sent = () =>
			(
				signed.mock.lastCall![0] as Array<
					[string, { json: string; required_posting_auths: string[] }]
				>
			).map((o) => JSON.parse(o[1].json).payload);
		rc = { used: [100, 100, 100, 100, 100], have: 1e6 };
		await sendBatches(wallet, 'leofinance', m('token_batches', { batch: 2 }), list);
		expect(sent()).toEqual(['p2', 'p3', 'p4', 'p5', 'p6']);
		expect(signed.mock.lastCall![1]).toBe('posting');
		rc.have = 300; // 131 each
		await sendBatches(wallet, 'leofinance', m('token_batches', { batch: 7 }), list);
		expect(sent()).toEqual(['p7', 'p8']);
		rc.have = 130;
		await expect(
			sendBatches(wallet, 'leofinance', m('token_batches', { batch: 0 }), list)
		).rejects.toThrow(/needs 131 RC/);
	});

	it('leaves half of the slot to others, and always sends one', async () => {
		const list = { hashes: [], payloads: Array.from({ length: 9 }, (_, i) => `p${i}`) };
		const sent = async (...used: number[]) => {
			rc = { used, have: 1e6 };
			await sendBatches(wallet, 'leofinance', m('stake_batches', { batch: 0, stake: 'stk' }), list);
			return (signed.mock.lastCall![0] as unknown[]).length;
		};
		expect(await sent(2650, 2650, 2650, 2650, 2650)).toBe(2);
		expect(await sent(2500, 2500, 2500, 2500, 2500)).toBe(3);
		expect(await sent(6573, 6573, 6573)).toBe(1); // the dearest batch of 408 real tokens
		expect(await sent(9000, 10)).toBe(1);
	});

	it('deploys with the fee behind it, and only with proofs of this election', async () => {
		await deploy(wallet, 'leofinance', m('deploy_token'));
		const [[, create], transfer] = signed.mock.lastCall![0] as [
			[string, { json: string }],
			unknown
		];
		expect(JSON.parse(create.json)).toMatchObject({
			net_id: 'vsc-mainnet',
			owner: 'leofinance',
			code: 'T',
			storage_proof: 'pt',
			runtime: 'go'
		});
		expect(transfer).toEqual([
			'transfer',
			{ from: 'leofinance', to: 'vsc.gateway', amount: '10.000 HBD', memo: '' }
		]);
		expect(saved.get('he-migrate:vsc-mainnet:leo:token')).toBe('{"tx":"tx1","block":1000}');
		signed.mockClear();
		files.builds.epoch = 6;
		await expect(deploy(wallet, 'leofinance', m('deploy_token'))).rejects.toThrow(
			/changed its witnesses/
		);
		expect(signed).not.toHaveBeenCalled();
		files.builds.epoch = 7;
	});
});
