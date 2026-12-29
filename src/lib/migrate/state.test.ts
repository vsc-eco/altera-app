/**
 * The page reads from the chain where a migration stands. Each row here is a
 * chain state and the one step it must lead to, plus what that step signs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
	paid: { block: 0, deploys: {} as Record<string, number> }
}));
vi.mock('./files', () => ({
	fetchBuilds: async () => files.builds,
	fetchPaid: async () => files.paid
}));

const { deployed, movable, readMigration, rememberDeploy, unused } = await import('./state');
const { askToMake, askToMove, deployBuild, send } = await import('./calls');
const { contractIdOf } = await import('./contractId');

type Rows = Record<string, string>;
let state: Record<string, Rows>;
let contracts: Array<{ id: string; code: string; owner: string }>;
let block: number;
let rc: { used: number[]; have: number; refuse?: string };
const saved = new Map<string, string>();

beforeEach(() => {
	block = 1000;
	contracts = [];
	files.paid = { block: 0, deploys: {} };
	rc = { used: [], have: 1e9 };
	Object.assign(hive, { history: [], down: false, mana: 1e15, hbd: '20.000 HBD' });
	saved.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => saved.get(k) ?? null,
		setItem: (k: string, v: string) => saved.set(k, v)
	});
	state = {
		router: { 'lst-open': '1', 'lst-he': 'list' },
		list: { mv: 'mover', 'r|leo': 'leofinance', 'r|swapfix': 'fixture|SWAP.FIX' }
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
const entry =
	'900|LeoFinance|3|1000|600|9|200|2|' +
	'a'.repeat(64) +
	'|518400/3/1/172800/200/4/' +
	'b'.repeat(64);
const claimed = () => Object.assign(state.list, { 'q|leo': '900', 'e|leo': entry, 'c|leo': 'tok' });

describe('movable', () => {
	it('is what the contract lets this account sign, and says what is finished', async () => {
		Object.assign(state.list, {
			'r|half': 'leofinance',
			'q|half': '900',
			'r|done': 'leofinance',
			'c|done': 'tok',
			'r|listed': 'leofinance',
			'c|listed': 'tok2',
			'r|taken': 'leofinance',
			'r|sold': 'somebody',
			'r|ab': 'leofinance|A.B'
		});
		Object.assign(state.router, {
			'lst-tok-done': '1|tok|pool',
			'lst-tok-listed': '1|tok2|',
			'asset-done': 'tok',
			'asset-listed': 'tok2',
			'asset-taken': 'other'
		});
		const asked = ['LEO', 'HALF', 'DONE', 'LISTED', 'TAKEN', 'SOLD', 'A.B', 'AB', 'NEWER'];
		expect(await movable(asked, 'leofinance')).toEqual({
			LEO: { begun: false, done: false },
			HALF: { begun: true, done: false },
			DONE: { begun: true, done: true },
			LISTED: { begun: true, done: false },
			'A.B': { begun: false, done: false }
		});
		expect(await movable(asked, 'nobody')).toEqual({});
	});

	it('asks for no more keys at once than a node answers', async () => {
		const many = Array.from({ length: 70 }, (_, i) => `T${i}`);
		for (const t of many) state.list[`r|${t.toLowerCase()}`] = 'leofinance';
		expect(Object.keys((await movable(many, 'leofinance'))!)).toHaveLength(70);
		const keys = queryOnceMock.mock.calls.map(([, { variables: v }]) => v.keys.length);
		expect(Math.max(...keys)).toBeLessThanOrEqual(100);
	});

	it('is nothing before moving is open', async () => {
		delete state.router['lst-open'];
		expect(await movable(['LEO'], 'leofinance')).toBeNull();
	});
});

describe('readMigration', () => {
	it('walks a token from the click to the pool', async () => {
		const at = async () => (await leo()).step;
		expect(await leo()).toMatchObject({ step: 'request', mover: 'mover', issuer: 'leofinance' });
		state.list['q|leo'] = '900';
		expect(await leo()).toMatchObject({ step: 'snapshot', block: 900 });
		state.list['e|leo'] = entry;
		expect(await at()).toBe('contracts');
		claimed();
		state.tok = { mig: 'run', mig_cur: '1|100|zed|h' };
		expect(await leo()).toMatchObject({ step: 'copying', batch: 1, batches: 6 });
		state.list['s|leo'] = 'stk';
		state.tok = { mig: 'done' };
		state.stk = { mig: 'run', mig_cur: '3|180|0|s|x|h' };
		expect(await leo()).toMatchObject({ step: 'copying', batch: 5, batches: 6 });
		state.stk = { mig: 'done' };
		expect(await leo()).toMatchObject({ step: 'copying', batch: 6, batches: 6 });
		delete state.list['c|leo'];
		state.list['f|leo'] = 'tok';
		expect(await leo()).toMatchObject({ step: 'list_token', token: 'tok' });
		state.router['lst-pend-leo-tok'] = '1';
		expect(await at()).toBe('approval');
		state.router['lst-tok-leo'] = '1|tok|';
		expect(await at()).toBe('pool');
		state.router['lst-tok-leo'] = '1|tok|pool';
		expect(await at()).toBe('done');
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
		delete state.list.mv;
		expect((await leo()).step).toBe('closed'); // nobody would carry it out
		state.list.mv = 'mover';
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
		expect((await leo()).step).toBe('contracts');
		block++;
		expect(await leo()).toMatchObject({ step: 'request', lapsed: true });
		// Once claimed it goes on, however long that takes.
		claimed();
		state.tok = { mig: 'run' };
		expect((await leo()).step).toBe('copying');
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

	it('throws instead of guessing when the node does not answer', async () => {
		queryOnceMock.mockResolvedValue({ data: null });
		await expect(leo()).rejects.toThrow(/did not answer/);
	});
});

describe('contracts that are paid and not used', () => {
	const row = (block: number, to = 'mover', memo = 'Move leo to Magi') => [
		hive.history.length,
		{ trx_id: `t${block}`, block, op: ['transfer', { from: 'leofinance', to, memo }] }
	];
	const free = async () => unused('leofinance', await leo());

	it('are what the mover has counted, and unknown while a payment is newer than that', async () => {
		expect(await free()).toBe(0);
		files.paid = { block: 950, deploys: { leo: 2, fun: 1 } };
		hive.history = [row(940), row(960, 'bob'), row(961, 'mover', 'Move fun to Magi')];
		expect(await free()).toBe(2);
		hive.history.push(row(951));
		expect(await free()).toBeNull();
		files.paid.block = 951;
		expect(await free()).toBe(2);
	});

	it('are not guessed when Hive does not answer', async () => {
		hive.down = true;
		await expect(free()).rejects.toThrow('fetch failed');
	});
});

/** A contract that an account makes itself, for a new token or its staking. */
describe('a deploy', () => {
	const mine = () => deployed('leo', 'token', 'hive:leofinance', block);

	it('does not offer a second deploy while one is on its way', async () => {
		const tx = 'ab'.repeat(20);
		rememberDeploy('leo', 'token', tx, 1000);
		block = 1099;
		expect(await mine()).toMatchObject({ sent: true });
		contracts = [{ id: contractIdOf(tx), code: 'T', owner: 'hive:leofinance' }];
		expect(await mine()).toMatchObject({ id: contractIdOf(tx) });
		contracts = [];
		block = 1100; // it never came
		expect(await mine()).toMatchObject({ failed: 'never' });
		expect((await mine()).sent).toBeUndefined();
	});

	it('a browser that blocks its storage: the page reads the chain without it', async () => {
		vi.stubGlobal('localStorage', {
			getItem: () => {
				throw new DOMException('blocked', 'SecurityError');
			},
			setItem: () => {
				throw new DOMException('blocked', 'SecurityError');
			}
		});
		rememberDeploy('leo', 'token', 'x', 1000);
		const { deployed } = await import('./state');
		expect(await deployed('leo', 'token', 'hive:leofinance', 1000)).toEqual({ renewing: false });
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
		const tx = 'cd'.repeat(20);
		hive.history = [
			paid('01'.repeat(20), 990, { code: 'S' }), // the staking build
			paid('02'.repeat(20), 991, { net_id: 'vsc-testnet' }),
			paid(tx, 999)
		];
		expect(await mine()).toMatchObject({ sent: true });
		contracts = [{ id: contractIdOf(tx), code: 'T', owner: 'hive:leofinance' }];
		expect(await mine()).toMatchObject({ id: contractIdOf(tx) });
		// Its block is done, and there is no contract: Magi said no and keeps the fee as balance.
		contracts = [];
		block = 1002;
		expect(await mine()).toMatchObject({ failed: 'refused' });
		// One of last week says nothing about today's click.
		hive.history = [paid(tx, 10)];
		block = 29_000;
		expect((await mine()).failed).toBeUndefined();
	});

	it('does not offer a deploy while Hive cannot be asked about an earlier one', async () => {
		hive.down = true;
		await expect(mine()).rejects.toThrow('fetch failed');
	});

	it('says so while the files of a deploy are renewed', async () => {
		files.builds.epoch = 6;
		expect(await mine()).toMatchObject({ renewing: true });
		files.builds.epoch = 7;
		expect((await mine()).renewing).toBe(false);
	});

	it('is found past the first hundred with this code', async () => {
		contracts = Array.from({ length: 230 }, (_, i) => ({
			id: `c${i}`,
			code: 'T',
			owner: i === 220 ? 'hive:leofinance' : 'hive:somebody'
		}));
		expect(await mine()).toMatchObject({ id: 'c220' });
	});
});

