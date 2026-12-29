/**
 * Where the money is on a transaction that LEAVES Magi for Ethereum.
 *
 * The transaction list already had these rows — a swap settling on Ethereum,
 * a withdrawal through the bridge — and marked them CONFIRMED as soon as Magi
 * confirmed the call. That is the step BEFORE the money moves: the bridge
 * still has to spend out of its Ethereum vault, which takes minutes to an
 * hour. So the row said "confirmed" while nothing had arrived, which is the
 * same hole the inbound rows fill ([[altera-crosschain-status]]), seen from
 * the other side.
 *
 * This store holds one entry per such transaction, keyed by its Magi id, and
 * the rows read it to replace that CONFIRMED with where the payout actually
 * is.
 *
 * ## Cost
 *
 * Nothing runs unless the account HAS an outbound payout that is still
 * waiting: `refreshEthPayouts` returns on the first line otherwise, so an
 * account that never sends to Ethereum pays nothing
 * ([[altera-transactions-polling-cost]]). When one is waiting, a refresh is
 * one node page plus one Ethereum read per `confirmSpend` it has not seen
 * before, at most every `PAYOUT_REFRESH_MS`. A payout that has been found is
 * final: it is cached in localStorage and never looked up again.
 */
import { browser } from '$app/environment';
import { get, writable } from 'svelte/store';
import {
	CROSSCHAIN_STATUS_ENABLED,
	fetchVaultSpends
} from '$lib/magiTransactions/eth/crosschainDiscovery';
import {
	derivePayoutState,
	payoutKey,
	spendFor,
	spendKey,
	type OutboundTarget,
	type PayoutState,
	type VaultSpend
} from '$lib/magiTransactions/eth/ethPayout';

/** What one outbound transaction's row shows. */
export type EthPayout = {
	txId: string;
	/** Which op of that transaction owes the money. */
	opIndex: number;
	state: PayoutState;
	/** Waiting far longer than the bridge usually takes. */
	slow: boolean;
	/** Lower-case address being paid. */
	to: string;
	asset: 'eth' | 'usdc';
	/** Smallest units that actually arrived. Only set once `state` is 'sent'. */
	amount?: string;
	/** The Ethereum transaction that paid it. */
	ethTxHash?: string;
	/** `block:txIndex` of that spend, so no second row can claim it. */
	spendKey?: string;
};

export const ethPayoutStore = writable<Record<string, EthPayout>>({});

/** How often the vault is re-read, at most. */
export const PAYOUT_REFRESH_MS = 20 * 1000;

/**
 * How far back the vault is read. A payout that has not landed in two days is
 * not landing on its own, and reading further costs a node page per day. An older
 * row this browser did not see land can have been paid, so nothing is said about it.
 */
export const PAYOUT_LOOKBACK_MS = 48 * 60 * 60 * 1000;

const CACHE_KEY = 'altera-eth-payouts';

/** Payouts that have arrived survive a reload: they can never change again. */
export function readPayoutCache(): Record<string, EthPayout> {
	if (!browser) return {};
	try {
		const raw = localStorage.getItem(CACHE_KEY);
		const parsed: unknown = raw ? JSON.parse(raw) : {};
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		const out: Record<string, EthPayout> = {};
		for (const [id, row] of Object.entries(parsed as Record<string, EthPayout>)) {
			if (row?.state === 'sent' && row.txId) out[id] = row;
		}
		return out;
	} catch {
		return {};
	}
}

function writePayoutCache(rows: Record<string, EthPayout>) {
	if (!browser) return;
	try {
		const sent = Object.fromEntries(Object.entries(rows).filter(([, r]) => r.state === 'sent'));
		localStorage.setItem(CACHE_KEY, JSON.stringify(sent));
	} catch {
		/* private window or quota: the cache is an optimisation */
	}
}

let lastRefreshAt = 0;
let refreshing = false;

/**
 * Bring every outbound payout up to date.
 *
 * `targets` is what the transaction list found in the rows it already has, so
 * this adds no query of its own on the Magi side — only the bridge page that
 * says which spends have been proved.
 */
export async function refreshEthPayouts(
	targets: readonly OutboundTarget[],
	opts: { signal?: AbortSignal; now?: number; force?: boolean } = {}
): Promise<Record<string, EthPayout>> {
	if (!CROSSCHAIN_STATUS_ENABLED || !browser) return get(ethPayoutStore);
	const now = opts.now ?? Date.now();
	const held = { ...readPayoutCache(), ...get(ethPayoutStore) };
	// Only rows whose payout has not been seen to land can change.
	const waiting = targets.filter(
		(t) => held[payoutKey(t)]?.state !== 'sent' && t.timestampMs > now - PAYOUT_LOOKBACK_MS
	);
	if (waiting.length === 0) {
		// Still publish what the cache knows, so a reload shows it at once.
		const known = Object.fromEntries(
			targets.map((t) => [payoutKey(t), held[payoutKey(t)]]).filter(([, r]) => r)
		);
		if (Object.keys(known).length > 0) ethPayoutStore.set({ ...get(ethPayoutStore), ...known });
		return get(ethPayoutStore);
	}
	if (refreshing || (!opts.force && now - lastRefreshAt < PAYOUT_REFRESH_MS)) {
		return get(ethPayoutStore);
	}
	refreshing = true;
	try {
		const oldest = Math.min(...waiting.map((t) => t.timestampMs));
		const since = Math.max(oldest - 60_000, now - PAYOUT_LOOKBACK_MS);
		const spends = await fetchVaultSpends(since, { signal: opts.signal });
		lastRefreshAt = now;
		const next: Record<string, EthPayout> = { ...held };
		// Oldest target first, so when two withdrawals went to the same address
		// the first one takes the first payout.
		const inOrder = [...waiting].sort((a, b) => a.timestampMs - b.timestampMs);
		// A payout already given to one row is off the table for every other.
		const taken = new Set<string>(
			Object.values(held)
				.map((r) => r.spendKey)
				.filter((k): k is string => !!k)
		);
		for (const target of inOrder) {
			const spend: VaultSpend | null = spendFor(target, spends, taken);
			if (spend) taken.add(spendKey(spend));
			const derived = derivePayoutState({ target, spend, now });
			next[payoutKey(target)] = {
				txId: target.txId,
				opIndex: target.opIndex,
				state: derived.state,
				slow: derived.slow,
				to: target.to,
				asset: target.asset,
				amount: spend ? spend.amount.toString() : undefined,
				ethTxHash: spend?.txHash,
				spendKey: spend ? spendKey(spend) : undefined
			};
		}
		ethPayoutStore.set(next);
		writePayoutCache(next);
		return next;
	} catch (err) {
		console.warn('crosschain: the outbound payout refresh failed', err);
		return get(ethPayoutStore);
	} finally {
		refreshing = false;
	}
}

/** Drop everything: the page moved to another account. */
export function clearEthPayouts() {
	ethPayoutStore.set({});
	lastRefreshAt = 0;
}
