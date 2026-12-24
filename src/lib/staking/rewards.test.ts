import { beforeEach, describe, expect, it, vi } from 'vitest';

const chain = vi.hoisted(() => ({
	state: {} as Record<string, Record<string, string | undefined>>,
	he: {} as Record<string, unknown[]>,
	asked: [] as unknown[]
}));
vi.mock('$houdini', () => ({ GetStateByKeysStore: class {} }));
vi.mock('$lib/queryOnce', () => ({ queryOnce: vi.fn() }));
vi.mock('$lib/vscQuery', () => ({ vscQuery: vi.fn() }));
vi.mock('$lib/indexer/query', () => ({ hasuraQueryRaw: vi.fn() }));
vi.mock('$lib/migrate/files', () => ({ filesOpen: () => true }));
vi.mock('../../client', () => ({ DEX_ROUTER_CONTRACT_ID: 'router' }));
vi.mock('$lib/tokens/customTokens', () => ({
	fetchTokenRegistry: async () => [
		{ contractId: 'leo', label: 'LEO', decimals: 3 },
		{ contractId: 'pay', label: 'PAY', decimals: 0 }
	]
}));
vi.mock('$lib/migrate/state', () => ({
	readState: async (c: string, keys: string[]) =>
		Object.fromEntries(keys.map((k) => [k, chain.state[c]?.[k]]))
}));
vi.mock('$lib/migrate/heNodes', () => ({
	heFind: async (contract: string, table: string, query: Record<string, unknown>) => {
		chain.asked.push(query);
		if (contract === 'tokens') return chain.he.tokens;
		return chain.he[query.minedToken ? 'paid' : 'staked'] ?? [];
	}
}));

import {
	collectCalls,
	fetchRewards,
	heRewards,
	perRound,
	rewardCalls,
	setRewardCalls,
	endRewardCalls
} from './rewards';

const staking = {
	contract: 'stake',
	token: 'leo',
	cooldown: 1,
	installments: 1,
	delegation: true,
	otherCode: false
};
const pool = (minedToken: string, staked: string, more = {}) => ({
	minedToken,
	lotteryWinners: 10,
	lotteryIntervalHours: 24,
	lotteryAmount: '3200',
	tokenMiners: [{ symbol: staked }],
	...more
});

beforeEach(() => {
	chain.state = {};
	chain.he = {};
	chain.asked = [];
});

describe('what a staker can collect', () => {
	const E = 10n ** 24n;

	it('adds what was printed since the contract last looked', async () => {
		chain.state = {
			stake: {
				pools: 'leo,pay,strange',
				power: '400000',
				's|alice': '100000',
				'i|alice': '40000',
				'e|alice': '60000',
				'p|leo': `4000|${(4000n * E) / 400000n}|1`,
				'r|leo|alice': `0|${7n * E + 5n}`,
				'p|pay': `10|${E}|0`, // cut off: only what was counted
				'r|pay|alice': `${E / 2n}|${E}`,
				'p|strange': '0|0|1'
			},
			leo: { 'rw|stake': '4000|3600|1000|0|9000|0' }
		};
		const got = await fetchRewards(staking, 'hive:alice', 1000 + 2 * 3600);
		expect(got).toEqual([
			{
				token: 'leo',
				label: 'LEO',
				decimals: 3,
				running: true,
				units: 4000n,
				hours: 1,
				owed: 4007n, // half of 8,000, and 7 from before
				share: 0.5,
				yearly: (4000 * 8760 * 100) / 400000
			},
			{
				token: 'pay',
				label: 'PAY',
				decimals: 0,
				running: false,
				units: 0n,
				hours: 0,
				owed: 100001n,
				share: 0.5,
				yearly: null
			}
		]);
	});

	it('ends at what the max supply left', async () => {
		chain.state = {
			stake: { pools: 'leo', power: '10', 's|alice': '10', 'p|leo': '0|0|1' },
			leo: { 'rw|stake': '4000|3600|1000|0|9000|0' }
		};
		expect((await fetchRewards(staking, 'hive:alice', 1000 + 50 * 3600))[0]).toMatchObject({
			owed: 9000n,
			units: 0n,
			yearly: 0
		});
	});

	it('is nothing without a reward, and survives a row it cannot read', async () => {
		expect(await fetchRewards(staking, 'hive:alice', 5)).toEqual([]);
		chain.state = { stake: { pools: 'leo', 'p|leo': '0|0|1' }, leo: { 'rw|stake': 'x|y' } };
		expect((await fetchRewards(staking, 'hive:alice', 5))[0]).toMatchObject({
			owed: 0n,
			share: 0,
			units: 0n
		});
	});

	it('is collected for the account, by its short name', () => {
		expect(collectCalls(staking, 'leo', 'hive:alice')).toEqual([
			{ contract: 'stake', action: 'claim_reward', payload: 'leo|alice' }
		]);
	});
});

