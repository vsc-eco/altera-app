/**
 * What a step needs, looked at before the wallet opens. A call that starts with too few
 * RC fails and takes what was left, so nothing is signed that would.
 */
import type { Operation } from '@hiveio/dhive';
import { RC_ASIDE } from '$lib/calc';
import { vscQuery } from '$lib/vscQuery';
import { getHbdAssetName, getHiveAssetName } from '../../client';
import { DHive } from './dhive';
import { inTime } from './inTime';
import type { L2Result } from './l2Result';
import { Problem, type Fix } from './problem';

/** Hive blocks in a day, and the blocks used RC take to come back (params.RC_RETURN_PERIOD). */
const DAY = 28_800;
const RC_RETURN = 5 * DAY;
/** Used RC are written down once in so many blocks, at a multiple of it (params.go SlotLength). */
const SLOT = 10;

const fromHive = <T>(answer: Promise<T>) => inTime(answer, 'Hive');

export type Funds = {
	/** RC on Magi now. */
	rc: number;
	/** HBD on Magi and in the Hive wallet. */
	magiHbd: number;
	hiveHbd: number;
	hive: number;
};

export async function hiveWallet(me: string): Promise<{ hbd: number; hive: number }> {
	const [a] = await fromHive(DHive.database.getAccounts([me]));
	if (!a) throw new Error('Hive did not answer.');
	return { hbd: parseFloat(String(a.hbd_balance)), hive: parseFloat(String(a.balance)) };
}

/** What an account has. `did` is an address on Magi; only a Hive account has a Hive wallet. */
export async function fundsOf(did: string): Promise<Funds> {
	const me = /^hive:(.+)$/.exec(did)?.[1];
	const [magi, wallet] = await Promise.all([
		vscQuery<{
			getAccountRC: { amount: number } | null;
			getAccountBalance: { hbd: number } | null;
		}>(
			`query Funds($a: String!) {
				getAccountRC(account: $a) { amount }
				getAccountBalance(account: $a) { hbd }
			}`,
			{ a: did }
		),
		me ? hiveWallet(me) : { hbd: 0, hive: 0 }
	]);
	return {
		rc: Number(magi.getAccountRC?.amount ?? 0),
		magiHbd: Number(magi.getAccountBalance?.hbd ?? 0) / 1000,
		hiveHbd: wallet.hbd,
		hive: wallet.hive
	};
}

async function magiBlock(): Promise<number> {
	const head = await vscQuery<{ localNodeInfo: { last_processed_block: number } }>(
		`query Head { localNodeInfo { last_processed_block } }`,
		{}
	);
	return Number(head.localNodeInfo.last_processed_block);
}

/**
 * All the RC an account has used and not got back, `debt`, and the part of the 5 days that
 * is over since, `back`. The node counts them only up to what the account can have now
 * (go-vsc-node rc-system.go EffectiveFrozenBal), so HBD that left Magi after their RC were
 * used hide a part. They are all back exactly 5 days after the last use, the node answers
 * for heights to come, and at the last use it shows them all.
 */
async function usedRc(did: string): Promise<{ max: number; debt: number; back: number }> {
	const at = async (heights: number[]) => {
		const r = await vscQuery<Record<string, { amount: number; max_rcs: number }>>(
			`query RcOver($a: String!) { ${heights
				.map((h) => `h${h}: getAccountRC(account: $a, height: ${h}) { amount max_rcs }`)
				.join(' ')} }`,
			{ a: did }
		);
		return heights.map((h) => {
			const { amount, max_rcs } = r[`h${h}`];
			return { max: Number(max_rcs), used: Number(max_rcs) - Number(amount) };
		});
	};
	const now = await magiBlock();
	const [{ max, used }] = await at([now]);
	if (used <= 0) return { max, debt: 0, back: 1 };
	// Not all back at `from`, all back at `to`. A question can have 30 heights (the node's limit is 100 fields).
	let from = Math.floor(now / SLOT) * SLOT;
	let to = from + RC_RETURN;
	while (to - from > SLOT) {
		const step = Math.ceil((to - from) / 30 / SLOT) * SLOT;
		const heights: number[] = [];
		for (let h = from + step; h < to; h += step) heights.push(h);
		const i = (await at(heights)).findIndex((x) => x.used <= 0);
		from = i < 0 ? heights[heights.length - 1] : (heights[i - 1] ?? from);
		if (i >= 0) to = heights[i];
	}
	const last = to - RC_RETURN;
	const [then] = await at([last]);
	return { max, debt: then.used, back: Math.max(0, now - last) / RC_RETURN };
}

