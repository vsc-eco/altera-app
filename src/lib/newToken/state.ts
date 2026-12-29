/**
 * Where a brand-new token of this account stands (AUTO-LIST-1). As on the
 * migration page, nothing is remembered here but a deploy that is on its way:
 * every look reads the chain.
 *
 * Anybody can create a token and ask for its listing. It takes no name and
 * nobody can trade it until magi.dao approves; its pool needs no approval.
 */
import { DEX_ROUTER_CONTRACT_ID } from '../../client';
import type { Call } from '$lib/magiTransactions/contractCalls';
import { fetchBuilds } from '$lib/migrate/files';
import {
	asked,
	chainNow,
	contracts,
	deployed,
	readState,
	type DeployState
} from '$lib/migrate/state';
import { listingKey, parseListing } from '$lib/pools/listing';
import { callFor } from '$lib/migrate/calls';
import { goodRules, openCall, RULES, toUnits } from '$lib/staking/staking';

export type Step =
	| 'closed'
	| 'refused' // see `why`
	| 'deploy_token'
	| 'deploy_stake' // only when the form says yes to staking
	| 'init_token'
	| 'list_token'
	| 'approval'
	| 'declined' // magi.dao said no, see `why`
	| 'deploy_pool'
	| 'init_pool'
	| 'list_pool'
	| 'done';

export type NewToken = {
	step: Step;
	/** As on Magi: the symbol in lowercase. */
	name: string;
	token?: string;
	stake?: string;
	pool?: string;
	why?: string;
} & DeployState;

/** Two looks with the same mark show the same thing to sign. */
export const markOf = (t: NewToken) => [t.step, t.token, t.stake, t.pool, !!t.sent].join(' ');

/** The key a deploy is remembered by. One new token at a time. */
export const NEW = 'new-token';

async function routerOf(name: string) {
	const r = await readState(DEX_ROUTER_CONTRACT_ID, [
		'lst-open',
		'lst-he',
		...(name ? [`asset-${name}`, `lst-block-${name}`, listingKey(name)] : [])
	]);
	return {
		open: !!r['lst-open'] && !!r['lst-he'],
		list: r['lst-he'] ?? '',
		taken: !!r[`asset-${name}`],
		blocked: !!r[`lst-block-${name}`],
		listing: parseListing(r[listingKey(name)])
	};
}

/** Why the router would refuse this name, '' when it is free. Its rules: dex listing.go. */
async function refusal(name: string, r: Awaited<ReturnType<typeof routerOf>>): Promise<string> {
	const NAME = name.toUpperCase();
	if (r.taken) return `Magi already has a token called ${NAME}.`;
	if (r.blocked) return `${NAME} is the name of a large coin. Only the real one can have it.`;
	if ((await readState(r.list, [`r|${name}`]))[`r|${name}`])
		return `${NAME} is a Hive Engine token. Only its issuer can bring that name here.`;
	return '';
}

export async function nameProblem(name: string): Promise<string> {
	const r = await routerOf(name);
	return r.open ? refusal(name, r) : '';
}

export type Own = { id: string; symbol: string };

/** This account's tokens of the approved build that are set up. */
export async function ownTokens(owner: string): Promise<Own[]> {
	const { builds } = await fetchBuilds();
	const mine = await ownContracts(builds.new.code, owner);
	const found = await Promise.all(
		mine.map(async (id) => ({
			id,
			symbol: (await readState(id, ['token_symbol']))['token_symbol']
		}))
	);
	return found.filter((t): t is Own => !!t.symbol);
}

async function ownContracts(code: string, owner: string): Promise<string[]> {
	const ids: string[] = [];
	for (let offset = 0; ; offset += 100) {
		const { rows } = await contracts({ code }, 100, offset);
		ids.push(...rows.filter((c) => c.owner === owner).map((c) => c.id));
		if (rows.length < 100) return ids;
	}
}

/**
 * `own`: one of `ownTokens`, or null for a token that is still to be made. `staking`: the form
 * says yes to it. Its contract comes before the set-up, which then does all the rest at once.
 */
