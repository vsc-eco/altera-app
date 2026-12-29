/**
 * Tokens their owner listed on the DEX router (AUTO-LIST-1).
 *
 * The router does not trust a stranger's contract, it trusts its code: on every
 * swap and deposit it asks the node for each build the token and the pool ever
 * ran or have queued, and refuses unless all of them are approved. An owner who
 * queues other code stops swaps and deposits at that moment, 48 hours before
 * the code runs; withdrawals are never checked. The DAO can also suspend one
 * token. Both are shown here before somebody signs a call that aborts.
 *
 * Who decides is the router: `fetchListingStates` asks it with a dry run instead
 * of repeating its rules, so an approval the site has not heard of cannot make
 * the two disagree. It checks the listing before it moves any money (dex
 * `contracts/dex-router-v2/main.go` executeDirectSwap), so its refusal is the
 * answer whatever the pool holds, and any other outcome means it is open.
 *
 * A token the router's owner registered (HIVE, BTC, STARPRO, ...) has no
 * listing row, and none of this applies to it.
 */

import { GetStateByKeysStore, SimulateContractCallsStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { vscQuery } from '$lib/vscQuery';
import { DEX_ROUTER_CONTRACT_ID } from '../../client';

export const listingKey = (symbol: string) => `lst-tok-${symbol.toLowerCase()}`;

export type Listing = { live: boolean; token: string; pool: string };

/** `{1|0}|{token contract}|{pool}`, 1 for live: dex listing.go setListing. */
export function parseListing(row: string | null | undefined): Listing | null {
	const f = row?.split('|');
	return f?.length === 3 && f[1] ? { live: f[0] === '1', token: f[1], pool: f[2] } : null;
}

export type ListingState = {
	/** What stops swaps and deposits. Leaving the pool always works. */
	blocked?: 'suspended' | 'other_code' | 'unreadable';
	/** When the queued code starts running, if none of it runs yet. */
	from?: string;
};

/** Any account will do: nothing is signed and nothing is moved. */
const ASKER = 'hive:magi.dao';

async function askRouter(symbol: string): Promise<ListingState['blocked']> {
	try {
		const res = (await queryOnce(new SimulateContractCallsStore(), {
			variables: {
				input: {
					tx_id: 'listing-check',
					required_auths: [ASKER],
					calls: [
						{
							contract_id: DEX_ROUTER_CONTRACT_ID,
							action: 'execute',
							payload: JSON.stringify({
								type: 'swap',
								version: '1.0.0',
								asset_in: 'hbd',
								asset_out: symbol.toLowerCase(),
								amount_in: '1',
								min_amount_out: '0',
								recipient: ASKER
							}),
							rc_limit: 10_000
						}
					]
				},
				account: ASKER
			},
			policy: 'NetworkOnly'
		})) as {
			data?: { simulateContractCalls?: Array<{ err_msg?: string | null }> | null } | null;
		};
		const answer = res.data?.simulateContractCalls;
		if (answer?.length !== 1) return 'unreadable';
		const text = answer[0].err_msg ?? '';
		if (text.includes('is suspended')) return 'suspended';
		return text.includes('has code that is not approved') ? 'other_code' : undefined;
	} catch (err) {
		console.error('Could not ask the DEX router about', symbol, err);
		return 'unreadable';
	}
}

/** Contracts in one question: a node takes 100 fields at most, and each is two. */
const CONTRACTS_AT_ONCE = 40;

/** Every build each of these contracts ever ran or has queued, as one text. */
async function buildsOf(ids: string[]): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	const groups = Array.from({ length: Math.ceil(ids.length / CONTRACTS_AT_ONCE) }, (_, i) =>
		ids.slice(i * CONTRACTS_AT_ONCE, (i + 1) * CONTRACTS_AT_ONCE)
	);
	await Promise.all(
		groups.map(async (some) => {
			try {
				const rows = await vscQuery<Record<string, Array<{ code: string }> | null>>(
					`query Builds(${some.map((_, i) => `$i${i}: String`).join(', ')}) {
						${some.map((_, i) => `c${i}: findContract(filterOptions: { byId: $i${i}, historical: true }) { code }`).join('\n')}
					}`,
					Object.fromEntries(some.map((id, i) => [`i${i}`, id]))
				);
				for (const [i, id] of some.entries()) {
					const codes = new Set((rows[`c${i}`] ?? []).map((r) => r.code));
					if (codes.size) out.set(id, [...codes].sort().join());
				}
			} catch (err) {
				console.warn('Could not read the builds of', some.length, 'contracts', err);
			}
		})
	);
	return out;
}

