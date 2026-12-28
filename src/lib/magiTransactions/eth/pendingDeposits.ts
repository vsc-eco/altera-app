/**
 * Deposits and Ethereum-paid swaps this browser has sent and not yet seen
 * arrive — the record behind "you already have one of these in flight".
 *
 * ## Why
 *
 * A deposit paid from Ethereum reaches Magi about 30 minutes later: Ethereum
 * finality (~13-15 min), then the operator batches header proofs for up to 10
 * minutes and proves them, then the credit. Nothing on Magi moves in the
 * meantime, so the screen that sent it looks exactly like a screen that failed,
 * and people send it again. On 2026-12-26/27 one wallet sent 24 USDC->HIVE
 * swaps in 24 hours, often two or three within minutes and with the SAME
 * `min_amount_out`: the first swap moved a shallow pool's price, the copies
 * missed that minimum, and each copy went back to Ethereum about 0.4 USDC
 * lighter while the bridge paid for two proofs of it.
 *
 * ## What it is, and what it is not
 *
 * localStorage, keyed by the Ethereum wallet that signed. It is a reminder, not
 * a lock: the user can always send anyway, and a browser that has forgotten
 * (another device, cleared site data) simply does not warn. Nothing on chain
 * depends on it.
 *
 * An entry stops warning after `PENDING_GUARD_MS` (45 min — half again the
 * 30-minute wait, so a slow proof is still covered) and is forgotten entirely
 * after `PENDING_TTL_MS` (2 h). Both ends matter: too short and the guard
 * misses the resend it exists for; kept forever and the screen nags about a
 * deposit that arrived long ago.
 *
 * ## Credited
 *
 * A PLAIN deposit is seen to arrive by the asset's Magi balance rising by what
 * the bridge owes it (`creditedByBalance`), which is why `balanceAtSend` and
 * `net` are stored. A deposit routed into a SWAP cannot be seen that way — the
 * input asset is never credited, the output can land on Hive, Ethereum or
 * another account entirely, and today's bridge writes no log for a swap-routed
 * deposit at all (account-mapping `deposit_log.go`: "a deposit routed into a
 * swap is recorded by the router's swap"; the `sw=1` line that would fix it is
 * committed but not deployed). So a swap's entry simply ages out, and the user
 * can dismiss it by hand. Erring towards keeping an entry is deliberate: a
 * stale entry costs one extra click, a missing one costs a failed swap.
 *
 * The pure half takes `now` and a list; only `pendingEvmDeposits` and the
 * mutators touch storage.
 */
import { browser } from '$app/environment';
import { get, writable } from 'svelte/store';
import { EVM_DEPOSIT_ETA_MINUTES } from '$lib/constants';

/** A deposit or Ethereum-paid swap waiting on the bridge. */
export type PendingEvmDeposit = {
	/** The Ethereum address that signed it, lower-cased ('' when unknown). */
	wallet: string;
	/** Its L1 transaction hash. The identity of the entry. */
	txHash: string;
	/** `Coin.value`: 'eth' or 'usdc'. */
	asset: string;
	/** What left the wallet, in the asset's smallest units. */
	amount: number;
	/** What the bridge should credit or swap: the amount less the proving fee. */
	net: number;
	/** When it was sent, epoch ms. */
	sentAt: number;
	kind: 'deposit' | 'swap';
	/** Who it credits (a plain deposit) or pays out to (a swap), for the row. */
	to?: string;
	/** The credited account's Magi balance in this asset when it was sent, in
	 *  smallest units; a plain deposit has arrived once the balance passes
	 *  `balanceAtSend + net`. Absent for a swap, which cannot be seen this way. */
	balanceAtSend?: number;
};

/** Where the list lives. One key for every EVM-paid send. */
export const PENDING_EVM_DEPOSITS_KEY = 'altera-pending-evm-deposits';

/** How long a sent deposit warns the next one. */
export const PENDING_GUARD_MS = 45 * 60 * 1000;
/** How long it is remembered at all. */
export const PENDING_TTL_MS = 2 * 60 * 60 * 1000;

/** Minutes since it was sent, never negative (a clock that moved backwards). */
export function minutesSince(entry: PendingEvmDeposit, now: number): number {
	return Math.max(0, Math.floor((now - entry.sentAt) / 60_000));
}

/**
 * About how many minutes are left of the ~30 the bridge takes, for the status
 * row. 0 once it is overdue, which the row words as "any minute now" rather
 * than claiming it has arrived: only the balance can say that.
 */
