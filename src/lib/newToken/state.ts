/**
 * Where a brand-new token stands (AUTO-LIST-1). Nothing is remembered here: every look
 * reads the chain.
 *
 * Its owner signs once: the question to magi.dao, and the payment for all its contracts,
 * which the mover holds. After a yes the mover makes the token, its staking and its pool,
 * and gives them to the owner. After anything else it pays all of it back.
 */
import { hasuraQueryRaw } from '$lib/indexer/query';
import { fetchPaid } from '$lib/migrate/files';
import { chainNow, readState } from '$lib/migrate/state';
import { listingKey, parseListing } from '$lib/pools/listing';
import { DEX_ROUTER_CONTRACT_ID } from '../../client';
import { orderMemo, type Order } from './ask';

export type Step =
	| 'closed'
	| 'none' // nobody asked for it
	| 'approval'
	| 'making'
	| 'declined' // or taken back, see `why`
	| 'taken' // another token has the name by now
	| 'done' // it is its owner's, and its pool is empty
	| 'over'; // and traded

export type NewToken = { step: Step; why?: string };

export const markOf = (t: NewToken) => `${t.step} ${t.why ?? ''}`;

/** What the router keeps as the reason when an owner takes a wish back. */
export const TAKEN_BACK = 'Taken back by its owner.';

const LISTING_OPEN = ['lst-open', 'lst-he'];

/** The account that is paid and makes the token. '' while new tokens are not open. */
export async function moverOf(): Promise<string> {
	const r = await readState(DEX_ROUTER_CONTRACT_ID, LISTING_OPEN);
	if (!r['lst-open'] || !r['lst-he']) return '';
	return (await readState(r['lst-he'], ['mv']))['mv'] ?? '';
}

/** Why the router would refuse this name, '' when it is free. Its rules: dex listing.go. */
export async function nameProblem(name: string): Promise<string> {
	const NAME = name.toUpperCase();
	const [taken, yes, blocked] = [`asset-${name}`, `lst-yes-${name}`, `lst-block-${name}`];
	const r = await readState(DEX_ROUTER_CONTRACT_ID, ['lst-he', taken, yes, blocked]);
	if (r[taken] || r[yes]) return `Magi already has a token called ${NAME}.`;
	if (r[blocked]) return `${NAME} is the name of a large coin. Only the real one can have it.`;
	if (r['lst-he'] && (await readState(r['lst-he'], [`r|${name}`]))[`r|${name}`])
		return `${NAME} is a Hive Engine token. Only its issuer can bring that name here.`;
	return '';
}

/** `me`: who asked for it, an account name. */
export async function readNewToken({ name, ask }: Order, me: string): Promise<NewToken> {
	const [pending, no, yes] = [
		`lst-pend-${name}-${ask}`,
		`lst-no-${name}-${ask}`,
		`lst-yes-${name}`
	];
	const tok = listingKey(name);
	const r = await readState(DEX_ROUTER_CONTRACT_ID, [...LISTING_OPEN, pending, no, yes, tok]);
	if (r[yes] === ask) return { step: 'making' };
	const listing = parseListing(r[tok]);
	if (listing) {
		const [{ owner }, mover] = await Promise.all([readState(listing.token, ['owner']), moverOf()]);
		// The mover gives it away last of all.
		if (owner === `hive:${me}`) {
			const pool = listing.pool && (await readState(listing.pool, ['total_lp']));
			return { step: pool && Number(pool['total_lp']) > 0 ? 'over' : 'done' };
		}
		return { step: owner === `hive:${mover}` && !r[pending] && !r[no] ? 'making' : 'taken' };
	}
	if (r[pending]) return { step: 'approval' };
	if (r[no]) return { step: 'declined', why: r[no] };
	return { step: r['lst-open'] && r['lst-he'] ? 'none' : 'closed' };
}

export type Mine = Order & {
	/** Hive block of the first time it was asked for. */
	since: number;
};

/** An answer stays on the page this long. */
const LATELY = 30 * 28_800;

/** What this account asked for lately, the newest first, one for a name. */
export async function ordersOf(me: string): Promise<Mine[]> {
	const [{ data, errors }, { block }] = await Promise.all([
		hasuraQueryRaw<{
			dex_listings: {
				name: string;
				token_contract_id: string;
				since_block: number;
				state: string;
			}[];
		}>(
			`query Mine($by: String!) {
				dex_listings(where: { asked_by: { _eq: $by }, token_contract_id: { _like: "hive:%" } }, order_by: [{ since_block: desc }], limit: 50) {
					name
					token_contract_id
					since_block
					state
				}
			}`,
			{ by: `hive:${me}` }
		),
		chainNow()
	]);
	if (errors?.length || !data?.dex_listings) {
		console.error('The indexer on new tokens:', errors);
		throw new Error('The indexer did not answer. Trying again.');
	}
	const seen = new Set<string>();
	return data.dex_listings
		.filter((r) => {
			const old = r.state !== 'pending' && Number(r.since_block) < block - LATELY;
			return !old && !seen.has(r.name) && !!seen.add(r.name);
		})
		.map((r) => ({ name: r.name, ask: r.token_contract_id, since: Number(r.since_block) }));
}

/**
 * What the mover holds for it, in thousandths. Null when that cannot be read, or when what
 * came in since the block `since` is not counted yet.
 */
export async function heldFor(o: Order, since = 0): Promise<number | null> {
	try {
		const paid = await fetchPaid();
		return paid.orders?.[orderMemo(o)] ?? (since && paid.block > since ? 0 : null);
	} catch {
		return null;
	}
}