/**
 * What stops each of these tokens. The router's answer hangs on nothing but the builds of
 * the token and its pool, so it is asked once for all that have the same: a node allows 30
 * dry runs a minute, which a list of 30 tokens used up, those of the user's own swap too.
 */
export async function fetchListingStates(
	listed: Array<{ symbol: string; listing: Listing }>
): Promise<ListingState[]> {
	const live = listed.filter((t) => t.listing.live);
	const builds = await buildsOf([
		...new Set(live.flatMap((t) => [t.listing.token, t.listing.pool].filter(Boolean)))
	]);
	const answers = new Map<string, Promise<ListingState['blocked']>>();
	return Promise.all(
		listed.map(async ({ symbol, listing: l }) => {
			if (!l.live) return { blocked: 'suspended' };
			const [token, pool] = [builds.get(l.token), l.pool ? builds.get(l.pool) : 'none'];
			const same = token && pool ? `${token}|${pool}` : symbol;
			if (!answers.has(same)) answers.set(same, askRouter(symbol));
			const blocked = await answers.get(same);
			if (blocked !== 'other_code') return { blocked };
			return { blocked, from: await queuedFrom([l.token, l.pool]) };
		})
	);
}

/** When the first queued update of these contracts starts to run. */
async function queuedFrom(ids: string[]): Promise<string | undefined> {
	const times = await Promise.all(
		ids.filter(Boolean).map(async (id) => {
			try {
				const { findPendingContractUpdates: rows } = await vscQuery<{
					findPendingContractUpdates: Array<{ activation_ts?: string | null }> | null;
				}>(
					`query QueuedCode($id: String!) {
						findPendingContractUpdates(filterOptions: { byId: $id }) {
							activation_ts
						}
					}`,
					{ id }
				);
				return (rows ?? []).map((r) => r.activation_ts ?? '');
			} catch {
				return []; // only the date is missing, the block on swaps stands
			}
		})
	);
	return times.flat().filter(Boolean).sort()[0];
}

/** What a reader should know about a self-listed token before trading it. */
export type TokenFacts = {
	/** The account that listed it and can replace its code after 48 hours. */
	owner: string;
	/** It came over from Hive Engine with its holders. */
	migrated: boolean;
	/** Base units that exist, and that the owner can still mint. */
	supply: bigint;
	mintable: bigint;
	decimals: number;
};

/** The token contract keeps big numbers as raw big-endian bytes. */
const big = (hex: string | null | undefined) => (hex ? BigInt('0x' + hex) : 0n);

export async function fetchTokenFacts(token: string): Promise<TokenFacts | null> {
	try {
		const read = (keys: string[], encoding?: string) =>
			queryOnce(new GetStateByKeysStore(), {
				variables: { contractId: token, keys, encoding },
				policy: 'NetworkOnly'
			}).then((r) => (r.data?.getStateByKeys ?? {}) as Record<string, string | null | undefined>);
		const [text, hex] = await Promise.all([
			read(['owner', 'mig']),
			read(['supply', 'token_max_supply', 'token_decimals'], 'hex')
		]);
		if (!text['owner'] || !hex['token_max_supply']) return null;
		const supply = big(hex['supply']);
		return {
			owner: text['owner'].replace(/^hive:/, ''),
			migrated: text['mig'] === 'live',
			supply,
			mintable: big(hex['token_max_supply']) - supply,
			decimals: Number(big(hex['token_decimals']))
		};
	} catch (err) {
		console.error('Failed to read token', token, err);
		return null;
	}
}

/** Base units with thousands separators. BigInt, because a token's supply can be past 2^53. */
export function formatUnits(units: bigint, decimals: number): string {
	const digits = units.toString().padStart(decimals + 1, '0');
	const whole = digits.slice(0, digits.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	const rest = digits.slice(digits.length - decimals).replace(/0+$/, '');
	return decimals && rest ? `${whole}.${rest}` : whole;
}

/**
 * How much a pool's price means. Self-listed pools start empty, so anybody can
 * be first in one, with a cent at any price. Filling in the second amount from
 * that price would hand the next depositor's money to whoever put it there.
 */
export function poolDepth(hbdUnits: number, hasLp: boolean): 'empty' | 'dust' | 'real' {
	if (!hasLp) return 'empty';
	return hbdUnits < 1000 ? 'dust' : 'real';
}