/** Whole HBD more on Magi that make so many RC there at once, for each number in `need`. */
export async function hbdMore(did: string, need: number[], have: number): Promise<number[]> {
	const plain = need.map((rc) => Math.max(0, Math.ceil((rc - have) / 1000)));
	const u = await usedRc(did).catch(() => null);
	if (!u) return plain;
	return need.map((rc, i) => {
		// What the account has to be able to have, while that is under the debt, and over it.
		const under = rc / u.back;
		const max = under <= u.debt ? under : rc + u.debt * (1 - u.back);
		return Math.max(plain[i], Math.ceil((max - u.max) / 1000));
	});
}

/**
 * When the account has this many RC without doing anything, or null if it never does.
 * The node answers for heights that are still to come.
 */
export async function rcEnoughAt(did: string, need: number): Promise<Date | null> {
	const now = await magiBlock();
	const at = async (blocks: number) => {
		const r = await vscQuery<{ getAccountRC: { amount: number } | null }>(
			`query RcAt($a: String!, $h: Uint64!) { getAccountRC(account: $a, height: $h) { amount } }`,
			{ a: did, h: now + blocks }
		);
		return Number(r.getAccountRC?.amount ?? 0);
	};
	const [first, last] = await Promise.all([at(0), at(RC_RETURN)]);
	if (last < need) return null;
	// They come back evenly.
	const blocks = Math.ceil((RC_RETURN * Math.max(0, need - first)) / Math.max(1, last - first));
	return new Date(Date.now() + blocks * 3000);
}

const n = (x: number) => Math.ceil(x).toLocaleString('en-US');
/** "today at 18:20" or "27 Dec at 18:20" */
export const onDay = (d: Date) => {
	const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
	return d.toDateString() === new Date().toDateString()
		? `today at ${time}`
		: `on ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} at ${time}`;
};

/**
 * Too few RC on Magi: how many HBD would do, and when it is enough by itself.
 * `need` is the step now, `all` everything still to come, if more is known.
 */
export async function shortOfRc(
	did: string,
	need: number,
	have: number,
	all = need
): Promise<Problem> {
	const hbd = getHbdAssetName();
	const [funds, ready, [for1, all1]] = await Promise.all([
		fundsOf(did).catch(() => null),
		rcEnoughAt(did, need).catch(() => undefined),
		hbdMore(did, [need, all], have)
	]);
	const forAll = Math.max(for1, all1);
	const plain = Math.ceil((need - have) / 1000);
	const facts = `Nothing was sent. It needs ${n(need)} RC, and you have ${n(have)}.`;
	const yours = `They stay yours, and you can take them out again later.`;
	const wait = ready ? ` Or wait: it is enough ${onDay(ready)}.` : '';
	const why =
		`RC are what a call on Magi uses. They come from the ${hbd} you have there, 1,000 for each, and used ones come back within 5 days.` +
		(for1 > plain
			? ` Why ${for1} ${hbd} and not ${plain}: some ${hbd} left your Magi account after their RC were used, and what comes in covers those first.`
			: '');
	const say = (text: string, fix: Fix) =>
		new Problem('Not enough RC on Magi for this step.', `${facts} ${text}${wait}`, fix, false, why);
	if (!did.startsWith('hive:'))
		return say(`${for1} ${hbd} more on Magi are enough. ${yours}`, {
			kind: 'open',
			href: '/swap',
			label: `Swap to ${hbd} on Magi`
		});
	const own = funds?.hiveHbd ?? Infinity;
	if (own >= for1) {
		const put = own >= forAll ? forAll : for1;
		const what = put > for1 ? 'for all that is left here' : '';
		return say(`${put} ${hbd} more on Magi are enough${what && ' ' + what}. ${yours}`, {
			kind: 'topUp',
			hbd: put,
			needRc: need
		});
	}
	return say(
		`That takes ${for1} ${hbd} more on Magi, and your Hive wallet has ${own.toFixed(3)}.`,
		{
			kind: 'open',
			href: '/swap',
			label: `Get ${hbd}`
		}
	);
}

/** RC these calls may use, against what the account has. Throws what to do about it. */
export async function enoughRc(did: string, need: number[], have: number, all = 0): Promise<void> {
	const sum = need.reduce((a, b) => a + b, 0) + RC_ASIDE;
	if (have < sum) throw await shortOfRc(did, sum, have, Math.max(sum, all));
}

