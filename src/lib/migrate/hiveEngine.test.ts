import { afterEach, expect, it, vi } from 'vitest';

vi.mock('$lib/migrate/state', () => ({ readState: vi.fn() }));
vi.mock('$lib/staking/staking', async () => ({
	stakerName: vi.fn(),
	toUnits: (t: string) => BigInt(t) * 1000n
}));
vi.mock('$lib/tokens/customTokens', () => ({ fetchTokenRegistry: vi.fn() }));

import { preview } from './hiveEngine';

afterEach(() => vi.unstubAllGlobals());

it('adds up what moves, what goes back and what stays', async () => {
	const rows: Record<string, unknown[]> = {
		'tokens.balances': [
			{ account: 'ann', balance: '5', stake: '0', delegationsOut: '2' },
			{ account: 'bob', balance: '0', stake: '3' },
			{ account: 'null', balance: '7', stake: '1' }
		],
		'tokens.contractsBalances': [
			{ account: 'market', balance: '4' },
			{ account: 'marketpools', balance: '6' },
			{ account: 'distribution', balance: '90' },
			{ account: 'comments', balance: '10' },
			{ account: 'nft', balance: '0' }
		],
		'market.sellBook': [{ quantity: '4' }],
		'marketpools.pools': [
			{ tokenPair: 'SWAP.HIVE:FUN', baseQuantity: '1', quoteQuantity: '6' },
			{ tokenPair: 'SWAP.HIVE:LEO', baseQuantity: '1', quoteQuantity: '60' }
		],
		'comments.rewardPools': [],
		'mining.pools': [
			{
				minedToken: 'FUN',
				lotteryWinners: 1,
				lotteryIntervalHours: 6,
				lotteryAmount: '7',
				tokenMiners: [{ symbol: 'FUN' }]
			},
			{ minedToken: 'FUN', tokenMiners: [], externalContract: 'marketpools' }
		],
		'tokens.tokens': [{ symbol: 'FUN', precision: 3 }]
	};
	const asked: Record<string, unknown[]> = {};
	vi.stubGlobal('fetch', async (_: string, o: { body: string }) => {
		const { contract, table, query } = JSON.parse(o.body).params;
		(asked[`${contract}.${table}`] ??= []).push(query);
		return { status: 200, json: async () => ({ result: rows[`${contract}.${table}`] }) };
	});
	expect(await preview('FUN')).toEqual({
		holders: 2,
		stakers: 2,
		inPools: 6,
		inOrders: 4,
		burned: 8,
		inContracts: 100,
		contracts: ['distribution', 'comments'],
		rewards: ['NFTs or pool shares'],
		earn: [{ pays: 'FUN', staked: 'FUN', units: 7000n, hours: 6, decimals: 3 }],
		batches: 2,
		rc: 4581
	});
	expect(asked['mining.pools']).toContainEqual({ minedToken: 'FUN', active: true });
});
