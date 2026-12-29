/**
 * What a brand-new token should be, in one line. The router keeps it from the owner's one
 * signature until the token is made (dex listing.go), the payment names it, and the mover
 * makes exactly that (he-migration launch/order.go):
 * hive:{account}:{decimals}:{most}:{now}:{days}:{parts}:{name}
 */
import { formatUnits } from '$lib/pools/listing';
import { goodRules, RULES, toUnits } from '$lib/staking/staking';

export type Order = { name: string; ask: string };

export type Wanted = {
	owner: string;
	symbol: string;
	title: string;
	decimals: number;
	/** In base units. */
	max: bigint;
	now: bigint;
	/** Until an unstake is paid out, and in how many parts. 0 without staking. */
	days: number;
	parts: number;
};

export type Form = {
	symbol: string;
	name: string;
	decimals: string;
	max: string;
	now: string;
	staking: 'no' | 'yes';
	days: string;
	parts: string;
	/** A data URL (tokens/logo.ts), '' for none. */
	logo?: string;
};

/** Of a contract each. */
export const DEPLOY_FEE = '10.000';
/** In thousandths, as the mover counts. */
export const priceOf = (w: { parts: number }) => (w.parts ? 3 : 2) * +DEPLOY_FEE * 1000;
export const inHbd = (thousandths: number) => (thousandths / 1000).toFixed(3);

/** Instead of a contract the router has a line like this for the token. */
export const isAsk = (contract: string) => contract.startsWith('hive:');
/** What the payment carries (he-migration magi.Order). Also what tells two orders apart. */
export const orderMemo = (o: Order) => `New token ${o.name} ${o.ask}`;

const MOST = 10n ** 30n;

/** What is wrong with the form, or what is asked for. */
export function wish(f: Form, me: string): { problem: string } | { wanted: Wanted; order: Order } {
	if (!/^[A-Z0-9]{2,16}$/.test(f.symbol))
		return { problem: 'The symbol needs 2 to 16 letters A to Z or digits.' };
	const title = f.name.trim();
	if (!/^[ -{}~]{1,64}$/.test(title))
		return { problem: 'The name needs 1 to 64 plain characters.' };
	if (!/^\d{1,2}$/.test(f.decimals) || +f.decimals > 18)
		return { problem: 'Decimals go from 0 to 18.' };
	const decimals = +f.decimals;
	const [max, now] = [f.max, f.now].map((x) => toUnits(x.trim() || '0', decimals));
	if (max === null || now === null)
		return { problem: `The amounts must be numbers with at most ${decimals} decimals.` };
	if (max === 0n) return { problem: 'Enter how many there can ever be.' };
	if (max >= MOST)
		return { problem: 'That is too many. Take a smaller number, or fewer decimals.' };
	if (now > max) return { problem: 'You cannot make more now than there can ever be.' };
	const staking = f.staking === 'yes';
	if (staking && !goodRules(f.days, f.parts)) return { problem: RULES };
	const [days, parts] = staking ? [+f.days, +f.parts] : [0, 0];
	const ask = ['hive', me, decimals, max, now, days, parts, title].join(':');
	return {
		wanted: { owner: me, symbol: f.symbol, title, decimals, max, now, days, parts },
		order: { name: f.symbol.toLowerCase(), ask }
	};
}

/** The other way round. Null for what the mover would not make, and pays back. */
export function readAsk({ name, ask }: Order): Wanted | null {
	const m =
		/^hive:([a-z0-9.-]+):(\d{1,2}):([1-9]\d{0,29}):(0|[1-9]\d{0,29}):(\d{1,5}):(\d{1,5}):([ -{}~]{1,64})$/.exec(
			ask
		);
	if (!m || !/^[a-z0-9]{2,16}$/.test(name)) return null;
	const [decimals, days, parts] = [+m[2], +m[5], +m[6]];
	const [max, now] = [BigInt(m[3]), BigInt(m[4])];
	const staking = days >= 1 && days <= 18_250 && parts >= 1 && parts <= 18_250;
	if (decimals > 18 || now > max || !(staking || (!days && !parts))) return null;
	const [owner, title] = [m[1], m[7]];
	return { owner, symbol: name.toUpperCase(), title, decimals, max, now, days, parts };
}

/** The form somebody filled in for this, to try it once more. */
export function formOf(w: Wanted): Form {
	const amount = (n: bigint) => (n ? formatUnits(n, w.decimals).replaceAll(',', '') : '');
	return {
		...{ symbol: w.symbol, name: w.title, decimals: `${w.decimals}` },
		...{ max: amount(w.max), now: amount(w.now) },
		...(w.parts
			? { staking: 'yes', days: `${w.days}`, parts: `${w.parts}` }
			: { staking: 'no', days: '28', parts: '4' }),
		logo: ''
	};
}