/**
 * A fee is paid from the Hive wallet, and people often have their HBD on Magi. Hive that
 * does not answer stops nobody: the wallet would say it as well. `next`: the RC that what
 * comes after may take. Below that it is said that HBD that leaves Magi takes RC along.
 */
export async function enoughHbd(
	me: string,
	need: number,
	what: string,
	next = 3000
): Promise<void> {
	const did = `hive:${me}`;
	const wallet = await hiveWallet(me).catch(() => null);
	if (!wallet || wallet.hbd >= need) return;
	const hbd = getHbdAssetName();
	const short = Math.ceil((need - wallet.hbd) * 1000) / 1000;
	const funds = await fundsOf(did).catch(() => null);
	const title = `Your Hive wallet has ${wallet.hbd.toFixed(3)} ${hbd}. The fee for ${what} is ${need.toFixed(3)}.`;
	if (!funds || funds.magiHbd < short)
		throw new Problem(
			title,
			funds && funds.magiHbd >= 0.001
				? `Nothing was sent. With the ${funds.magiHbd.toFixed(3)} ${hbd} you have on Magi, ${(short - funds.magiHbd).toFixed(3)} ${hbd} are missing. Get them on Hive or on Magi, then go on here. What is on Magi comes over with one click.`
				: `Nothing was sent. Put ${short.toFixed(3)} ${hbd} more into the Hive wallet of @${me}, then go on here. The page stays where it is.`,
			{ kind: 'open', href: '/swap', label: `Get ${hbd}` }
		);
	const left = Math.max(0, funds.rc - short * 1000 - 200);
	throw new Problem(
		title,
		`Nothing was sent. You have ${funds.magiHbd.toFixed(3)} ${hbd} on Magi, but the fee is paid from the Hive wallet. ` +
			`One click brings ${short.toFixed(3)} ${hbd} over, which takes some minutes.` +
			(left < next
				? ` Careful: their RC go with them, and ${n(left)} are left for the next steps. The rest comes back within 5 days.`
				: ''),
		{ kind: 'toHive', hbd: short, needHbd: need }
	);
}

/**
 * A node that is behind Hive shows steps that are done already, and would let them pass
 * once more. Hive that does not answer stops nobody.
 */
export async function nodeIsCurrent(block: number): Promise<void> {
	const late = await blocksBehind(block);
	if (late && late > LATE) throw behind(late, 'Nothing was sent.');
}

const LATE = 60;
/** Null when Hive does not answer. */
export async function blocksBehind(block: number): Promise<number | null> {
	const props = await fromHive(DHive.database.getDynamicGlobalProperties()).catch(() => null);
	return props && block ? props.head_block_number - block : null;
}
const behind = (late: number, first: string) =>
	new Problem(
		`The Magi node this page reads is ${late < 2400 ? `${Math.round(late / 20)} minutes` : `${Math.round(late / 1200)} hours`} behind.`,
		`${first} It catches up by itself, or you pick another one.`,
		{ kind: 'open', href: '/preferences', label: 'Pick another node' }
	);

/** Hive takes a transaction within a minute or never. The rest is for a slow node. */
const LOST = 6 * 60_000;
/**
 * Whether a signature came to nothing and can be given once more: Magi has read what Hive
 * took since, and does not know it. A node that is behind only looks like that, and whoever
 * signs again then pays twice. So that throws, and no answer from Hive means no.
 */
export async function neverTaken(signedAt: number, result: L2Result): Promise<boolean> {
	if (result.state !== 'pending' || !result.unseenAt || Date.now() - signedAt <= LOST) return false;
	const late = await blocksBehind(result.unseenAt);
	if (late === null) return false;
	if (late > LATE)
		throw behind(late, 'What you signed shows here once it has caught up. Do not sign it again.');
	return true;
}

// ---- Hive's own credits ----

type Curve = { coeff_a: string | number; coeff_b: string | number; shift: number };
type Two = { bytes: bigint; time: bigint };
type Prices = { bytes: Curve; time: Curve; pool: Two; regen: Two };

