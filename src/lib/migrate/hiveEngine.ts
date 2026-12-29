/**
 * The preview: what Hive Engine says about a token right now. Nothing here goes
 * on chain. The list that does comes from our own two nodes, at the block of the
 * issuer's click.
 */
import { askedRewards, heRewards, type HeReward } from '$lib/staking/rewards';
import { heAgreed, heFind, PAGE } from './heNodes';

/** Page by page behind the last row: nodes refuse to skip more than 10,000. */
async function all<T>(contract: string, table: string, query: object, ids = [0]): Promise<T[]> {
	const rows: T[] = [];
	for (let last = ids[0]; ; ) {
		const page = await heFind<T & { _id: number }>(contract, table, {
			...query,
			_id: { $gt: last, ...(ids[1] && { $lte: ids[1] }) }
		});
		rows.push(...page);
		if (page.length < PAGE) return rows;
		last = Math.max(...page.map((r) => r._id));
	}
}

/**
 * Two million rows of all tokens, and no index to find those of one: a node is quick only
 * when the question says where to stop.
 */
async function balancesOf(symbol: string): Promise<Balance[]> {
	const [newest] = await heFind<{ _id: number }>('tokens', 'balances', {}, true);
	const part = Math.ceil((newest?._id ?? 0) / 5);
	const parts = await Promise.all(
		[0, 1, 2, 3, 4].map((i) =>
			all<Balance>('tokens', 'balances', { symbol }, [i * part, (i + 1) * part])
		)
	);
	return parts.flat();
}

export type HeToken = {
	symbol: string;
	issuer: string;
	name: string;
	precision: number;
	maxSupply: string;
	supply: string;
	stakingEnabled?: boolean;
	totalStaked?: string;
};

export const tokensOf = (issuer: string) => heFind<HeToken>('tokens', 'tokens', { issuer });
export const tokenNamed = async (symbol: string): Promise<HeToken | undefined> =>
	(await heFind<HeToken>('tokens', 'tokens', { symbol }))[0];

type Balance = { account: string } & Record<
	'balance' | 'stake' | 'pendingUnstake' | 'delegationsOut' | 'pendingUndelegations',
	string | undefined
>;
type Pool = { tokenPair: string; baseQuantity: string; quoteQuantity: string };

/** Hive Engine amounts are decimal texts. Sums of them are only shown, never used. */
const sum = (xs: Array<string | undefined>) => xs.reduce((n, x) => n + Number(x ?? 0), 0);
const some = (x: string | undefined) => Number(x ?? 0) > 0;

export type Preview = {
	holders: number;
	stakers: number;
	inPools: number;
	inOrders: number;
	burned: number;
	/** Held by other Hive Engine contracts: does not move, and cannot be minted here. */
	inContracts: number;
	contracts: string[];
	/** What stakers earn there, in this token or with this one staked, and go on earning. */
	starts: HeReward[];
	/** The same between tokens of two issuers: no single signature can move that. */
	others: HeReward[];
	/** `starts` as it is signed. */
	asks: string;
	/** Hive Engine pays out new tokens for these too, and that does not come over. */
	rewards: Array<'posts and votes' | 'NFTs or pool shares'>;
};

/** For the issuer `me`. `list`: the list contract, which knows the issuers. */
export async function preview(symbol: string, list: string, me: string): Promise<Preview> {
	const [token, balances, orders, pools, held, tribes, mining] = await Promise.all([
		tokenNamed(symbol),
		balancesOf(symbol),
		all<{ quantity: string }>('market', 'sellBook', { symbol }),
		all<Pool>('marketpools', 'pools', {}),
		all<Balance>('tokens', 'contractsBalances', { symbol }),
		heFind<object>('comments', 'rewardPools', { symbol, active: true }),
		heAgreed((find) => heRewards(symbol, find)) // what the issuer signs
	]);
	// A node that lost these rows says so with none. The price hangs on who stakes.
	if (some(token?.supply) && !balances.length && !held.length)
		throw new Error('Hive Engine did not answer (no holders).');
	const earn = await askedRewards(list, me, mining.stakers);
	// Those two give what they hold back to its owners (the rows above).
	const kept = held.filter(
		(b) => !['market', 'marketpools'].includes(b.account) && some(b.balance)
	);
	const people = balances.filter((b) => b.account !== 'null');
	const staked = people.filter((b) =>
		[b.stake, b.pendingUnstake, b.delegationsOut, b.pendingUndelegations].some(some)
	);
	const liquid = people.filter((b) => some(b.balance));
	return {
		holders: new Set([...liquid, ...staked].map((b) => b.account)).size,
		stakers: staked.length,
		inPools: sum(
			pools.flatMap((p) => {
				const [base, quote] = p.tokenPair.split(':');
				return [base === symbol ? p.baseQuantity : '0', quote === symbol ? p.quoteQuantity : '0'];
			})
		),
		inOrders: sum(orders.map((o) => o.quantity)),
		burned: sum(balances.filter((b) => b.account === 'null').flatMap((b) => [b.balance, b.stake])),
		inContracts: sum(kept.map((b) => b.balance)),
		contracts: kept.map((b) => b.account),
		rewards: [
			...(tribes.length ? (['posts and votes'] as const) : []),
			...(mining.other ? (['NFTs or pool shares'] as const) : [])
		],
		starts: earn.starts,
		others: earn.others,
		asks: earn.text
	};
}