describe('what is signed', () => {
	const signed = vi.fn(async (..._: unknown[]) => ({ success: true, result: 'tx1' }));
	const wallet = { signAndBroadcastTx: signed } as never;
	const m = (more = {}) =>
		({
			step: 'request',
			name: 'leo',
			symbol: 'LEO',
			list: 'list',
			mover: 'mover',
			...more
		}) as never;
	const call = { contract: 'list', action: 'request_migration', payload: 'leo' };
	const ops = () =>
		signed.mock.lastCall![0] as Array<[string, Record<string, string> & { json: string }]>;
	const unsure = 'There was an error broadcasting this transaction, please try again.';
	/** Runs past the wait for Hive's history. */
	const past = (p: Promise<unknown>) => {
		const out = p.catch((err) => err);
		return vi.advanceTimersByTimeAsync(20_000).then(() => out);
	};
	beforeEach(() => signed.mockClear());
	afterEach(() => vi.useRealTimers());

	it('moves a token with one signature: the request, its rewards and the payment', async () => {
		expect(await askToMove(wallet, 'leofinance', m(), 'leo:leo:4000:1', 2)).toBe('tx1');
		expect(signed).toHaveBeenCalledTimes(1);
		const [[name, ask], pay, ...more] = ops();
		expect([name, ask.id, more]).toEqual(['custom_json', 'vsc.call', []]);
		expect(JSON.parse(ask.json)).toMatchObject({
			contract_id: 'list',
			action: 'request_migration',
			payload: 'leo|leo:leo:4000:1'
		});
		expect(pay).toEqual([
			'transfer',
			{ from: 'leofinance', to: 'mover', amount: '20.000 HBD', memo: 'Move leo to Magi' }
		]);
		expect(signed.mock.lastCall![1]).toBe('active');
	});

	it('takes only what is not paid yet', async () => {
		await askToMove(wallet, 'leofinance', m(), '', 1);
		expect(ops()[1][1].amount).toBe('10.000 HBD');
		await askToMove(wallet, 'leofinance', m(), '', 0);
		expect(ops()).toHaveLength(1);
		expect(JSON.parse(ops()[0][1].json).payload).toBe('leo');
	});

	it('takes a new logo along, behind the payment', async () => {
		const logo = 'data:image/png;base64,QUJD';
		await askToMove(wallet, 'leofinance', m(), '', 1, logo);
		expect(ops().map(([kind, o]) => o.id ?? kind)).toEqual([
			'vsc.call',
			'transfer',
			'magi.token_logo'
		]);
		expect(JSON.parse(ops()[2][1].json)).toMatchObject({ token: 'leo', image: 'QUJD' });
		await askToMove(wallet, 'leofinance', m(), '', 0, logo);
		expect(ops().map(([, o]) => o.id)).toEqual(['vsc.call', 'magi.token_logo']);
	});

	it('asks for no payment that the wallet cannot make, or for a request Magi refuses', async () => {
		hive.hbd = '19.999 HBD';
		await expect(askToMove(wallet, 'leofinance', m(), '', 2)).rejects.toMatchObject({
			title: expect.stringContaining('The fee for the two contracts is 20.000')
		});
		hive.hbd = '20.000 HBD';
		rc.refuse = 'new migrations are stopped';
		await expect(askToMove(wallet, 'leofinance', m(), '', 2)).rejects.toMatchObject({
			title: 'New migrations are stopped for now.'
		});
		expect(signed).not.toHaveBeenCalled();
	});

	it('finds a payment that Hive took although the wallet said it failed', async () => {
		vi.useFakeTimers();
		const go = () => askToMove(wallet, 'leofinance', m(), '', 2);
		signed.mockResolvedValueOnce({ success: false, error: unsure } as never);
		expect(await past(go())).toMatchObject({ unsure: true });
		signed.mockResolvedValueOnce({ success: false, error: unsure } as never);
		const row = (trx_id: string, at: number) => [
			0,
			{ trx_id, block: at, op: ['transfer', { to: 'mover', memo: 'Move leo to Magi' }] }
		];
		hive.history = [row('older', 400), row('took', 1001)];
		expect(await past(go())).toBe('took');
		hive.history.pop(); // an old payment is no answer
		signed.mockResolvedValueOnce({ success: false, error: unsure } as never);
		expect(await past(go())).toMatchObject({ unsure: true });
	});

	it('asks for a new token and pays for all of it in one signature', async () => {
		hive.hbd = '30.000 HBD';
		const order = { name: 'mycoin', ask: 'hive:leofinance:3:9:0:28:4:My "coin"' };
		await askToMake(wallet, 'leofinance', order, 30_000, 'mover', 'data:image/png;base64,QUJD');
		const [[, asks], [kind, pays], [, picture]] = ops();
		expect(JSON.parse(asks.json)).toMatchObject({ contract_id: 'router', action: 'list_token' });
		expect(JSON.parse(JSON.parse(asks.json).payload)).toEqual({
			name: 'mycoin',
			contract: order.ask
		});
		expect([kind, pays]).toEqual([
			'transfer',
			{
				from: 'leofinance',
				to: 'mover',
				amount: '30.000 HBD',
				memo: 'New token mycoin hive:leofinance:3:9:0:28:4:My "coin"'
			}
		]);
		expect(asks.required_auths).toEqual(['leofinance']);
		expect(JSON.parse(picture.json)).toMatchObject({
			token: 'mycoin',
			ask: order.ask,
			image: 'QUJD'
		});
		await askToMake(wallet, 'leofinance', order, 20_000, 'mover');
		expect(ops()).toHaveLength(2);
		// A wallet that is unsure: Hive has the payment, and it is not asked for twice.
		signed.mockResolvedValueOnce({ success: false, error: 'Timed out' } as never);
		hive.history = [
			[0, { trx_id: 'took', block: 1001, op: ['transfer', { to: 'mover', memo: pays.memo }] }]
		];
		vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1000 });
		const tx = askToMake(wallet, 'leofinance', order, 30_000, 'mover');
		tx.catch(() => {});
		await vi.advanceTimersByTimeAsync(20_000);
		vi.useRealTimers();
		expect(await tx).toBe('took');
	});

	it('signs nothing the RC do not reach for', async () => {
		// 4,000 and the margin, and the 100 that Magi takes aside.
		rc = { used: [4000], have: 5300 };
		await expect(send(wallet, 'leofinance', call)).rejects.toMatchObject({
			message: expect.stringMatching(/5,301 RC, and you have 5,300/),
			fix: { kind: 'topUp', hbd: 1 }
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
		await expect(send(wallet, 'leofinance', call)).rejects.toMatchObject({
			title: expect.stringContaining('10 minutes behind'),
			fix: { kind: 'open', href: '/preferences' }
		});
		expect(signed).not.toHaveBeenCalled();
	});

	it('says what Hive has no room for before the wallet opens', async () => {
		hive.mana = 0;
		await expect(send(wallet, 'leofinance', call)).rejects.toMatchObject({
			title: expect.stringContaining('Hive has no room'),
			fix: { kind: 'again' }
		});
		expect(signed).not.toHaveBeenCalled();
		hive.down = true; // Hive decides then
		expect(await send(wallet, 'leofinance', call)).toBe('tx1');
	});

	const deploy = () =>
		deployBuild(wallet, 'leofinance', 'token', 'leo', { name: 'LEO', description: '' });

	it('deploys with the fee behind it, and only with proofs of this election', async () => {
		await deploy();
		const [[, create], transfer] = ops();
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
		await expect(deploy()).rejects.toMatchObject({
			title: 'Magi just changed its witnesses.',
			fix: { kind: 'again' }
		});
		expect(signed).not.toHaveBeenCalled();
		files.builds.epoch = 7;
	});

	it('finds a deploy that Hive took although the wallet said it failed', async () => {
		vi.useFakeTimers();
		signed.mockResolvedValueOnce({ success: false, error: unsure } as never);
		expect(await past(deploy())).toMatchObject({ unsure: true });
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
		expect(await past(deploy())).toBeUndefined();
		expect(saved.get('he-migrate:vsc-mainnet:leo:token')).toBe('{"tx":"took","block":1000}');
		// A plain no is a no: Hive is not asked, and nothing is waited for.
		signed.mockResolvedValueOnce({
			success: false,
			error: 'Request was canceled by the user.'
		} as never);
		await expect(deploy()).rejects.toMatchObject({ unsure: false });
	});
});
