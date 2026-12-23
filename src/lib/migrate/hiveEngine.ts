/**
 * The preview: what Hive Engine says about a token right now. Nothing here goes
 * on chain. The list that does comes from our own two nodes, at the block of the
 * issuer's click.
 */
const NODES = [
	'https://api.hive-engine.com/rpc/contracts',
	'https://herpc.dtools.dev/contracts',
	'https://he.c0ff33a.uk/contracts'
];
const PAGE = 1000;

async function ask<T>(contract: string, table: string, query: object, offset = 0): Promise<T[]> {
	let last: unknown;
	for (const node of NODES) {
		try {
			const res = await fetch(node, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				signal: AbortSignal.timeout(15_000),
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					method: 'find',
					params: { contract, table, query, limit: PAGE, offset, indexes: [] }
				})
			});
			const body = await res.json();
			if (Array.isArray(body.result)) return body.result;
			last = body.error?.message ?? res.status;
		} catch (err) {
			last = err;
		}
	}
	throw new Error(`Hive Engine did not answer (${last}).`);
}

async function all<T>(contract: string, table: string, query: object): Promise<T[]> {
	const rows: T[] = [];
	for (;;) {
		const page = await ask<T>(contract, table, query, rows.length);
		rows.push(...page);
		if (page.length < PAGE) return rows;
	}
}

export type HeToken = {
	symbol: string;
	name: string;
	precision: number;
	maxSupply: string;
	supply: string;
	stakingEnabled?: boolean;
	totalStaked?: string;
};

export const tokensOf = (issuer: string) => ask<HeToken>('tokens', 'tokens', { issuer });

type Balance = { account: string } & Record<
	'balance' | 'stake' | 'pendingUnstake' | 'delegationsOut' | 'pendingUndelegations',
	string | undefined
>;
type Pool = { tokenPair: string; baseQuantity: string; quoteQuantity: string };

/** Hive Engine amounts are decimal texts. Sums of them are only shown, never used. */
const sum = (xs: Array<string | undefined>) => xs.reduce((n, x) => n + Number(x ?? 0), 0);
const some = (x: string | undefined) => Number(x ?? 0) > 0;

/** RC of a batch per holder or staking line, measured over 408 real tokens. */
const RC_PER_ROW = 27;

export type Preview = {
	holders: number;
	stakers: number;
	inPools: number;
	inOrders: number;
	burned: number;
	/** Hive Engine pays this token for posts and votes. */
	rewards: boolean;
	/** About what all batches need. */
	rc: number;
};

export async function preview(symbol: string): Promise<Preview> {
	const [balances, orders, pools, tribes] = await Promise.all([
		all<Balance>('tokens', 'balances', { symbol }),
		all<{ quantity: string }>('market', 'sellBook', { symbol }),
		all<Pool>('marketpools', 'pools', {}),
		ask<object>('comments', 'rewardPools', { symbol, active: true })
	]);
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
		rewards: tribes.length > 0,
		rc: (liquid.length + staked.length) * RC_PER_ROW
	};
}
