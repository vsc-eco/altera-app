/**
 * Whether the DEX router can actually route a pool.
 *
 * A pool contract is self-contained: its `deposit` entrypoint works when called
 * directly, which is how mainnet's HBD:LASSECASH pool came to hold funds
 * (`lp_minted` = isqrt(a0*a1), the first-deposit formula, straight to the pool
 * on 2026-09-08). Router registration is a separate step — it's what lets the
 * ROUTER find the pool. Everything OsaSwap does goes through the router, so a
 * pool missing that registration accepts nothing from us: swaps and both
 * liquidity directions abort.
 *
 * Registration lives in the router's own state, written by `register_token`
 * (`asset-<symbol>`) and `register_pool` (`pool-<a>-<b>`, pair in the pool's
 * alphabetical order). Note the `-` path delimiter, not `/`.
 */

import { GetStateByKeysStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { DEX_ROUTER_CONTRACT_ID } from '../../client';
import { isNativeAsset } from './assets';
import { fetchListingState, listingKey, parseListing, type Listing } from './listing';
import { firstFromOtherNodes, pageThenOthers } from './stateFromNodes';

export const routerAssetKey = (symbol: string) => `asset-${symbol.toLowerCase()}`;
export const routerPoolKey = (asset0: string, asset1: string) =>
	`pool-${asset0.toLowerCase()}-${asset1.toLowerCase()}`;

export type RouterRegistration = {
	registered: boolean;
	/**
	 * Which step is missing — surfaced so the operator fix is obvious.
	 *
	 * `unreadable` is NOT one of those steps: it means the router could not be
	 * READ, so nothing is known about this pool either way. It used to be folded
	 * into `register_pool`, which made a local read failure indistinguishable
	 * from a fact about the chain — the UI then told the user their pool was
	 * unregistered and that the Magi team would fix it, about pools that were
	 * registered all along. Anything that cannot tell the two apart will state
	 * the wrong one with complete confidence.
	 */
	missing?:
		| 'register_token'
		| 'register_pool'
		| 'pool_mismatch'
		| 'unreadable'
		/** Self-listed, and the router refuses swaps and deposits right now. */
		| 'suspended'
		| 'other_code';
	/** With `other_code`: when the code that is queued starts to run. */
	from?: string;
	/** Set when the token's owner listed it, instead of the router's owner. */
	listing?: Listing;
};

export type RegistrationQuery = {
	contractId: string;
	/** The pair in the pool's own normalised (alphabetical) order. */
	symbols: [string, string];
};

const UNREADABLE: RouterRegistration = { registered: false, missing: 'unreadable' };

/**
 * Ask the router which of these pools it knows about, in one batched read.
 *
 * A pool counts as registered only when both its assets are registered AND the
 * router's pool entry names this exact contract — a stale entry pointing at a
 * superseded pool for the same pair is not a pool we can use.
 *
 * On a failed read every pool is reported NOT registered (`missing:
 * 'unreadable'`): better to disable an action than to offer one that aborts on
 * chain. Callers should keep failing closed on the action, but must not phrase
 * that as a claim about the chain — see `registrationLabel`.
 */
export async function fetchRouterRegistrations(
	pools: RegistrationQuery[]
): Promise<Map<string, RouterRegistration>> {
	const out = new Map<string, RouterRegistration>();
	if (pools.length === 0) return out;

	const keys = [
		...new Set(
			pools.flatMap((p) => [
				routerAssetKey(p.symbols[0]),
				routerAssetKey(p.symbols[1]),
				routerPoolKey(p.symbols[0], p.symbols[1]),
				...p.symbols.filter((sym) => !isNativeAsset(sym)).map(listingKey)
			])
		)
	];

	let state: Record<string, string | null | undefined>;
	try {
		const fromPage = queryOnce(new GetStateByKeysStore(), {
			variables: { contractId: DEX_ROUTER_CONTRACT_ID, keys },
			policy: 'NetworkOnly'
		}).then((r) => {
			const res = r as { data?: { getStateByKeys?: unknown } | null; errors?: unknown[] | null };
			// A node that answers the query returns an OBJECT, with a null per key it
			// does not hold — that is a real answer and the loop below reads it. A
			// null/absent result, or GraphQL errors, mean the read itself did not
			// happen. Houdini does not throw on GraphQL errors, so without this the
			// failure arrived as `{}` and every key looked merely absent: a node that
			// cannot serve contract state at all (`invalid cid: cid too short`) was
			// reported as "these pools are not registered".
			const answered = res?.data?.getStateByKeys;
			if (res?.errors?.length || answered == null || typeof answered !== 'object')
				throw new Error(
					`DEX router registration could not be read: ${JSON.stringify(res?.errors ?? answered)}`
				);
			return answered as Record<string, unknown>;
		});
		// The page node, then every other listed node (stateFromNodes): unreadable
		// on the page node alone withheld every custom token, and at Swap that
		// refused every swap into or out of one ("Could not confirm ... swap").
		state = (await pageThenOthers(fromPage, () =>
			firstFromOtherNodes(DEX_ROUTER_CONTRACT_ID, keys, undefined, (s) => s)
		)) as Record<string, string | null | undefined>;
	} catch (err) {
		console.error('Failed to read DEX router registration on any listed node', err);
		for (const p of pools) out.set(p.contractId, UNREADABLE);
		return out;
	}

	const selfListed: Array<{ id: string; symbol: string; listing: Listing }> = [];
	for (const p of pools) {
		const asset0 = state[routerAssetKey(p.symbols[0])]?.trim();
		const asset1 = state[routerAssetKey(p.symbols[1])]?.trim();
		const pool = state[routerPoolKey(p.symbols[0], p.symbols[1])]?.trim();

		if (!asset0 || !asset1) {
			out.set(p.contractId, { registered: false, missing: 'register_token' });
		} else if (!pool) {
			out.set(p.contractId, { registered: false, missing: 'register_pool' });
		} else if (pool !== p.contractId) {
			out.set(p.contractId, { registered: false, missing: 'pool_mismatch' });
		} else {
			out.set(p.contractId, { registered: true });
			for (const symbol of p.symbols) {
				const listing = isNativeAsset(symbol) ? null : parseListing(state[listingKey(symbol)]);
				if (listing) selfListed.push({ id: p.contractId, symbol, listing });
			}
		}
	}
	await Promise.all(
		selfListed.map(async ({ id, symbol, listing }) => {
			const { blocked, from } = await fetchListingState(symbol, listing);
			out.set(id, { registered: !blocked, missing: blocked, from, listing });
		})
	);
	return out;
}

/** Closing reassurance: this is an operator step, not something the user can
 *  act on, so the hint says who resolves it. Only for the cases we actually
 *  KNOW are operator steps — never for a read that failed on this device. */
const HINT_SUFFIX = 'The Magi team will take care for that.';

/**
 * The short tag shown beside the pair. "not on dex" is a claim about the chain
 * and is only made when the router actually answered; a failed read says so
 * instead, because the two look identical from the outside and only one of them
 * is the user's problem to wait on.
 */
export function registrationLabel(reg: RouterRegistration | undefined): string {
	if (reg?.missing === 'suspended') return 'suspended';
	if (reg?.missing === 'other_code') return 'new code';
	return reg?.missing === 'unreadable' ? 'unverified' : 'not on dex';
}

/** Human-readable reason a pool can't be used, for tooltips. */
export function registrationHint(reg: RouterRegistration | undefined, pair: string): string {
	if (!reg || reg.registered) return '';
	if (reg.missing === 'unreadable') {
		// Deliberately NOT "the Magi team will take care of that": nothing is
		// known to be wrong on chain, and waiting for someone else to fix it is
		// the one thing that cannot help here.
		return (
			`OsaSwap could not reach the DEX router to check ${pair}, so adding liquidity ` +
			`is held back until it can. This is a connection problem on this device, not ` +
			`a problem with the pool - reload, and if it persists check the Magi node ` +
			`in Preferences.`
		);
	}
	if (reg.missing === 'suspended') {
		return `Swaps and new liquidity in ${pair} are suspended. You can still take your liquidity out.`;
	}
	if (reg.missing === 'other_code') {
		// The node's times are UTC, without saying so.
		const at =
			reg.from && new Date(/(Z|[+-]\d\d:?\d\d)$/.test(reg.from) ? reg.from : `${reg.from}Z`);
		const when = at ? ` It starts running on ${at.toLocaleString()}.` : '';
		return (
			`The owner of ${pair} is replacing the code of the token or the pool with code nobody ` +
			`approved.${when} Swaps and new liquidity are stopped. If you have liquidity in this ` +
			`pool, take it out${reg.from ? ' before then' : ''}: the new code may not let you.`
		);
	}
	if (reg.missing === 'pool_mismatch') {
		return (
			`${pair} is not the pool the DEX routes for this pair - liquidity here is ` +
			`unreachable. ${HINT_SUFFIX}`
		);
	}
	return (
		`${pair} is not registered on the DEX yet, so deposits would fail. It needs ` +
		`register_token and register_pool on the router. ${HINT_SUFFIX}`
	);
}

/**
 * The pool the router swaps this pair through (INDEXER-REGISTRY-FIRSTMATCH-1):
 * its id, `null` when the router has no pool for the pair (it cannot swap it),
 * or `undefined` when the router could not be read. Pricing must use this pool,
 * never just the first indexer row for the pair: any contract that logs
 * pool_init gets a row there, and the min-out would be priced on its reserves
 * while the router executes on the real pool.
 */
export async function routerPoolFor(
	assetA: string,
	assetB: string
): Promise<string | null | undefined> {
	const [a, b] = [assetA.toLowerCase(), assetB.toLowerCase()].sort();
	return poolForKey(routerPoolKey(a, b));
}

/**
 * Pool-key reads waiting to go out together.
 *
 * Pricing asks this once per pair, and a wallet holding three custom tokens
 * asked the node for three single keys of the SAME contract within a
 * millisecond of each other. `getStateByKeys` takes a list, so everything
 * queued in one turn leaves as one request. Nothing is cached: the queue is
 * emptied by the request it starts, so a later call reads the router again.
 */
let pendingKeys = new Map<string, Array<(value: string | null | undefined) => void>>();
let flushScheduled = false;

function poolForKey(key: string): Promise<string | null | undefined> {
	return new Promise((resolve) => {
		const waiting = pendingKeys.get(key);
		if (waiting) waiting.push(resolve);
		else pendingKeys.set(key, [resolve]);
		if (flushScheduled) return;
		flushScheduled = true;
		// A macrotask, so everything a `Promise.all` over pairs queues in this
		// turn is in the same request.
		setTimeout(flushPoolKeys, 0);
	});
}

async function flushPoolKeys() {
	const batch = pendingKeys;
	pendingKeys = new Map();
	flushScheduled = false;
	const keys = [...batch.keys()];
	let state: Record<string, string | null | undefined> | null | undefined;
	try {
		const fromPage = queryOnce(new GetStateByKeysStore(), {
			variables: { contractId: DEX_ROUTER_CONTRACT_ID, keys },
			policy: 'NetworkOnly'
		}).then((res) => {
			const answered = res.data?.getStateByKeys;
			if (!answered || typeof answered !== 'object') throw new Error('no router state');
			return answered as Record<string, unknown>;
		});
		// The page node, then every other listed node (stateFromNodes): unreadable
		// on the page node alone used to price the swap on the indexer registry's
		// first pool for the pair, which any contract logging pool_init can be
		// (INDEXER-REGISTRY-FIRSTMATCH-1), and a node that never answered held the
		// quote forever.
		state = (await pageThenOthers(fromPage, () =>
			firstFromOtherNodes(DEX_ROUTER_CONTRACT_ID, keys, undefined, (s) => s)
		)) as Record<string, string | null | undefined>;
	} catch (err) {
		console.warn('Failed to read the DEX router pools for', keys, 'on any listed node', err);
		state = undefined;
	}
	for (const [key, resolvers] of batch) {
		// `undefined` is "could not be read", and must not be confused with
		// "the router has no pool for this pair", which is `null`.
		const v = state?.[key];
		const value = state ? (typeof v === 'string' ? v.trim() || null : null) : undefined;
		for (const resolve of resolvers) resolve(value);
	}
}
