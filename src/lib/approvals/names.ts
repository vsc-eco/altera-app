/**
 * What the list contract lacks against Hive Engine now: tokens that are newer than the
 * reservations, and tokens that changed hands. Until magi.dao signs, their issuers cannot
 * move them. The same rules as he-migration `names.Behind`, which tells the members.
 *
 * Read from Hive Engine and the chain by the member's own browser: what gets signed does
 * not come from a server of ours.
 */
import { heFind, PAGE } from '$lib/migrate/heNodes';
import type { Call } from '$lib/magiTransactions/contractCalls';
import { readState } from '$lib/migrate/state';
import { DEX_ROUTER_CONTRACT_ID } from '../../client';

export type Row = { symbol: string; issuer: string; was?: string };

/** Keys per question, the node's limit. */
const KEYS = 100;
/** Bytes of one `reserve`. */
const PAYLOAD = 7_000;

const nameOf = (symbol: string) => symbol.replaceAll('.', '').toLowerCase();

async function allTokens(): Promise<Row[]> {
	const out: Row[] = [];
	for (let last = 0; ; ) {
		const page = await heFind<Row & { _id: number }>('tokens', 'tokens', { _id: { $gt: last } });
		out.push(...page.map(({ symbol, issuer }) => ({ symbol, issuer })));
		if (page.length < PAGE) return out;
		const top = Math.max(...page.map((t) => t._id));
		if (!(top > last)) throw new Error('Hive Engine did not answer. Trying again.');
		last = top;
	}
}

async function readMany(contract: string, keys: string[]) {
	const parts: string[][] = [];
	for (let i = 0; i < keys.length; i += KEYS) parts.push(keys.slice(i, i + KEYS));
	const out: Record<string, string | undefined> = {};
	// Some at a time: a public node is asked, and there are dozens of parts.
	for (let i = 0; i < parts.length; i += 6)
		Object.assign(
			out,
			...(await Promise.all(parts.slice(i, i + 6).map((p) => readState(contract, p))))
		);
	return out;
}

export async function behind(): Promise<{ list: string; fresh: Row[]; moved: Row[] }> {
	const { 'lst-he': list = '', 'lst-open': open } = await readState(DEX_ROUTER_CONTRACT_ID, [
		'lst-he',
		'lst-open'
	]);
	const none = { list, fresh: [], moved: [] };
	if (!list || !open) return none;
	const tokens = (await allTokens()).filter(
		(t) =>
			/^[a-z0-9]{1,16}$/.test(nameOf(t.symbol)) &&
			t.symbol === t.symbol.toUpperCase() &&
			/^[a-z][a-z0-9.-]{2,15}$/.test(t.issuer) &&
			!/^SWAP\.|\.SWAP$/.test(t.symbol)
	);
	if (!tokens.length) return none;
	const names = tokens.map((t) => nameOf(t.symbol));
	const reserved = await readMany(
		list,
		names.map((n) => `r|${n}`)
	);
	const stateOf = (t: Row) => (t.symbol.includes('.') ? `${t.issuer}|${t.symbol}` : t.issuer);
	const off = tokens.filter((t) => reserved[`r|${nameOf(t.symbol)}`] !== stateOf(t));
	if (!off.length) return none;
	const [taken, router] = await Promise.all([
		readMany(
			list,
			off.flatMap((t) => [`c|${nameOf(t.symbol)}`, `f|${nameOf(t.symbol)}`])
		),
		readMany(
			DEX_ROUTER_CONTRACT_ID,
			off.flatMap((t) => [`asset-${nameOf(t.symbol)}`, `lst-block-${nameOf(t.symbol)}`])
		)
	]);
	const out = { list, fresh: [] as Row[], moved: [] as Row[] };
	for (const t of off) {
		const n = nameOf(t.symbol);
		if (router[`asset-${n}`] || taken[`c|${n}`] || taken[`f|${n}`]) continue;
		const [was, dotted] = (reserved[`r|${n}`] ?? '').split('|');
		if (!was) {
			// A blocked name without a reservation stays on Hive Engine.
			if (!router[`lst-block-${n}`]) out.fresh.push(t);
		} else if ((dotted || n.toUpperCase()) === t.symbol) out.moved.push({ ...t, was });
	}
	return out;
}

/** One call for these rows, as many as fit, and how many those are. */
export function reserve(list: string, rows: Row[]): { call: Call; count: number } {
	let payload = '';
	let count = 0;
	for (const { symbol, issuer } of rows) {
		const next = `${payload}${payload ? ',' : ''}${symbol}:${issuer}`;
		if (next.length > PAYLOAD) break;
		[payload, count] = [next, count + 1];
	}
	return { call: { contract: list, action: 'reserve', payload }, count };
}
