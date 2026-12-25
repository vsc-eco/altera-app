/**
 * Tokens that wait for magi.dao, and its answer (dex-router-v2 listing.go).
 *
 * The indexer says which tokens asked. Whether one still waits is read from the router
 * itself, and before a signature the node tries the very call.
 */
import type { Aioha } from '@aioha/aioha';
import { RC_ASIDE } from '$lib/calc';
import { hasuraQueryRaw } from '$lib/indexer/query';
import {
	callOp,
	assertAccepted,
	signHive,
	tryOut,
	type Call
} from '$lib/magiTransactions/contractCalls';
import { DHive } from '$lib/magiTransactions/dhive';
import { inTime } from '$lib/magiTransactions/inTime';
import { enoughHiveRoom, enoughRc, nodeIsCurrent } from '$lib/magiTransactions/needs';
import { Problem } from '$lib/magiTransactions/problem';
import { contracts, readState } from '$lib/migrate/state';
import { fetchTokenFacts, listingKey, parseListing, type TokenFacts } from '$lib/pools/listing';
import { DEX_ROUTER_CONTRACT_ID } from '../../client';

/** Shown at once, the longest waiting first. Each one is some questions to the node. */
const SHOWN = 40;
/** decline_listing takes this many characters. */
export const MAX_REASON = 280;

/** Who answers: the router's owner, and whether `me` can sign for it. */
export type Desk = {
	/** Account name. */
	owner: string;
	/** `alone`: this account's key is enough. `shared`: others have to sign too. */
	mine: 'alone' | 'shared' | 'no';
	others: string[];
};

export async function deskOf(me: string | undefined): Promise<Desk> {
	const [router] = (await contracts({ id: DEX_ROUTER_CONTRACT_ID }, 1)).rows;
	const owner = router?.owner?.replace(/^hive:/, '');
	if (!owner) throw new Error('The Magi node did not answer. Trying again.');
	if (!me || me === owner) return { owner, mine: me ? 'alone' : 'no', others: [] };
	const [a] = await inTime(DHive.database.getAccounts([owner]), 'Hive');
	const members = (a?.active.account_auths ?? []) as Array<[string, number]>;
	const weight = members.find(([name]) => name === me)?.[1] ?? 0;
	return {
		owner,
		mine: !weight ? 'no' : weight >= a.active.weight_threshold ? 'alone' : 'shared',
		others: members.map(([name]) => name).filter((name) => name !== me)
	};
}

export type Asked = {
	name: string;
	token: string;
	/** `taken`: another token has the name by now. */
	state: 'pending' | 'declined' | 'live' | 'suspended' | 'taken';
	/** Of an earlier no. */
	reason?: string;
	/** Of the token contract: what it calls itself. */
	title?: string;
	/** Its symbol on Hive Engine, of a token that came from there. */
	heSymbol?: string;
	/** The name of a large coin, or of a wrapped one. */
	bigCoin: boolean;
	facts: TokenFacts | null;
};

type Row = { name: string; token_contract_id: string; state: string };

/** Every token that asked, or those with `part` in their name, and how many more there are than shown. */
export async function fetchAsked(part = ''): Promise<{ rows: Asked[]; more: number }> {
	const { data, errors } = await hasuraQueryRaw<{ dex_listings: Row[] }>(
		`query Asked {
			dex_listings(where: { state: { _neq: "taken" } }, order_by: [{ since_block: asc }, { name: asc }]) {
				name
				token_contract_id
				state
			}
		}`,
		{}
	);
	if (errors?.length || !data?.dex_listings) {
		console.error('The indexer on the listings:', errors);
		throw new Error('The indexer did not answer.');
	}
	const waits = (r: Row) => r.state === 'pending';
	const found = data.dex_listings
		.filter((r) => r.name.includes(part.trim().toLowerCase()))
		.sort((a, b) => Number(waits(b)) - Number(waits(a)));
	const rows = await Promise.all(
		found.slice(0, SHOWN).map((r) => fetchOne(r.name, r.token_contract_id))
	);
	return {
		rows: rows.filter((r) => r.state !== 'taken'),
		more: Math.max(0, found.length - SHOWN)
	};
}