export function minutesLeft(entry: PendingEvmDeposit, now: number): number {
	return Math.max(0, EVM_DEPOSIT_ETA_MINUTES - minutesSince(entry, now));
}

/** Whether a stored list entry is one of ours and usable. */
function isEntry(v: unknown): v is PendingEvmDeposit {
	if (!v || typeof v !== 'object') return false;
	const e = v as Partial<PendingEvmDeposit>;
	return (
		typeof e.txHash === 'string' &&
		e.txHash.length > 0 &&
		typeof e.asset === 'string' &&
		typeof e.sentAt === 'number' &&
		Number.isFinite(e.sentAt) &&
		(e.kind === 'deposit' || e.kind === 'swap')
	);
}

/** Drops what is older than the TTL, newest first. */
export function prunePending(list: PendingEvmDeposit[], now: number): PendingEvmDeposit[] {
	return list
		.filter((e) => isEntry(e) && now - e.sentAt < PENDING_TTL_MS)
		.sort((a, b) => b.sentAt - a.sentAt);
}

/**
 * The entries that should warn `wallet` right now: its own, inside the guard
 * window. An unknown wallet ('') matches nothing — warning about someone
 * else's deposit is worse than not warning.
 */
export function pendingForWallet(
	list: PendingEvmDeposit[],
	wallet: string | null | undefined,
	now: number
): PendingEvmDeposit[] {
	const key = (wallet ?? '').toLowerCase();
	if (!key) return [];
	return prunePending(list, now).filter(
		(e) => e.wallet === key && now - e.sentAt < PENDING_GUARD_MS
	);
}

/**
 * Whether a plain deposit has landed, by the balance it was sent to.
 * `balanceNow` and `balanceAtSend` are both smallest units of `asset` on Magi.
 * A swap, or an entry stored before this was recorded, is never credited this
 * way — it ages out instead.
 */
export function creditedByBalance(entry: PendingEvmDeposit, balanceNow: number): boolean {
	if (entry.kind !== 'deposit' || entry.balanceAtSend == null || entry.net <= 0) return false;
	return balanceNow >= entry.balanceAtSend + entry.net;
}

function read(): PendingEvmDeposit[] {
	if (!browser) return [];
	try {
		const raw = localStorage.getItem(PENDING_EVM_DEPOSITS_KEY);
		const parsed: unknown = raw ? JSON.parse(raw) : [];
		return Array.isArray(parsed) ? prunePending(parsed.filter(isEntry), Date.now()) : [];
	} catch {
		// Unreadable or someone else's data: start clean rather than throw on a
		// screen whose job is to send money.
		return [];
	}
}

function write(list: PendingEvmDeposit[]) {
	if (!browser) return;
	try {
		localStorage.setItem(PENDING_EVM_DEPOSITS_KEY, JSON.stringify(list));
	} catch {
		/* private window, blocked site data, quota: the guard is a nicety */
	}
}

/** Everything this browser is waiting on, newest first. */
export const pendingEvmDeposits = writable<PendingEvmDeposit[]>(read());

function put(list: PendingEvmDeposit[]) {
	const pruned = prunePending(list, Date.now());
	write(pruned);
	pendingEvmDeposits.set(pruned);
}

/**
 * Remember a deposit or Ethereum-paid swap that has just been broadcast.
 * Replaces an entry with the same hash, so a re-render cannot double it.
 */
export function recordPendingDeposit(entry: PendingEvmDeposit) {
	const wallet = (entry.wallet ?? '').toLowerCase();
	put([{ ...entry, wallet }, ...get(pendingEvmDeposits).filter((e) => e.txHash !== entry.txHash)]);
}

/** Forget one: it arrived, or the user said they have it. */
export function clearPendingDeposit(txHash: string) {
	put(get(pendingEvmDeposits).filter((e) => e.txHash !== txHash));
}

/** Drop what has aged out. Cheap, and safe to call on every render. */
export function prunePendingDeposits() {
	const now = Date.now();
	const list = get(pendingEvmDeposits);
	const pruned = prunePending(list, now);
	if (pruned.length !== list.length) put(pruned);
}

/**
 * Forget every plain deposit of `asset` that the balance says has arrived.
 * Called by the screens as balances poll in; a swap is left alone.
 */
export function clearCreditedDeposits(asset: string, account: string, balanceNow: number) {
	const list = get(pendingEvmDeposits);
	const kept = list.filter(
		(e) => !(e.asset === asset && e.to === account && creditedByBalance(e, balanceNow))
	);
	if (kept.length !== list.length) put(kept);
}
