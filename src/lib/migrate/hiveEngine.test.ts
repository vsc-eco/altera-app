import { afterEach, expect, it, vi } from 'vitest';

vi.mock('$lib/migrate/state', () => ({ readState: async () => ({ 'r|fun': 'ann' }) }));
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
		const { contract, table, query, limit } = JSON.parse(o.body).params;
		(asked[`${contract}.${table}`] ??= []).push(query);
		// Rows are numbered as they came, 400 apart.
		const all = rows[`${contract}.${table}`].map((r, i) => ({
			...(r as object),
			_id: 400 * i + 1
		}));
		const { $gt = 0, $lte = Infinity } = query._id ?? {};
		const found = all.filter((r) => r._id > $gt && r._id <= $lte);
		return { status: 200, json: async () => ({ result: limit === 1 ? found.slice(-1) : found }) };
	});
	expect(await preview('FUN', 'list', 'ann')).toEqual({
		holders: 2,
		stakers: 2,
		inPools: 6,
		inOrders: 4,
		burned: 8,
		inContracts: 100,
		contracts: ['distribution', 'comments'],
		rewards: ['NFTs or pool shares'],
		starts: [{ pays: 'FUN', staked: 'FUN', units: 7000n, hours: 6, decimals: 3 }],
		others: [],
		asks: 'fun:fun:7000:6'
	});
	expect(asked['mining.pools']).toContainEqual({ minedToken: 'FUN', active: true });
	// Every question for balances says where to stop, and together they leave no gap.
	const ranges = asked['tokens.balances'].slice(1).map((q) => (q as { _id: object })._id);
	expect(ranges).toEqual([0, 1, 2, 3, 4].map((i) => ({ $gt: i * 161, $lte: (i + 1) * 161 })));
});

it('takes no answer without holders for a token that exists', async () => {
	const answer = (held: unknown[]) =>
		vi.stubGlobal('fetch', async (_: string, o: { body: string }) => {
			const { contract, table } = JSON.parse(o.body).params;
			const result =
				`${contract}.${table}` === 'tokens.tokens'
					? [{ symbol: 'FUN', precision: 3, supply: '10' }]
					: table === 'contractsBalances'
						? held
						: [];
			return { status: 200, json: async () => ({ result }) };
		});
	answer([]);
	await expect(preview('FUN', 'list', 'ann')).rejects.toThrow('did not answer');
	answer([{ account: 'distribution', balance: '10', _id: 1 }]); // all of it in a contract
	expect((await preview('FUN', 'list', 'ann')).holders).toBe(0);
});
