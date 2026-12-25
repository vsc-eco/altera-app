/**
 * The page reads from the chain where a migration stands. Each row here is a
 * chain state and the one step it must lead to, plus what that step signs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from './fixture/expected.json';

const queryOnceMock = vi.fn();
vi.mock('$lib/queryOnce', () => ({ queryOnce: (...a: unknown[]) => queryOnceMock(...a) }));
const hive = vi.hoisted(() => ({
	/** Transactions of leofinance as Hive's history has them, the oldest first. */
	history: [] as unknown[],
	down: false,
	mana: 1e15,
	hbd: '20.000 HBD'
}));
vi.mock('$lib/magiTransactions/dhive', () => ({
	DHive: {
		database: {
			getAccounts: async () => [{ hbd_balance: hive.hbd, balance: '5.000 HIVE' }],
			getDynamicGlobalProperties: async () => ({
				head_block_number: block,
				total_vesting_shares: '330000000000.000000 VESTS',
				total_vesting_fund_hive: '200000000.000 HIVE'
			})
		},
		call: async (api: string, method: string) => {
			if (hive.down) throw new Error('fetch failed');
			if (api === 'condenser_api') return hive.history;
			const curve = { price_curve_params: { coeff_a: '1', coeff_b: '1', shift: 0 } };
			const both = <T>(x: T) => ({ resource_history_bytes: x, resource_execution_time: x });
			if (method === 'get_resource_params')
				return {
					resource_names: ['resource_history_bytes', 'resource_execution_time'],
					resource_params: both(curve)
				};
			if (method === 'get_rc_stats') return { rc_stats: { share: [5000, 5000] } };
			if (method === 'get_resource_pool') return { resource_pool: both({ pool: '1000' }) };
			return {
				rc_accounts: [
					{ max_rc: String(1e15), rc_manabar: { current_mana: hive.mana, last_update_time: 2e9 } }
				]
			};
		}
	}
}));
const magi = vi.hoisted(() => ({ rc: 0, hbd: 0 }));
vi.mock('$lib/vscQuery', () => ({
	vscQuery: async (query: string) =>
		query.includes('localNodeInfo')
			? { localNodeInfo: { last_processed_block: block } }
			: { getAccountRC: { amount: magi.rc }, getAccountBalance: { hbd: magi.hbd } }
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
const { callFor, cancelCall, deploy, rcLeft, send, sendBatches } = await import('./calls');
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
	Object.assign(hive, { history: [], down: false, mana: 1e15, hbd: '20.000 HBD' });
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
						getAccountRC: { amount: rc.have },
						localNodeInfo: { last_processed_block: block }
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
		expect(await leo()).toMatchObject({ step: 'deploy_token', failed: 'never' });
		expect((await leo()).sent).toBeUndefined();
	});

	const paid = (tx: string, at: number, more = {}, by = 'leofinance') => [
		hive.history.length,
		{
			trx_id: tx,
			block: at,
			op: [
				'custom_json',
				{
					id: 'vsc.create_contract',
					required_auths: [by],
					json: JSON.stringify({ code: 'T', net_id: 'vsc-mainnet', owner: 'leofinance', ...more })
				}
			]
		}
	];

	it('sees a deploy that another browser paid for, and what became of it', async () => {
		Object.assign(state.list, { 'q|leo': '900', 'e|leo': entry });
		const tx = 'cd'.repeat(20);
		hive.history = [
			paid('01'.repeat(20), 990, { code: 'S' }), // the staking build
			paid('02'.repeat(20), 991, { net_id: 'vsc-testnet' }),
			paid(tx, 999)
		];
		expect(await leo()).toMatchObject({ step: 'deploy_token', sent: true });
		contracts = [{ id: contractIdOf(tx), code: 'T', owner: 'hive:leofinance' }];
		expect(await leo()).toMatchObject({ step: 'start', token: contractIdOf(tx) });
		// Its block is done, and there is no contract: Magi said no and keeps the fee as balance.
		contracts = [];
		block = 1002;
		expect(await leo()).toMatchObject({ step: 'deploy_token', failed: 'refused' });
		// One of last week says nothing about today's click.
		hive.history = [paid(tx, 10)];
		block = 29_000;
		state.list['q|leo'] = '28000';
		expect((await leo()).failed).toBeUndefined();
	});

	it('does not offer a deploy while Hive cannot be asked about an earlier one', async () => {
		Object.assign(state.list, { 'q|leo': '900', 'e|leo': entry });
		hive.down = true;
		await expect(leo()).rejects.toThrow('fetch failed');
	});

	it('says so while the files of a deploy are renewed', async () => {
		Object.assign(state.list, { 'q|leo': '900', 'e|leo': entry });
		files.builds.epoch = 6;
		expect(await leo()).toMatchObject({ step: 'deploy_token', renewing: true });
		files.builds.epoch = 7;
		expect((await leo()).renewing).toBe(false);
	});

	it('knows a request that the two machines answered differently', async () => {
		state.list['v|leo'] = '900';
		expect(await leo()).toMatchObject({ step: 'request', voided: true });
	});

	it('carries the reason of a no, until it is asked again', async () => {
		state.list['f|leo'] = 'tok';
		state.router['lst-no-leo-tok'] = 'No website.';
		expect(await leo()).toMatchObject({ step: 'declined', why: 'No website.', token: 'tok' });
		delete state.router['lst-no-leo-tok'];
		expect((await leo()).step).toBe('list_token');
	});

	it('lets a helper send batches, and nothing else', async () => {
		const bob = () => readMigration('LEO', 'bob');
		claimed();
		state.tok = { mig: 'run', mig_cur: '3|250|zed|h' };
		expect(await bob()).toMatchObject({ step: 'token_batches', batch: 3, helper: true });
		state.tok = { mig: 'done' };
		expect(await bob()).toMatchObject({ step: 'not_issuer', allIn: true });
		// Staked balances are to follow, once the issuer has made their contract.
		state.list['e|leo'] = entry + '518400/3/1/172800/6/1/' + 'b'.repeat(64);
		expect(await bob()).toMatchObject({ step: 'not_issuer', allIn: false });
		state.list['e|leo'] = entry;
		delete state.list['c|leo'];
		state.list['f|leo'] = 'tok';
		expect((await bob()).step).toBe('not_issuer');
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

	it('knows what the steps that are left use, the balances only while they are not in', () => {
		const entry = { holders: 200, stake: { lines: 100 } };
		expect(rcLeft(m('start', { entry } as never))).toBe(300 * 27 + 4500);
		expect(rcLeft(m('stake_batches', { entry } as never))).toBe(100 * 27 + 4500);
		expect(rcLeft(m('finalize', { entry } as never))).toBe(0);
		expect(rcLeft(m('request'))).toBe(0);
	});

	it('signs nothing Magi would refuse, and nothing the RC do not reach for', async () => {
		const call = callFor(m('request'))!;
		rc.refuse = 'new migrations are stopped';
		await expect(send(wallet, 'leofinance', call)).rejects.toMatchObject({
			title: 'New migrations are stopped for now.'
		});
		// 4,000 and the margin, and the 100 that Magi takes aside.
		rc = { used: [4000], have: 5300 };
		await expect(send(wallet, 'leofinance', call)).rejects.toMatchObject({
			message: expect.stringMatching(/5,301 RC, and you have 5,300/),
			fix: { kind: 'topUp', hbd: 1 }
		});
		await expect(send(wallet, 'leofinance', call, 9500)).rejects.toMatchObject({
			message: expect.stringContaining('5 HBD more on Magi are enough for all that is left here'),
			fix: { kind: 'topUp', hbd: 5 }
		});
		expect(signed).not.toHaveBeenCalled();
		rc.have = 5301;
		expect(await send(wallet, 'leofinance', call)).toBe('tx1');
	});

	it('signs nothing from the state of a node that is behind', async () => {
		const at = block;
		queryOnceMock.mockResolvedValueOnce({
			data: {
				simulateContractCalls: [{ success: true, rc_used: 100 }],
				getAccountRC: { amount: 1e6 },
				localNodeInfo: { last_processed_block: at - 200 }
			}
		});
		await expect(send(wallet, 'leofinance', callFor(m('request'))!)).rejects.toMatchObject({
			title: expect.stringContaining('10 minutes behind'),
			fix: { kind: 'open', href: '/preferences' }
		});
		expect(signed).not.toHaveBeenCalled();
	});

	it('says what Hive has no room for before the wallet opens', async () => {
		hive.mana = 0;
		await expect(send(wallet, 'leofinance', callFor(m('request'))!)).rejects.toMatchObject({
			title: expect.stringContaining('Hive has no room'),
			fix: { kind: 'again' }
		});
		expect(signed).not.toHaveBeenCalled();
		hive.down = true; // Hive decides then
		expect(await send(wallet, 'leofinance', callFor(m('request'))!)).toBe('tx1');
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
		rc.have = 400; // 131 each, and 100 aside
		await sendBatches(wallet, 'leofinance', m('token_batches', { batch: 7 }), list);
		expect(sent()).toEqual(['p7', 'p8']);
		rc.have = 230;
		await expect(
			sendBatches(wallet, 'leofinance', m('token_batches', { batch: 0 }), list)
		).rejects.toMatchObject({
			message: expect.stringContaining('needs 231 RC'),
			fix: { kind: 'topUp', hbd: 1 } // and that is enough for the nine
		});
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
		await expect(deploy(wallet, 'leofinance', m('deploy_token'))).rejects.toMatchObject({
			title: 'Magi just changed its witnesses.',
			fix: { kind: 'again' }
		});
		expect(signed).not.toHaveBeenCalled();
		files.builds.epoch = 7;
	});

	it('finds a deploy that Hive took although the wallet said it failed', async () => {
		vi.useFakeTimers();
		const unsure = 'There was an error broadcasting this transaction, please try again.';
		const go = () => deploy(wallet, 'leofinance', m('deploy_token'));
		const past = (p: Promise<void>) => {
			const out = p.then(
				() => 'done',
				(err) => err
			);
			return vi.advanceTimersByTimeAsync(20_000).then(() => out);
		};
		signed.mockResolvedValueOnce({ success: false, error: unsure } as never);
		expect(await past(go())).toMatchObject({ unsure: true });
		expect(saved.size).toBe(0);
		signed.mockResolvedValueOnce({ success: false, error: unsure } as never);
		hive.history = [
			[
				0,
				{
					trx_id: 'took',
					block: 1001,
					op: [
						'custom_json',
						{
							id: 'vsc.create_contract',
							required_auths: ['leofinance'],
							json: '{"code":"T","net_id":"vsc-mainnet","owner":"leofinance"}'
						}
					]
				}
			]
		];
		expect(await past(go())).toBe('done');
		expect(saved.get('he-migrate:vsc-mainnet:leo:token')).toBe('{"tx":"took","block":1000}');
		// A plain no is a no: Hive is not asked, and nothing is waited for.
		signed.mockResolvedValueOnce({
			success: false,
			error: 'Request was canceled by the user.'
		} as never);
		await expect(go()).rejects.toMatchObject({ unsure: false });
		vi.useRealTimers();
	});
});
