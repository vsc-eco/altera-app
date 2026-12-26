/**
 * The Magi tokens the most people hold — what the Custom tab shows a wallet
 * that holds none.
 *
 * An empty Custom tab used to say "No Magi tokens yet" and stop there, which
 * answers the question nobody asked (what do I have?) and not the one an empty
 * list raises (what is there?). A reader who has never been sent a token has
 * no way, anywhere in the wallet, to find out that 3SP or LASSECASH exist.
 *
 * "Prominent" is measured as HOLDERS, not supply or pool size: supply is
 * whatever the owner minted — one token has 2.9e15 of itself and four holders —
 * and a pool can be seeded by its own owner, while a holder count is a number
 * of people who hold the thing. Each count is one `_aggregate` with
 * `balance: {_gt: 0}`, because a contract keeps a row per account it has ever
 * touched and counting those would count everyone who ever spent it to zero.
 *
 * Hasura has no GROUP BY, so the counts come back as one aliased query rather
 * than one request per token.
 */

import { hasuraQuery } from '$lib/indexer/query';
import { fetchTokenRegistry, type TokenRegistryEntry } from './customTokens';

export type PopularToken = TokenRegistryEntry & {
	/** Accounts holding a non-zero balance of this contract. */
	holders: number;
};

/** How many rows the empty Custom tab shows. Enough to say "there is a world
 *  here", few enough that the suggestion never outgrows the box it sits in. */
export const POPULAR_LIMIT = 5;

/** Contracts counted in one query. The registry is 8 tokens today; this is a
 *  bound on the request, not a filter anyone should feel — but a registry of
 *  hundreds must not become a single enormous query. */
const MOST_COUNTED = 50;

/**
 * Holder counts by contract id, for as many of `contractIds` as the cap
 * allows. One request, one alias per contract, ids passed as variables.
 */
async function fetchHolderCounts(contractIds: string[]): Promise<Map<string, number>> {
	const asked = contractIds.slice(0, MOST_COUNTED);
	if (!asked.length) return new Map();
	const args = asked.map((_, i) => `$c${i}: String!`).join(', ');
	const fields = asked
		.map(
			(_, i) =>
				`h${i}: magi_token_balances_aggregate(where: { contract_id: { _eq: $c${i} }, balance: { _gt: 0 } }) { aggregate { count } }`
		)
		.join('\n\t\t\t');
	const query = `
		query TokenHolders(${args}) {
			${fields}
		}
	`;
	const variables = Object.fromEntries(asked.map((id, i) => [`c${i}`, id]));
	const data = (await hasuraQuery(query, variables)) as Record<
		string,
		{ aggregate?: { count?: number } } | undefined
	> | null;
	// An answer with an error in it has no data; "nobody holds anything" is
	// not a thing this is ever allowed to conclude from a failure.
	if (!data) throw new Error('The indexer did not answer.');
	const out = new Map<string, number>();
	asked.forEach((id, i) => out.set(id, Number(data[`h${i}`]?.aggregate?.count) || 0));
	return out;
}

/**
 * The `limit` most widely held tokens, most holders first.
 *
 * Paused tokens are left out — every transfer on one aborts, so suggesting it
 * to somebody who holds nothing is a dead end — as are tokens nobody holds.
 * One row per SYMBOL: mainnet has two contracts both called LASSECASH, and a
 * list whose whole claim is "this is what people hold" cannot show the same
 * name twice and leave the reader to guess which is which. The one with more
 * holders wins, which is also the one bound to the live pool.
 */
export async function fetchPopularTokens(limit = POPULAR_LIMIT): Promise<PopularToken[]> {
	const registry = await fetchTokenRegistry();
	const live = registry.filter((t) => !t.paused);
	if (!live.length) return [];
	const counts = await fetchHolderCounts(live.map((t) => t.contractId));
	const ranked = live
		.map((t) => ({ ...t, holders: counts.get(t.contractId) ?? 0 }))
		.filter((t) => t.holders > 0)
		// Ties break on the name, so the list is stable between loads rather
		// than reordering under the reader as the indexer answers.
		.sort((a, b) => b.holders - a.holders || a.label.localeCompare(b.label));
	const out: PopularToken[] = [];
	const seen = new Set<string>();
	for (const token of ranked) {
		if (seen.has(token.symbol)) continue;
		seen.add(token.symbol);
		out.push(token);
		if (out.length >= limit) break;
	}
	return out;
}

let cached: Promise<PopularToken[]> | null = null;

/**
 * The same promise for every caller, so a list rendered with `{#await}` does
 * not re-ask on each render, and the second tab to want it pays nothing.
 *
 * Never rejects: a suggestion is the last thing on the page that should turn
 * into an error, and an empty array renders as nothing at all. A failure is
 * not kept, so the next reader to open the tab asks again.
 */
export function popularTokens(): Promise<PopularToken[]> {
	cached ??= fetchPopularTokens().catch((err) => {
		console.error('Failed to look up the most held Magi tokens', err);
		cached = null;
		return [];
	});
	return cached;
}