let prices: Promise<Prices> | null = null;
function hivePrices(): Promise<Prices> {
	return (prices ??= (async () => {
		const [params, pools, stats, props] = await fromHive(
			Promise.all([
				DHive.call('rc_api', 'get_resource_params', {}),
				DHive.call('rc_api', 'get_resource_pool', {}),
				DHive.call('rc_api', 'get_rc_stats', {}),
				DHive.database.getDynamicGlobalProperties()
			])
		);
		const curve = (what: string): Curve => params.resource_params[what].price_curve_params;
		const pool = (what: string) => BigInt(pools.resource_pool[what].pool);
		const vests = BigInt(String(props.total_vesting_shares).split(' ')[0].replace('.', ''));
		// Each resource is priced by its share of what everybody's RC bring back, in 1/10,000
		// (hived rc_pool_object get_weight). Measured on the testnet: without it 40% too much.
		const share = (what: string) =>
			((vests / BigInt(RC_RETURN)) *
				BigInt(stats.rc_stats.share[params.resource_names.indexOf(what)])) /
			10_000n;
		return {
			bytes: curve('resource_history_bytes'),
			time: curve('resource_execution_time'),
			pool: { bytes: pool('resource_history_bytes'), time: pool('resource_execution_time') },
			regen: { bytes: share('resource_history_bytes'), time: share('resource_execution_time') }
		};
	})().catch((err) => {
		prices = null;
		throw err;
	}));
}

/** hived rc: compute_cost of resource_credits.cpp. */
function price(c: Curve, pool: bigint, regen: bigint, count: bigint): bigint {
	const top = (((regen * BigInt(c.coeff_a)) >> BigInt(c.shift)) + 1n) * count;
	return top / (BigInt(c.coeff_b) + (pool > 0n ? pool : 0n)) + 1n;
}

/** Bytes of a transaction with these operations, a little more than it has. */
const bytesOf = (ops: Operation[]) =>
	150 + ops.reduce((sum, op) => sum + new TextEncoder().encode(JSON.stringify(op[1])).length, 0);

export type HiveRoom = { need: bigint; have: bigint; max: bigint; perHive: number; hive: number };

/** What these operations cost in Hive's own credits, and what the account has of them. */
export async function hiveRoom(me: string, ops: Operation[]): Promise<HiveRoom> {
	const [p, rc, props, wallet] = await Promise.all([
		hivePrices(),
		fromHive(DHive.call('rc_api', 'find_rc_accounts', { accounts: [me] })),
		fromHive(DHive.database.getDynamicGlobalProperties()),
		hiveWallet(me)
	]);
	const a = rc.rc_accounts[0];
	const max = BigInt(a.max_rc);
	const since = BigInt(
		Math.max(0, Math.floor(Date.now() / 1000) - Number(a.rc_manabar.last_update_time))
	);
	const back = BigInt(a.rc_manabar.current_mana) + (max * since) / BigInt(RC_RETURN * 3);
	const vestsPerHive =
		parseFloat(String(props.total_vesting_shares)) /
		parseFloat(String(props.total_vesting_fund_hive));
	const need =
		price(p.bytes, p.pool.bytes, p.regen.bytes, BigInt(bytesOf(ops))) +
		price(p.time, p.pool.time, p.regen.time, BigInt(101_000 + 1_600 * ops.length));
	return {
		need: (need * 11n) / 10n,
		have: back > max ? max : back,
		max,
		perHive: vestsPerHive * 1e6,
		hive: wallet.hive
	};
}

/**
 * Hive limits what an account can write by its Hive Power, and a batch of balances is long:
 * a small project's account may not have the room. A node that does not answer stops
 * nobody: Hive decides.
 */
export async function enoughHiveRoom(me: string, ops: Operation[]): Promise<void> {
	const r = await hiveRoom(me, ops).catch(() => null);
	if (!r || r.have >= r.need) return;
	const title = `Hive has no room for this from @${me} now.`;
	const nothing = 'Nothing was sent and nothing was paid.';
	const why =
		'Every account can write only so much on Hive, by its Hive Power, and it fills up again within 5 days. This is not about RC on Magi.';
	if (r.max >= r.need) {
		const seconds = (Number(r.need - r.have) / Number(r.max)) * RC_RETURN * 3;
		const at = onDay(new Date(Date.now() + seconds * 1000));
		throw new Problem(
			title,
			`${nothing} There is room again ${at}, by itself.`,
			{ kind: 'again' },
			false,
			why
		);
	}
	const hive = Math.ceil((Number(r.need - r.max) / r.perHive) * 1.05 * 10) / 10;
	const unit = getHiveAssetName();
	throw new Problem(
		title,
		`${nothing} This account needs about ${hive.toLocaleString('en-US')} ${unit} more as Hive Power. It stays yours; Hive pays it back over 13 weeks when you power down. Somebody can also delegate it to you.`,
		r.hive >= hive
			? { kind: 'powerUp', hive }
			: { kind: 'open', href: '/swap', label: `Get ${unit}` },
		false,
		why
	);
}