export async function readNewToken(
	own: Own | null,
	owner: string,
	staking = false
): Promise<NewToken> {
	if (!own) {
		if (!(await routerOf('')).open) return { step: 'closed', name: '' };
		const { block } = await chainNow();
		const d = await deployed(NEW, 'new', owner, block);
		if (!d.id) return { ...d, step: 'deploy_token', name: '' };
		const made = { ...d, name: '', token: d.id };
		if (!staking) return { ...made, step: 'init_token' };
		const s = await deployed(d.id, 'stake', owner, block);
		return { ...made, ...s, step: s.id ? 'init_token' : 'deploy_stake', stake: s.id };
	}
	const name = own.symbol.toLowerCase();
	const t: NewToken = { step: 'closed', name, token: own.id };
	const r = await routerOf(name);
	const ours = r.listing?.token === own.id ? r.listing : null;
	if (ours?.pool) return { ...t, step: 'done', pool: ours.pool };
	if (!r.open) return t;
	if (!ours) {
		const why = await refusal(name, r);
		if (why) return { ...t, step: 'refused', why };
		const { pending, declined } = await asked(name, own.id);
		if (declined) return { ...t, step: 'declined', why: declined };
		return { ...t, step: pending ? 'approval' : 'list_token' };
	}

	const { builds } = await fetchBuilds();
	for (const pool of await ownContracts(builds.pool.code, owner)) {
		const p = await readState(pool, ['a0m', 'a1m', 'rtr']);
		if (p['rtr'] === DEX_ROUTER_CONTRACT_ID && [p['a0m'], p['a1m']].includes(own.id))
			return { ...t, step: 'list_pool', pool };
	}
	const d = await deployed(name, 'pool', owner, (await chainNow()).block);
	return { ...t, ...d, step: d.id ? 'init_pool' : 'deploy_pool', pool: d.id };
}

export type Form = {
	symbol: string;
	name: string;
	decimals: string;
	max: string;
	now: string;
	staking: 'no' | 'yes';
	/** Until an unstake is paid out, and in how many parts. Only with staking. */
	days: string;
	parts: string;
	/** A data URL (tokens/logo.ts), '' for none. */
	logo?: string;
};

/**
 * What is wrong with the form, or all it takes in one signature: name and numbers, the first
 * supply, staking, and the question to magi.dao.
 */
export function setUp(
	f: Form
): { problem: string } | { calls: (token: string, stake?: string) => Call[] } {
	if (!/^[A-Z0-9]{2,16}$/.test(f.symbol))
		return { problem: 'The symbol needs 2 to 16 letters A to Z or digits.' };
	const name = f.name.trim();
	if (!/^[\x20-\x7e]{1,64}$/.test(name))
		return { problem: 'The name needs 1 to 64 plain characters.' };
	if (!/^\d{1,2}$/.test(f.decimals) || +f.decimals > 18)
		return { problem: 'Decimals go from 0 to 18.' };
	const [max, now] = [f.max, f.now].map((x) => toUnits(x.trim() || '0', +f.decimals));
	if (max === null || now === null)
		return { problem: `The amounts must be numbers with at most ${+f.decimals} decimals.` };
	if (max === 0n) return { problem: 'Enter how many there can ever be.' };
	if (max >= 10n ** 30n)
		return { problem: 'That is too many. Take a smaller number, or fewer decimals.' };
	if (now > max) return { problem: 'You cannot make more now than there can ever be.' };
	if (f.staking === 'yes' && !goodRules(f.days, f.parts)) return { problem: RULES };
	const call = (contract: string, action: string, payload: object): Call => ({
		contract,
		action,
		payload: JSON.stringify(payload)
	});
	return {
		calls: (token, stake) => [
			call(token, 'init', {
				name,
				symbol: f.symbol,
				decimals: +f.decimals,
				maxSupply: max.toString()
			}),
			...(now ? [call(token, 'mint', { amount: now.toString() })] : []),
			...(stake ? [openCall(stake, token, +f.days, +f.parts)] : []),
			callFor('list_token', { name: f.symbol.toLowerCase(), token })
		]
	};
}