export async function fetchOne(name: string, token: string): Promise<Asked> {
	const [yes, no, big] = [
		`lst-pend-${name}-${token}`,
		`lst-no-${name}-${token}`,
		`lst-block-${name}`
	];
	const [router, facts, own] = await Promise.all([
		readState(DEX_ROUTER_CONTRACT_ID, [yes, no, big, 'lst-he', listingKey(name)]),
		fetchTokenFacts(token),
		readState(token, ['token_name'])
	]);
	const listing = parseListing(router[listingKey(name)]);
	// The list keeps a symbol only when it has a dot (he-migration list, `reserve`).
	const key = `r|${name}`;
	const row = facts?.migrated ? (await readState(router['lst-he']!, [key]))[key] : undefined;
	const open = router[yes] ? 'pending' : router[no] ? 'declined' : 'taken';
	const state =
		listing?.token === token ? (listing.live ? 'live' : 'suspended') : listing ? 'taken' : open;
	return {
		name,
		token,
		state,
		reason: router[no],
		title: own['token_name'],
		heSymbol: facts?.migrated ? row?.split('|')[1] || name.toUpperCase() : undefined,
		bigCoin: !!router[big],
		facts
	};
}

/** Two looks with the same mark have the same buttons. */
export const markOf = (a: Asked) => [a.state, a.reason].join(' ');

const call = (action: string, payload: object): Call => ({
	contract: DEX_ROUTER_CONTRACT_ID,
	action,
	payload: JSON.stringify(payload)
});
export const approve = (a: Asked) => call('approve_listing', { name: a.name, contract: a.token });
const oneLine = (reason: string) => reason.trim().replace(/\s+/g, ' ');
export const decline = (a: Asked, reason: string) =>
	call('decline_listing', { name: a.name, contract: a.token, reason: oneLine(reason) });
export const suspend = (a: Asked, suspended: boolean) =>
	call('suspend_listing', { name: a.name, suspended });

/** What the router would not take as a reason, '' when it is fine. */
export function reasonProblem(reason: string): string {
	const r = oneLine(reason);
	if (!r) return 'Say why, so that the owner knows what to do.';
	if (r.length > MAX_REASON) return `At most ${MAX_REASON} characters, this has ${r.length}.`;
	const odd = [...r].find((c) => c < ' ' || c > '~' || c === '|');
	return odd ? `Plain letters only, without "${odd}".` : '';
}

/**
 * Signs for the router's owner. Answers the transaction, or nothing when it waits for the
 * others: Keychain hands it to them, and it goes out with the last signature.
 */
export async function answer(
	aioha: Aioha,
	me: string,
	desk: Desk,
	c: Call
): Promise<string | void> {
	const did = `hive:${desk.owner}`;
	const { used, need, refused, have, block } = await tryOut(did, [c], true);
	await nodeIsCurrent(block);
	assertAccepted(refused);
	// The last signature can come a day later, with other numbers. What is not used is not taken.
	const op = [callOp(desk.owner, c, need[0] + used[0], true)];
	if (desk.owner === me) {
		await enoughRc(did, need, have);
		await enoughHiveRoom(me, op);
		return signHive(aioha, op, true);
	}
	if (have < need[0] + RC_ASIDE)
		throw new Problem(
			`@${desk.owner} has ${have.toLocaleString('en-US')} RC on Magi, and this needs ${(need[0] + RC_ASIDE).toLocaleString('en-US')}.`,
			`Nothing was sent. Send some HBD to @${desk.owner} on Magi, every HBD gives 1,000. Or wait: used RC come back within 5 days.`,
			{ kind: 'open', href: '/transfer', label: 'Send HBD' }
		);
	if (aioha.getCurrentProvider() !== 'keychain')
		throw new Problem(
			`Signing for @${desk.owner} works with Hive Keychain only.`,
			'Nothing was sent. Connect this account with Keychain.',
			{ kind: 'connect' }
		);
	try {
		return (await signHive(aioha, op, true)) || undefined;
	} catch (err) {
		if (desk.mine === 'shared' && /missing|authority/i.test(String((err as Error).message)))
			throw new Problem(
				'Keychain did not pass it on to the other signers.',
				`Nothing was sent. In Keychain open Settings, then Multisig, pick @${me} and switch on "Enable multisig" and the active key. ${desk.others.map((o) => `@${o}`).join(' and ')} need the same once. Then try again.`,
				{ kind: 'again' }
			);
		throw err;
	}
}