it('the owner sets the schedule, and opens the pool only once', () => {
	const r = { units: 5n, hours: 24 };
	expect(setRewardCalls(staking, r, [])).toEqual([
		{ contract: 'leo', action: 'set_reward', payload: 'stake|5|24' },
		{ contract: 'stake', action: 'add_reward', payload: '' }
	]);
	expect(setRewardCalls(staking, r, [{ token: 'leo', running: true } as never])).toEqual([
		{ contract: 'leo', action: 'set_reward', payload: 'stake|5|24' }
	]);
});

it('a reward ends without asking a staking contract that has other code', () => {
	expect(endRewardCalls({ ...staking, otherCode: true })).toEqual([
		{ contract: 'leo', action: 'set_reward', payload: 'stake|0|0' }
	]);
});

describe('from Hive Engine', () => {
	it('a round pays what the winners get, rounded as there', () => {
		const p = (lotteryAmount: string, lotteryWinners: number) =>
			perRound({ lotteryAmount, lotteryWinners } as never, 3);
		expect(p('2.224', 20)).toBe(2220n); // DAB: 0.1112 each, paid as 0.111
		expect(p('4.5', 9)).toBe(4500n);
		expect(p('0.010', 20)).toBe(20n); // 0.0005 each goes up to 0.001
		expect(p('0.001', 20)).toBe(0n);
	});

	it('takes pools for stakers of one token, and counts the others', async () => {
		chain.he = {
			paid: [
				pool('LEN', 'LENM'),
				pool('LEN', 'LEN'),
				pool('LEN', 'X', { nftTokenMiner: {} }),
				pool('LEN', 'X', { externalContract: 'marketpools', tokenMiners: [] })
			],
			staked: [pool('LEN', 'LEN'), pool('BONUS', 'LEN')],
			tokens: [
				{ symbol: 'LEN', precision: 3 },
				{ symbol: 'BONUS', precision: 0 }
			]
		};
		const got = await heRewards('LEN');
		expect(got.other).toBe(2);
		expect(got.stakers).toEqual([
			{ pays: 'LEN', staked: 'LENM', units: 3200000n, hours: 24, decimals: 3 },
			{ pays: 'LEN', staked: 'LEN', units: 3200000n, hours: 24, decimals: 3 },
			{ pays: 'BONUS', staked: 'LEN', units: 3200n, hours: 24, decimals: 0 }
		]);
		expect(chain.asked[1]).toEqual({ 'tokenMiners.symbol': 'LEN', active: true });
	});

	it('makes one schedule of two pools for the same pair', async () => {
		chain.he = {
			paid: [
				pool('LEN', 'LEN'),
				pool('LEN', 'LEN', { lotteryAmount: '10', lotteryIntervalHours: 1 })
			],
			tokens: [{ symbol: 'LEN', precision: 0 }]
		};
		expect((await heRewards('LEN')).stakers).toEqual([
			{ pays: 'LEN', staked: 'LEN', units: 3440n, hours: 24, decimals: 0 }
		]);
	});

	it('starts with the token that goes live second, and only with its own', async () => {
		const m = { list: 'list', symbol: 'LEN', token: 'len', stake: 'lenstake' };
		const r = (pays: string, staked: string) => ({
			pays,
			staked,
			units: 9n,
			hours: 1,
			decimals: 0
		});
		chain.state = {
			list: { 'f|lenm': 'lenmtok', 's|lenm': 'lenmstake', 'f|bonus': 'bonustok', 's|ab': 'x' },
			lenmtok: { owner: 'hive:liotes' },
			bonustok: { owner: 'hive:other' }
		};
		const all = [r('LEN', 'LEN'), r('LEN', 'LENM'), r('BONUS', 'LEN'), r('LEN', 'A.B')];
		const got = await rewardCalls(m, 'liotes', all);
		expect(got.calls).toEqual([
			{ contract: 'len', action: 'set_reward', payload: 'lenstake|9|1' },
			{ contract: 'lenstake', action: 'add_reward', payload: '' },
			{ contract: 'len', action: 'set_reward', payload: 'lenmstake|9|1' },
			{ contract: 'lenmstake', action: 'add_reward', payload: 'len' }
		]);
		expect(got.starts).toEqual(all.slice(0, 2));
		expect(got.later).toEqual(all.slice(2)); // another issuer's, and one not here yet
	});
});
