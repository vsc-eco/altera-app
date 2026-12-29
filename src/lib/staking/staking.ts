/**
 * Staking of Magi tokens (he-migration, stake/main.go).
 *
 * A token has staking when its owner switched it on, or when it came over from Hive
 * Engine with its stakes. The staking contract is a separate one that holds the
 * staked tokens. The indexer only says where to look: it lists whatever contract
 * claims to be a token's staking, and which state keys an account had there. What
 * counts is read from the node: the contract's code, its settings and every amount.
 */
import { GetStateByKeysStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { vscQuery } from '$lib/vscQuery';
import { hasuraQueryRaw } from '$lib/indexer/query';
import { filesOpen } from '$lib/migrate/files';
import { readState } from '$lib/migrate/state';
import type { Call } from '$lib/magiTransactions/contractCalls';
import { DEX_ROUTER_CONTRACT_ID } from '../../client';

export type Staking = {
	contract: string;
	token: string;
	/** Seconds until an unstake is paid out in full, and in how many parts. */
	cooldown: number;
	installments: number;
	/** Whether stake can be lent to others. */
	delegation: boolean;
	/** Seconds until stake taken back from others is free again. */
	undelegation: number;
	/** Its owner ran or queued code nobody approved: nothing new goes in. */
	otherCode: boolean;
};

export type Unstake = { id: string; left: bigint; next: number; period: number; parts: number };
export type Stake = {
	/** Free: not delegated and not on its way out. */
	own: bigint;
	/** Delegated by others to this account. */
	received: bigint;
	delegated: Array<{ to: string; amount: bigint }>;
	unstaking: Unstake[];
	/** Delegations taken back, on their way into the stake. */
	returning: Array<{ id: string; amount: bigint; at: number }>;
};

/** An account the way the staking contract writes it. */
export const stakerName = (did: string) => did.replace(/^hive:/, '');

/**
 * All rows of an indexer view. Some indexers answer 100 rows at a time. With `first`,
 * only the first row for each value of these columns: anybody can write any number of
 * logs, and they must not push the others out of what is read here.
 */
async function rows<T>(
	view: string,
	fields: string,
	where: object,
	order: string,
	first = ''
): Promise<T[]> {
	const distinct = first && `distinct_on: [${first}], `;
	const out: T[] = [];
	for (let page = 0; page < 50; page++) {
		const { data, errors } = await hasuraQueryRaw<Record<string, T[]>>(
			`query Staking($where: ${view}_bool_exp!, $offset: Int!) {
				${view}(${distinct}where: $where, order_by: ${order}, limit: 100, offset: $offset) { ${fields} }
			}`,
			{ where, offset: out.length }
		);
		if (errors || !data) {
			console.error(`The indexer on ${view}:`, errors);
			throw new Error('The indexer did not answer.');
		}
		out.push(...data[view]);
		if (data[view].length < 100) break;
	}
	return out;
}

type Version = {
	code: string;
	runtime: string;
	creation_height: number;
	activation_height: number;
};

/**
 * Whether a contract ran approved code from its first block to the one where it said
 * whose staking it is, and whether it has had no other since. Once other code runs, it
 * can log anything.
 */
async function codeOf(
	contract: string,
	list: string,
	said: number
): Promise<'approved' | 'other' | 'never'> {
	const { findContract } = await vscQuery<{ findContract: Version[] | null }>(
		`query CodeHistory($id: String!) {
			findContract(filterOptions: { byId: $id, historical: true, limit: 100 }) {
				code
				runtime
				creation_height
				activation_height
			}
		}`,
		{ id: contract }
	);
	const versions = [...(findContract ?? [])].sort(
		(a, b) => Number(a.creation_height) - Number(b.creation_height)
	);
	if (!versions.length || versions.length >= 100) return 'never';
	const key = (code: string) => `b|stake|go:${code}`;
	const approved = await readState(list, [...new Set(versions.map((v) => key(v.code)))]);
	const ok = versions.map((v) => v.runtime === 'go' && approved[key(v.code)] === '1');
	const ranOther = versions.some((v, i) => !ok[i] && Number(v.activation_height) <= said);
	return !ok[0] || ranOther ? 'never' : ok.every(Boolean) ? 'approved' : 'other';
}

type Candidate = {
	contract_id: string;
	token_contract_id: string;
	cooldown: number | string;
	installments: number | string;
	init_block: number | string;
};

const heList = async () => (await readState(DEX_ROUTER_CONTRACT_ID, ['lst-he']))['lst-he'];

/**
 * The staking contract of each of these tokens that has one, by token contract. The
 * oldest one with approved code is it: a contract with that code only takes a token
 * whose owner says so, and a migration makes its own before the token is live.
 */
async function pick(where: object): Promise<Record<string, Staking>> {
	const list = await heList();
	if (!list) return {};
	const found = await rows<Candidate>(
		'magi_token_staking',
		'contract_id token_contract_id cooldown installments init_block',
		where,
		'[{token_contract_id: asc}, {contract_id: asc}, {init_block: asc}]',
		'token_contract_id, contract_id'
	);
	found.sort((a, b) => Number(a.init_block) - Number(b.init_block));
	const [codes, rules] = await Promise.all([
		Promise.all(found.map((c) => codeOf(c.contract_id, list, Number(c.init_block)))),
		Promise.all(found.map((c) => readState(c.contract_id, ['rules'])))
	]);
	const out: Record<string, Staking> = {};
	found.forEach((c, i) => {
		if (codes[i] === 'never') return;
		// {cooldown}|{installments}|{delegation}|{undelegation cooldown}
		const rule = rules[i].rules?.split('|') ?? [];
		out[c.token_contract_id] ??= {
			contract: c.contract_id,
			token: c.token_contract_id,
			cooldown: Number(c.cooldown),
			installments: Number(c.installments),
			delegation: rule[2] === '1',
			undelegation: Number(rule[3] ?? 0),
			otherCode: codes[i] === 'other'
		};
	});
	return out;
}

export const fetchStaking = (tokens: string[]): Promise<Record<string, Staking>> =>
	tokens.length ? pick({ token_contract_id: { _in: tokens } }) : Promise.resolve({});

/**
 * The button a token gets. Without staking only its owner has one, which switches
 * it on. Nothing while it is not known.
 */
export const stakeLabel = (
	staking: Record<string, Staking> | null,
	token: { contractId: string; owner: string },
	did: string
): '' | 'Stake' | 'Add staking' =>
	staking?.[token.contractId]
		? 'Stake'
		: staking && token.owner === did && filesOpen()
			? 'Add staking'
			: '';

/** Staking contracts this account has or had something in, by token contract. */
export async function fetchStakedIn(did: string): Promise<Record<string, Staking>> {
	// Before there is a list there is no staking, and older indexers do not know the view.
	if (!(await heList())) return {};
	const mine = await rows<{ contract_id: string }>(
		'magi_token_stake_rows',
		'contract_id',
		{ account: { _eq: stakerName(did) } },
		'{contract_id: asc}',
		'contract_id'
	);
	const ids = mine.map((r) => r.contract_id);
	return ids.length ? pick({ contract_id: { _in: ids } }) : {};
}

/** State rows of one account, as stake/main.go writes them. */
export function parseStake(state: Record<string, string | undefined>, who: string): Stake {
	const s: Stake = { own: 0n, received: 0n, delegated: [], unstaking: [], returning: [] };
	for (const [key, value] of Object.entries(state)) {
		if (!value) continue;
		const [kind, account, last] = key.split('|');
		if (account !== who) continue;
		const v = value.split('/');
		if (kind === 's') s.own = BigInt(value);
		else if (kind === 'i') s.received = BigInt(value);
		else if (kind === 'd') s.delegated.push({ to: last, amount: BigInt(value) });
		else if (kind === 'u')
			s.unstaking.push({
				id: last,
				left: BigInt(v[0]),
				parts: Number(v[2]),
				next: Number(v[3]),
				period: Number(v[4])
			});
		else if (kind === 'w') s.returning.push({ id: last, amount: BigInt(v[0]), at: Number(v[1]) });
	}
	s.unstaking.sort((a, b) => a.next - b.next || Number(a.id) - Number(b.id));
	s.returning.sort((a, b) => a.at - b.at || Number(a.id) - Number(b.id));
	return s;
}

export async function fetchStake(contract: string, did: string): Promise<Stake> {
	const who = stakerName(did);
	const seen = await rows<{ line: string }>(
		'magi_token_stake_rows',
		'line',
		{ contract_id: { _eq: contract }, account: { _eq: who } },
		'{line: asc}'
	);
	const keys = [...new Set([`s|${who}`, `i|${who}`, ...seen.map((r) => r.line)])];
	const state: Record<string, string | undefined> = {};
	for (let i = 0; i < keys.length; i += 100)
		Object.assign(state, await readState(contract, keys.slice(i, i + 100)));
	return parseStake(state, who);
}

/** What the account holds itself, and whose token it is, from the token contract. */
export async function fetchLiquid(token: string, did: string) {
	const read = (key: string, encoding?: string) =>
		queryOnce(new GetStateByKeysStore(), {
			variables: { contractId: token, keys: [key], encoding },
			policy: 'NetworkOnly'
		}).then((r) => {
			const s = r.data?.getStateByKeys as Record<string, string | null> | null | undefined;
			if (!s) throw new Error('The Magi node did not answer. Trying again.');
			return s[key] || '';
		});
	// Balances are raw big-endian bytes.
	const [bal, owner] = await Promise.all([read(`bal|${did}`, 'hex'), read('owner')]);
	return { liquid: bal ? BigInt('0x' + bal) : 0n, owner };
}

/** What an account has staked, also what is lent out. What it unstaked is not in it. */
export const totalStaked = (s: Stake) =>
	[...s.delegated, ...s.returning].reduce((n, r) => n + r.amount, s.own);

const call = (s: Staking, action: string, payload: string): Call => ({
	contract: s.contract,
	action,
	payload
});

export const stakeCalls = (s: Staking, did: string, amount: bigint): Call[] => [
	{
		contract: s.token,
		action: 'increaseAllowance',
		payload: JSON.stringify({ spender: `contract:${s.contract}`, amount: String(amount) })
	},
	call(s, 'stake', `${stakerName(did)}|${amount}`)
];
export const delegateCalls = (s: Staking, to: string, amount: bigint) => [
	call(s, 'delegate', `${to}|${amount}`)
];
export const unstakeCalls = (s: Staking, amount: bigint) => [call(s, 'unstake', String(amount))];
export const cancelCalls = (s: Staking, id: string) => [call(s, 'cancel_unstake', id)];
export const undelegateCalls = (s: Staking, to: string, amount: bigint) => [
	call(s, 'undelegate', `${to}|${amount}`)
];
/** The issuer's, once and for good. What is taken back waits as long as an unstake. */
export const enableDelegationCalls = (s: Staking) => [
	call(s, 'enable_delegation', String(Math.max(1, Math.ceil(s.cooldown / 86_400))))
];
export const claimCalls = (s: Staking, did: string, kind: 'u' | 'w', id: string) => [
	call(s, 'claim', `${kind}|${stakerName(did)}|${id}`)
];
export const openCall = (contract: string, token: string, days: number, parts: number): Call => ({
	contract,
	action: 'open_stake',
	payload: `${token}|${days}|${parts}`
});

const whole = (t: string) => /^\d{1,3}$/.test(t) && +t >= 1 && +t <= 365;
/**
 * How a new token may pay out an unstake. The contract takes 18,250 of both, as Hive Engine
 * does. But an unstake is paid once a day at most, so more parts than days never arrive.
 */
export const goodRules = (days: string, parts: string) =>
	whole(days) && whole(parts) && +parts <= +days;
export const RULES = 'Take 1 to 365 days, and not more parts than days.';

/** "1.5" in base units, or null when it is no amount of this token. */
export function toUnits(text: string, decimals: number): bigint | null {
	const m = /^(\d+)(?:\.(\d*))?$/.exec(text.trim());
	if (!m || (m[2] ?? '').length > decimals) return null;
	return BigInt(m[1] + (m[2] ?? '').padEnd(decimals, '0'));
}

/** Seconds as "28 days", "12 hours" or "5 minutes". */
export function duration(seconds: number): string {
	const [n, unit] =
		seconds >= 86_400
			? [seconds / 86_400, 'day']
			: seconds >= 3600
				? [seconds / 3600, 'hour']
				: [seconds / 60, 'minute'];
	const shown = Math.round(n * 10) / 10;
	return `${shown} ${unit}${shown === 1 ? '' : 's'}`;
}
