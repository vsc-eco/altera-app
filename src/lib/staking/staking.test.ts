import { beforeEach, describe, expect, it, vi } from 'vitest';

const chain = vi.hoisted(() => ({
	state: {} as Record<string, Record<string, string | undefined>>,
	code: {} as Record<
		string,
		Array<{ code: string; runtime: string; creation_height: number; activation_height: number }>
	>,
	rows: {} as Record<string, unknown[]>,
	asked: [] as Array<{ view: string; where: unknown; offset: number }>
}));
vi.mock('$houdini', () => ({ GetStateByKeysStore: class {} }));
vi.mock('$lib/queryOnce', () => ({ queryOnce: vi.fn() }));
// Not through Houdini: it would give every version the code of the last one.
vi.mock('$lib/vscQuery', () => ({
	vscQuery: async (q: string, v: { id: string }) => {
		expect(q).toContain('historical: true');
		return { findContract: chain.code[v.id] ?? null };
	}
}));
vi.mock('$lib/migrate/files', () => ({ filesOpen: () => true }));
vi.mock('$lib/migrate/state', () => ({
	readState: async (c: string, keys: string[]) =>
		Object.fromEntries(keys.map((k) => [k, chain.state[c]?.[k]]))
}));
vi.mock('$lib/indexer/query', () => ({
	hasuraQueryRaw: async (q: string, v: { where: unknown; offset: number }) => {
		const view = /\{\s*(\w+)\(/.exec(q)![1];
		chain.asked.push({ view, where: v.where, offset: v.offset });
		const by = /distinct_on: \[([^\]]+)\]/.exec(q)?.[1].split(/,\s*/);
		const seen = new Set<string>();
		const all = (chain.rows[view] as Array<Record<string, unknown>> | undefined)?.filter((r) => {
			const k = by?.map((c) => r[c]).join();
			return k === undefined || (!seen.has(k) && seen.add(k));
		});
		return all
			? { data: { [view]: all.slice(v.offset, v.offset + 100) }, errors: null }
			: { data: null, errors: [{ message: 'no such view' }] };
	}
}));
vi.mock('../../client', () => ({ DEX_ROUTER_CONTRACT_ID: 'router' }));

import {
	claimCalls,
	duration,
	fetchStake,
	fetchStakedIn,
	fetchStaking,
	enableDelegationCalls,
	openCall,
	parseStake,
	stakeCalls,
	stakeLabel,
	totalStaked,
	toUnits
} from './staking';

const go = (code: string, creation_height: number, activation_height = creation_height) => ({
	code,
	runtime: 'go',
	creation_height,
	activation_height
});
const row = (contract_id: string, token: string, init_block = 5) => ({
	contract_id,
	token_contract_id: token,
	cooldown: '2419200',
	installments: 4,
	init_block
});

beforeEach(() => {
	chain.state = { router: { 'lst-he': 'list' }, list: { 'b|stake|go:good': '1' } };
	chain.code = {};
	chain.rows = {};
	chain.asked = [];
});

describe('which contract is a token’s staking', () => {
	it('takes the oldest that ran approved code from its first block', async () => {
		chain.rows.magi_token_staking = [
			row('fake', 'T'),
			row('turned', 'T'),
			row('real', 'T'),
			row('later', 'T')
		];
		chain.code = {
			fake: [go('evil', 1)],
			// deployed with other code, put on the approved one since: its rows can say anything
			turned: [go('good', 9), go('evil', 2)],
			real: [go('good', 3)],
			later: [go('good', 4)]
		};
		expect(await fetchStaking(['T'])).toEqual({
			T: {
				contract: 'real',
				token: 'T',
				cooldown: 2419200,
				installments: 4,
				delegation: false,
				undelegation: 0,
				otherCode: false
			}
		});
	});
	it('says when its owner ran or queued other code', async () => {
		chain.rows.magi_token_staking = [row('real', 'T')];
		chain.code = { real: [go('evil', 9), go('good', 3)] };
		expect((await fetchStaking(['T'])).T.otherCode).toBe(true);
	});
	it('does not believe what a contract says once it runs other code', async () => {
		// The approved build, given other code later: that code names a token it has nothing to do with.
		chain.rows.magi_token_staking = [row('turncoat', 'T', 70), row('real', 'T', 80)];
		chain.code = {
			turncoat: [go('evil', 20, 60), go('good', 3)],
			real: [go('good', 75)]
		};
		expect((await fetchStaking(['T'])).T).toMatchObject({ contract: 'real', otherCode: false });
		chain.rows.magi_token_staking = [row('turncoat', 'T', 60)];
		expect(await fetchStaking(['T'])).toEqual({});
		// Said while the other code was only waiting, so it is true.
		chain.rows.magi_token_staking = [row('turncoat', 'T', 59)];
		expect((await fetchStaking(['T'])).T).toMatchObject({ contract: 'turncoat', otherCode: true });
	});
	it('cannot be flooded by one contract', async () => {
		chain.rows.magi_token_staking = [
			...Array.from({ length: 6000 }, (_, i) => row('fake', 'T', i)),
			row('real', 'T', 7000)
		];
		chain.rows.magi_token_stake_rows = [
			...Array.from({ length: 6000 }, (_, i) => ({ contract_id: 'fake', line: `u|alice|${i}` })),
			{ contract_id: 'real', line: 's|alice' }
		];
		chain.code = { fake: [go('evil', 1)], real: [go('good', 3)] };
		expect((await fetchStaking(['T'])).T?.contract).toBe('real');
		expect((await fetchStakedIn('hive:alice')).T?.contract).toBe('real');
	});
	it('knows none without a list contract, or for a contract the node does not know', async () => {
		chain.rows.magi_token_staking = [row('real', 'T')];
		expect(await fetchStaking(['T'])).toEqual({});
		chain.code = { real: [go('good', 3)] };
		chain.state.router = {};
		expect(await fetchStaking(['T'])).toEqual({});
		expect(await fetchStaking([])).toEqual({});
	});
	it('does not take a silent indexer for "no staking"', async () => {
		await expect(fetchStaking(['T'])).rejects.toThrow('The indexer did not answer.');
	});
	it('finds what an account has staked, by the name the contract uses', async () => {
		chain.rows.magi_token_stake_rows = [{ contract_id: 'real', line: 's|alice' }];
		chain.rows.magi_token_staking = [row('real', 'T')];
		chain.code = { real: [go('good', 3)] };
		expect(Object.keys(await fetchStakedIn('hive:alice'))).toEqual(['T']);
		expect(chain.asked[0].where).toEqual({ account: { _eq: 'alice' } });
	});
});

describe('an account’s stake', () => {
	it('reads every amount from the node, past the first hundred rows', async () => {
		const lines = Array.from({ length: 230 }, (_, i) => `u|alice|${10000 + i}`);
		chain.rows.magi_token_stake_rows = lines.map((line) => ({ line }));
		chain.state.stk = {
			's|alice': '9007199254740993',
			'i|alice': '5',
			'u|alice|10229': '9/3/3/1766500000/86400'
		};
		const s = await fetchStake('stk', 'hive:alice');
		expect(s.own).toBe(9007199254740993n);
		expect(s.received).toBe(5n);
		expect(s.unstaking).toEqual([
			{ id: '10229', left: 9n, parts: 3, next: 1766500000, period: 86400 }
		]);
		expect(totalStaked(s)).toBe(9007199254740993n);
	});
	it('counts what is lent out, not what was unstaked or what others lent', () => {
		const s = parseStake(
			{
				's|a': '100',
				'i|a': '1000',
				'd|a|b': '7',
				'd|b|a': '1000',
				'u|a|0002': '30/10/3/200/100',
				'u|a|0001': '20/10/2/100/100',
				'w|a|0001': '4/300',
				'w|a|0002': undefined
			},
			'a'
		);
		expect(s.delegated).toEqual([{ to: 'b', amount: 7n }]);
		expect(s.unstaking.map((u) => u.id)).toEqual(['0001', '0002']);
		expect(s.returning).toEqual([{ id: '0001', amount: 4n, at: 300 }]);
		expect(totalStaked(s)).toBe(111n);
	});
	it('works for an Ethereum wallet', () => {
		const who = 'did:pkh:eip155:1:0xAb';
		expect(parseStake({ [`s|${who}`]: '3' }, who).own).toBe(3n);
	});
});

describe('calls', () => {
	const s = {
		contract: 'stk',
		token: 'T',
		cooldown: 1,
		installments: 1,
		delegation: false,
		undelegation: 0,
		otherCode: false
	};
	it('approves exactly what it stakes', () => {
		expect(stakeCalls(s, 'hive:alice', 5n)).toEqual([
			{
				contract: 'T',
				action: 'increaseAllowance',
				payload: '{"spender":"contract:stk","amount":"5"}'
			},
			{ contract: 'stk', action: 'stake', payload: 'alice|5' }
		]);
	});
	it('switches delegation on with whole days, as long as an unstake takes', () => {
		const days = (cooldown: number) => enableDelegationCalls({ ...s, cooldown })[0];
		expect(days(2419200)).toEqual({
			contract: 'stk',
			action: 'enable_delegation',
			payload: '28'
		});
		expect(days(86401).payload).toBe('2');
		expect(days(1).payload).toBe('1');
	});
	it('names rows the way the contract does', () => {
		expect(claimCalls(s, 'hive:alice', 'u', '0001')[0].payload).toBe('u|alice|0001');
		expect(openCall('stk', 'T', 28, 4)).toEqual({
			contract: 'stk',
			action: 'open_stake',
			payload: 'T|28|4'
		});
	});
});

it('gives the button to holders of a token with staking, and to the owner of one without', () => {
	const t = { contractId: 'T', owner: 'hive:me' };
	const on = {
		T: {
			contract: 's',
			token: 'T',
			cooldown: 1,
			installments: 1,
			delegation: false,
			undelegation: 0,
			otherCode: false
		}
	};
	expect(stakeLabel(on, t, 'hive:you')).toBe('Stake');
	expect(stakeLabel({}, t, 'hive:you')).toBe('');
	expect(stakeLabel({}, t, 'hive:me')).toBe('Add staking');
	expect(stakeLabel(null, t, 'hive:me')).toBe('');
});

it('reads amounts exactly', () => {
	expect(toUnits('1.5', 3)).toBe(1500n);
	expect(toUnits('9007199254740993.00000001', 8)).toBe(900719925474099300000001n);
	expect(toUnits('5', 0)).toBe(5n);
	expect(toUnits('5.', 0)).toBe(5n);
	for (const bad of ['', '.5', '1.2345', '-1', '1e3', '1,000']) expect(toUnits(bad, 3)).toBeNull();
});

it('says how long', () => {
	expect(duration(2419200)).toBe('28 days');
	expect(duration(86400)).toBe('1 day');
	expect(duration(37028)).toBe('10.3 hours');
	expect(duration(90)).toBe('1.5 minutes');
});
