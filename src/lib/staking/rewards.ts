/**
 * What stakers earn (he-migration stake/main.go, token contract/reward.go): a token's
 * owner has it print so many units every so many hours, and the staking contract
 * shares them out by stake. The schedule is a row of the token that pays.
 *
 * Hive Engine calls this a mining pool. It draws up to 20 winners a round; here
 * everybody gets their share, which is what the draws come to.
 */
import { heFind, type HeFind } from '$lib/migrate/heNodes';
import { readState } from '$lib/migrate/state';
import { fetchTokenRegistry } from '$lib/tokens/customTokens';
import type { Call } from '$lib/magiTransactions/contractCalls';
import { stakerName, toUnits, type Staking } from './staking';

export type Schedule = { units: bigint; hours: number };
export type Reward = Schedule & {
	/** The token that pays, its contract. */
	token: string;
	label: string;
	decimals: number;
	/** Not cut off by the owner of the staked token (stop_reward). */
	running: boolean;
	/** What the account can collect now. */
	owed: bigint;
	/** Of what is printed, the part this account gets: 0 to 1. */
	share: number;
	/** Percent a year on what is staked. Only when a token pays its own stakers. */
	yearly: number | null;
};

/** The contract counts in parts of a unit this small. */
const SCALE = 10n ** 24n;
const big = (s: string | undefined) => (s && /^\d+$/.test(s) ? BigInt(s) : 0n);

/**
 * What a schedule row has printed by now, as both contracts count it. It ends (row[4]) at
 * what the max supply left when it was set.
 */
function printed(row: string[], now: number): bigint {
	const passed = BigInt(Math.max(0, Math.floor(now) - Number(big(row[2]))));
	const seconds = big(row[1]);
	const all = (seconds ? (big(row[0]) * passed) / seconds : 0n) + big(row[3]);
	return all < big(row[4]) ? all : big(row[4]);
}

export async function fetchRewards(s: Staking, did: string, now: number): Promise<Reward[]> {
	const who = stakerName(did);
	const mine = [`s|${who}`, `i|${who}`, `e|${who}`];
	const base = await readState(s.contract, ['pools', 'power', ...mine]);
	const tokens = base.pools?.split(',') ?? [];
	if (!tokens.length) return [];
	const [rows, schedules, registry] = await Promise.all([
		readState(
			s.contract,
			tokens.flatMap((t) => [`p|${t}`, `r|${t}|${who}`])
		),
		Promise.all(tokens.map((t) => readState(t, [`rw|${s.contract}`]))),
		fetchTokenRegistry()
	]);
	const power = mine.reduce((n, k) => n + big(base[k]), 0n);
	const all = big(base.power);
	return tokens.flatMap((token, i) => {
		const known = registry.find((r) => r.contractId === token);
		if (!known) return []; // an amount without its decimals says nothing
		const [seen, each, on] = (rows[`p|${token}`] ?? '').split('|');
		const [was, owed] = (rows[`r|${token}|${who}`] ?? '').split('|');
		const row = (schedules[i][`rw|${s.contract}`] ?? '').split('|');
		const made = printed(row, now);
		const more = on === '1' && all ? made - big(seen) : 0n;
		const unit = big(each) + (more > 0n ? (more * SCALE) / all : 0n);
		const units = on === '1' && made < big(row[4]) ? big(row[0]) : 0n;
		const hours = Number(big(row[1])) / 3600;
		return {
			token,
			label: known.label,
			decimals: known.decimals,
			running: on === '1',
			units,
			hours,
			owed: (big(owed) + (unit - big(was)) * power) / SCALE,
			share: all ? Number((power * 1_000_000n) / all) / 1_000_000 : 0,
			yearly:
				token === s.token && all && hours
					? ((Number(units) * 8760) / hours / Number(all)) * 100
					: null
		};
	});
}

export const collectCalls = (s: Staking, token: string, did: string): Call[] => [
	{ contract: s.contract, action: 'claim_reward', payload: `${token}|${stakerName(did)}` }
];

/** The owner of `token` says what stakers of a contract earn from now on. */
const setCall = (token: string, stake: string, r: Schedule): Call => ({
	contract: token,
	action: 'set_reward',
	payload: `${stake}|${r.units}|${r.hours}`
});
/** `payer`: the name of another token from Hive Engine, or '' for the staked one. */
const addCall = (stake: string, payer: string): Call => ({
	contract: stake,
	action: 'add_reward',
	payload: payer
});

/**
 * Ends what a token pays to a staking contract without giving that contract a turn
 * (hours 0): one with other code could refuse, or use up all the RC. Never for a sound
 * one: it would go on sharing out by its copy until somebody syncs.
 */
export const endRewardCalls = (s: Staking): Call[] => [
	setCall(s.token, s.contract, { units: 0n, hours: 0 })
];

/** The token hands a changed schedule to the staking contract itself. */
export const setRewardCalls = (s: Staking, r: Schedule, rewards: Reward[]): Call[] => {
	const running = rewards.some((x) => x.token === s.token && x.running);
	const set = setCall(s.token, s.contract, r);
	return running ? [set] : [set, addCall(s.contract, '')];
};

// ---- what comes over from Hive Engine ----

type MiningPool = {
	minedToken: string;
	lotteryWinners: number;
	lotteryIntervalHours: number;
	lotteryAmount: string;
	tokenMiners: Array<{ symbol: string }>;
	nftTokenMiner?: unknown;
	externalContract?: string;
};
export type HeReward = Schedule & { pays: string; staked: string; decimals: number };

/** A round there gives every winner the same, rounded to the token's decimals. */
export function perRound(p: MiningPool, decimals: number): bigint {
	const all = toUnits(String(p.lotteryAmount), decimals) ?? 0n;
	const n = BigInt(p.lotteryWinners);
	return ((2n * all + n) / (2n * n)) * n;
}

/**
 * The running reward pools on Hive Engine that this token pays for, or whose stakers
 * are this token's. `other`: how many there are that pay for NFTs or pool shares,
 * neither of which comes over.
 */
export async function heRewards(
	symbol: string,
	find: HeFind = heFind
): Promise<{ stakers: HeReward[]; other: number }> {
	const [paid, staked] = await Promise.all([
		find<MiningPool>('mining', 'pools', { minedToken: symbol, active: true }),
		find<MiningPool>('mining', 'pools', { 'tokenMiners.symbol': symbol, active: true })
	]);
	const pools = [...paid, ...staked.filter((p) => p.minedToken !== symbol)];
	const simple = pools.filter(
		(p) => p.tokenMiners?.length === 1 && !p.nftTokenMiner && !p.externalContract
	);
	const symbols = [...new Set(simple.map((p) => p.minedToken))];
	const tokens = symbols.length
		? await find<{ symbol: string; precision: number }>('tokens', 'tokens', {
				symbol: { $in: symbols }
			})
		: [];
	const stakers: HeReward[] = [];
	for (const p of simple) {
		const decimals = tokens.find((t) => t.symbol === p.minedToken)?.precision;
		if (decimals === undefined) throw new Error('Hive Engine did not answer.');
		const [pays, staked, hours] = [p.minedToken, p.tokenMiners[0].symbol, p.lotteryIntervalHours];
		const units = perRound(p, decimals);
		const same = stakers.find((r) => r.pays === pays && r.staked === staked);
		if (!same) stakers.push({ pays, staked, units, hours, decimals });
		else {
			// Two pools of one pair: here a token has one schedule for a staking contract.
			const h = Math.max(same.hours, hours);
			const to = (u: bigint, every: number) => (u * BigInt(h)) / BigInt(every);
			same.units = to(same.units, same.hours) + to(units, hours);
			same.hours = h;
		}
	}
	return { stakers, other: pools.length - simple.length };
}

const magiName = (symbol: string) => symbol.toLowerCase().replaceAll('.', '');

/**
 * What goes with the last signature of a migration, so that rewards run on without a
 * break in what stakers see. Of two tokens in one pool the one that comes over second
 * starts it. Both calls need the owner of the token they go to, so a pool of two
 * issuers is left out: `later` says which.
 */
export async function rewardCalls(
	m: { list: string; symbol: string; token?: string; stake?: string },
	me: string,
	rewards: HeReward[]
): Promise<{ calls: Call[]; starts: HeReward[]; later: HeReward[] }> {
	const out = { calls: [] as Call[], starts: [] as HeReward[], later: [] as HeReward[] };
	const ours = { token: m.token, stake: m.stake };
	for (const r of rewards) {
		const at = async (symbol: string): Promise<{ token?: string; stake?: string }> => {
			if (symbol === m.symbol) return ours;
			const n = magiName(symbol);
			const row = await readState(m.list, [`f|${n}`, `s|${n}`]);
			const token = row[`f|${n}`];
			if (!token || (await readState(token, ['owner'])).owner !== `hive:${me}`) return {};
			return { token, stake: row[`s|${n}`] };
		};
		const [payer, held] = await Promise.all([at(r.pays), at(r.staked)]);
		if (!payer.token || !held.stake) {
			out.later.push(r);
			continue;
		}
		out.calls.push(
			setCall(payer.token, held.stake, r),
			addCall(held.stake, r.pays === r.staked ? '' : magiName(r.pays))
		);
		out.starts.push(r);
	}
	return out;
}
