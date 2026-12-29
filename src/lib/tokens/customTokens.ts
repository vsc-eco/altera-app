/**
 * Discovery of Magi custom tokens (`magi_token-contract` instances) that are
 * actually tradeable — i.e. that have a registered DEX pool.
 *
 * Three traps this module exists to handle:
 *
 * 1. **Symbols are not unique.** Mainnet has two contracts both claiming
 *    `LASSECASH`; only one is bound to the live pool. The DEX router names
 *    assets by SYMBOL in `asset_in`/`asset_out`, but `approve` has to target
 *    the token CONTRACT — so we need both, and we have to resolve the contract
 *    from the pool rather than from the token registry.
 * 2. **The registry lists tokens with no pool** (DIY, FERNLET today). Those
 *    can't be swapped: there's nothing to route through.
 * 3. **A pool existing is NOT the same as the router knowing about it.**
 *    `dex_pool_registry` is the INDEXER's view. Swaps execute on the DEX
 *    router, which resolves assets and pools from its OWN state
 *    (`asset-<symbol>` and `pool-<a>-<b>`; note the `-` path delimiter).
 *    Those keys are written by `register_token` / `register_pool`, both signed
 *    by the router owner and easily forgotten after a pool is deployed and
 *    seeded. Mainnet's HBD:LASSECASH pool is live and funded yet unregistered
 *    as of 2026-09-09 — trusting the indexer alone would offer a token whose
 *    every swap aborts.
 *
 * So a token is only surfaced when the whole chain holds: the pool binds it
 * (`a0n`/`a1n` name the pair, `a0m`/`a1m` give the mapping contract, empty for
 * a native side), the pool points back at OUR router (`rtr`), and that router
 * has both the asset and the pool registered.
 */

import { GetStateByKeysStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { hasuraQuery } from '$lib/indexer/query';
import { fetchPoolRegistry } from '$lib/indexer/poolQueries';
import { isNativeAsset } from '$lib/pools/assets';
import { DEX_ROUTER_CONTRACT_ID } from '../../client';
import { fetchRouterRegistrations } from '$lib/pools/routerRegistry';
import { firstFromOtherNodes, pageThenOthers } from '$lib/pools/stateFromNodes';
import type { Coin } from '$lib/sendswap/utils/sendOptions';
import { loadMigratedIcons, loadOwnLogos, migratedIcon, ownLogo } from './migratedIcons';

/** A custom token that can actually be swapped, with everything the swap
 *  flow needs: the symbol the router routes on, the contract `approve`
 *  targets, and the pool the quote reads its reserves from. */
export type CustomToken = {
	/** Lowercase symbol — matches `Coin.value` and the router's asset names. */
	symbol: string;
	/** Uppercase symbol, for display. */
	label: string;
	/** Human-readable token name from the token contract. */
	name: string;
	decimals: number;
	/** magi_token contract: holds balances, and is the `approve` target when
	 *  this token is the swap INPUT. */
	contractId: string;
	/** The DEX pool pairing this token with HBD. */
	poolContractId: string;
	/** True when the DEX router holds both `asset-<symbol>` and `pool-<a>-<b>`
	 *  for this token — i.e. swaps and liquidity ops can actually execute.
	 *  False means the pool exists and holds funds but the router can't route
	 *  it (register_token / register_pool never run). */
	routerRegistered: boolean;
};

/** What a token without a logo gets: an empty circle. Never the Magi mark, with
 *  which somebody's token looks like one of ours. */
export const CUSTOM_TOKEN_ICON =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 36 36'%3E%3Ccircle cx='18' cy='18' r='17.5' fill='%23888' fill-opacity='.15'/%3E%3C/svg%3E";

/**
 * Known token artwork, keyed by lowercase symbol.
 *
 * Keyed by symbol rather than contract id even though symbols aren't unique
 * (mainnet has two LASSECASH contracts): this is brand artwork, not an
 * authorization decision, so showing the same logo for a same-named token is
 * the desired behaviour rather than a hazard. Everything that *matters* —
 * approvals, routing — still resolves by contract.
 *
 * Remote URLs are fine here; they're plain <img> sources. A dead link simply
 * renders nothing, so prefer an origin that is likely to outlive the listing.
 */
const CUSTOM_TOKEN_ICONS: Readonly<Record<string, string>> = {
	// 3Speak channel points. Shipped in static/ so the logo can't go dark with a
	// third-party site. Quoted because the key starts with a digit.
	'3sp': '/tokens/3sp.png',
	lassecash: 'https://lassecash.com/logo/lassecash-circle-512.png',
	// Shipped in static/ so the logo can't go dark with a third-party site.
	starpro: '/tokens/starpro.png',
	// DIY (hive:diyhub) and FERNLET (hive:tibfox) are each the artwork their
	// issuer deployed the token with, scaled to 256px. Neither came over from
	// Hive Engine with a logo this app can reach — the migration service's
	// icons need `PUBLIC_MIGRATION_FILES_URL`, which no deployment sets — so
	// without these two they fell through to the empty circle.
	diy: '/tokens/diy.png',
	fernlet: '/tokens/fernlet.png'
};

/** Artwork for a token symbol, or undefined when we have none — for callers
 *  that keep their own fallback (the pool views' lettered badge). What the owner
 *  set counts first. A token that came over from Hive Engine brings its own (`migratedIcons`), and only its
 *  contract gets it: pass `contractId` wherever it is known. */
export function knownTokenIcon(symbol: string, contractId?: string): string | undefined {
	return (
		ownLogo(symbol, contractId) ??
		CUSTOM_TOKEN_ICONS[symbol?.toLowerCase()] ??
		migratedIcon(symbol, contractId)
	);
}

/** Artwork for a token symbol, or an empty circle. */
export function customTokenIcon(symbol: string, contractId?: string): string {
	return knownTokenIcon(symbol, contractId) ?? CUSTOM_TOKEN_ICON;
}

/** Adapt a discovered token to the `Coin` shape the send/swap flows use.
 *  `value` is the lowercase symbol — the same name the DEX router routes on
 *  in `asset_in` / `asset_out`. */
export function customTokenCoin(token: CustomToken): Coin {
	return {
		value: token.symbol,
		label: token.label,
		icon: customTokenIcon(token.symbol, token.contractId),
		unit: token.label,
		decimalPlaces: token.decimals
	};
}

/** Pool state: pair asset names, their mapping contracts, and the router the
 *  pool is bound to. A pool wired to a superseded router rejects our router's
 *  pre-deposited transfers, so its swaps fail however healthy the reserves look. */
const POOL_BINDING_KEYS = ['a0n', 'a1n', 'a0m', 'a1m', 'rtr'] as const;

type TokenOverviewRow = {
	contract_id: string;
	symbol: string;
	name: string | null;
	decimals: number | string | null;
	paused: boolean | null;
	owner: string | null;
};

/** Every token the indexer knows about, keyed by contract id. */
async function fetchTokenOverview(): Promise<Map<string, TokenOverviewRow>> {
	const query = `
		query MagiTokenOverview {
			magi_token_overview {
				contract_id
				symbol
				name
				decimals
				paused
				owner
			}
		}
	`;
	const data = await hasuraQuery(query, {});
	const rows = (data?.magi_token_overview ?? []) as TokenOverviewRow[];
	// A list never waits long for its logos.
	await Promise.race([
		Promise.all([loadMigratedIcons(rows.map((row) => row.symbol)), loadOwnLogos(rows)]),
		new Promise((done) => setTimeout(done, 3_000))
	]);
	return new Map(rows.map((row) => [row.contract_id, row]));
}

/**
 * Read a pool's asset/mapping binding from chain state. Returns the custom
 * side of the pair — its symbol and the token contract behind it — or null
 * when the pool has no custom side or its state is unreadable.
 */
type PoolBinding = {
	symbol: string;
	contractId: string;
	/** The pair in the pool's own normalised order, for the router's pool key. */
	pair: [string, string];
};

async function fetchPoolTokenBinding(poolContractId: string): Promise<PoolBinding | null> {
	try {
		const keys = [...POOL_BINDING_KEYS];
		const fromPage = queryOnce(new GetStateByKeysStore(), {
			variables: { contractId: poolContractId, keys },
			policy: 'NetworkOnly'
		}).then((res) => {
			const answered = res.data?.getStateByKeys;
			if (answered == null || typeof answered !== 'object') throw new Error('no pool state');
			return answered as Record<string, unknown>;
		});
		// The page node, then every other listed node (stateFromNodes): a pool
		// unreadable on the page node alone dropped its token from the list, and
		// at Swap that refused every swap into or out of it.
		const state = (await pageThenOthers(fromPage, () =>
			firstFromOtherNodes(poolContractId, keys, undefined, (s) => s)
		)) as Record<string, string | null | undefined>;

		// A pool bound to a different (usually superseded) router can't serve
		// swaps issued against ours.
		if (state['rtr']?.trim() !== DEX_ROUTER_CONTRACT_ID) return null;

		const asset0 = state['a0n']?.trim();
		const asset1 = state['a1n']?.trim();
		if (!asset0 || !asset1) return null;

		for (const [nameKey, mapKey] of [
			['a0n', 'a0m'],
			['a1n', 'a1m']
		] as const) {
			const symbol = state[nameKey]?.trim();
			const contractId = state[mapKey]?.trim();
			// A native side has an empty mapping contract; a custom side always
			// carries one. Require both so a half-written pool is skipped rather
			// than surfaced as an unswappable entry.
			if (symbol && contractId && !isNativeAsset(symbol)) {
				return {
					symbol: symbol.toLowerCase(),
					contractId,
					pair: [asset0.toLowerCase(), asset1.toLowerCase()]
				};
			}
		}
		return null;
	} catch (err) {
		console.error('Failed to read pool token binding', poolContractId, err);
		return null;
	}
}

/**
 * Flag each candidate with whether the DEX router can actually route its pool.
 *
 * Shares `fetchRouterRegistrations` with the pools table, so "can the router
 * reach this pool" has exactly one implementation — swaps and liquidity are
 * blocked by the same missing registration, and must not be able to disagree.
 */
type Candidate = { poolContractId: string; binding: PoolBinding };

async function markRouterRegistered(
	candidates: Candidate[]
): Promise<Array<Candidate & { routerRegistered: boolean }>> {
	if (candidates.length === 0) return [];
	const regs = await fetchRouterRegistrations(
		candidates.map((c) => ({ contractId: c.poolContractId, symbols: c.binding.pair }))
	);
	return candidates.map((c) => {
		const reg = regs.get(c.poolContractId);
		if (reg?.missing === 'unreadable') {
			// Not a statement about the token: the router read failed, so this
			// token is withheld without knowing anything about its pool.
			console.warn(
				`Could not read the DEX router, so custom token ${c.binding.symbol.toUpperCase()} ` +
					`is being withheld. Nothing is known to be wrong with its pool.`
			);
		} else if (!reg?.registered) {
			console.warn(
				`Custom token ${c.binding.symbol.toUpperCase()} is not routable on the DEX router ` +
					`(${reg?.missing ?? 'unknown'}). Its pool exists, but swaps and liquidity ops ` +
					`through the router would abort.`
			);
		}
		return { ...c, routerRegistered: reg?.registered === true };
	});
}

async function fetchPoolTokensUncoalesced(): Promise<CustomToken[]> {
	try {
		const [registry, overview] = await Promise.all([fetchPoolRegistry(), fetchTokenOverview()]);

		const customPools = registry.filter((entry) => entry.symbols.some((s) => !isNativeAsset(s)));
		if (customPools.length === 0) return [];

		const bindings = await Promise.all(
			customPools.map(async (entry) => ({
				poolContractId: entry.contractId,
				binding: await fetchPoolTokenBinding(entry.contractId)
			}))
		);

		const bound = bindings.filter((b): b is Candidate => b.binding !== null);
		const marked = await markRouterRegistered(bound);

		const out: CustomToken[] = [];
		for (const { poolContractId, binding, routerRegistered } of marked) {
			const meta = overview.get(binding.contractId);
			// A token the indexer doesn't know, or one its owner has paused,
			// must not be offered: transfers on a paused contract abort.
			if (!meta || meta.paused) continue;
			// One entry per symbol: showing two identical-looking entries the user
			// can't tell apart is worse. The pool the router routes wins,
			// whatever the registry order; "first wins" let an older, unrouted
			// pool listed first drop the routed token out of every swap.
			const at = out.findIndex((t) => t.symbol === binding.symbol);
			if (at >= 0) {
				if (out[at].routerRegistered || !routerRegistered) continue;
				out.splice(at, 1);
			}

			const decimals = Number(meta.decimals);
			out.push({
				symbol: binding.symbol,
				label: (meta.symbol || binding.symbol).toUpperCase(),
				name: meta.name || meta.symbol || binding.symbol,
				decimals: Number.isFinite(decimals) && decimals >= 0 ? decimals : 0,
				contractId: binding.contractId,
				poolContractId,
				routerRegistered
			});
		}
		out.sort((a, b) => a.label.localeCompare(b.label));
		return out;
	} catch (err) {
		console.error('Failed to fetch custom tokens', err);
		return [];
	}
}

// Discovery is read by the swap picker, the balance layer and the broadcast
// path, all of which may ask at once on a single page load. Share one
// in-flight request; drop it as soon as it settles so nothing goes stale.
let inFlight: Promise<CustomToken[]> | null = null;

/**
 * EVERY pool-backed custom token, whether or not the router can route it.
 *
 * Use this for DISPLAY — decimals, icons, labels. A pool's numbers must render
 * correctly even while its router registration is missing, otherwise an
 * unregistered token silently falls back to HIVE's icon and 3 decimal places.
 * Never throws.
 */
export function fetchPoolTokens(): Promise<CustomToken[]> {
	if (inFlight) return inFlight;
	inFlight = fetchPoolTokensUncoalesced().finally(() => {
		inFlight = null;
	});
	return inFlight;
}

/** Only the tokens the DEX router can actually route — for SWAPS and any other
 *  operation that goes through the router. */
export async function fetchCustomTokens(): Promise<CustomToken[]> {
	return (await fetchPoolTokens()).filter((t) => t.routerRegistered);
}

/**
 * Every token a TRANSFER can move — which is a much wider set than either list
 * above.
 *
 * Sending a token is a `transfer` call on its own contract. It does not touch
 * the DEX, so it needs neither a pool nor a router registration: gating the
 * send picker on `fetchCustomTokens` meant a holding the reader could plainly
 * see in their wallet simply was not offered, with nothing on screen saying
 * why. A paused contract IS excluded — every transfer on it aborts.
 *
 * `heldContractIds` resolves the one genuinely ambiguous case. Symbols are not
 * unique (mainnet has two `LASSECASH` contracts) while the send flow keys a
 * coin by symbol, so one contract has to win. Preferring a contract the reader
 * actually holds means the entry they are shown is the one their balance is
 * in; without it the pool-bound contract wins by default and the other one's
 * holding is unreachable. Never throws.
 */
export async function fetchTransferableTokens(
	heldContractIds?: ReadonlySet<string>
): Promise<CustomToken[]> {
	const [pooled, registry] = await Promise.all([fetchPoolTokens(), fetchTokenRegistry()]);
	const byContract = new Map<string, CustomToken>(pooled.map((t) => [t.contractId, t]));
	for (const entry of registry) {
		if (byContract.has(entry.contractId) || entry.paused) continue;
		byContract.set(entry.contractId, {
			symbol: entry.symbol,
			label: entry.label,
			name: entry.name,
			decimals: entry.decimals,
			contractId: entry.contractId,
			// No pool, so nothing to quote against and nothing for the router to
			// route: transfer-only. `routerRegistered` false keeps it out of
			// every swap path that reads this shape.
			poolContractId: '',
			routerRegistered: false
		});
	}

	const bySymbol = new Map<string, CustomToken>();
	for (const token of byContract.values()) {
		// A coin is named by its symbol: a token called like one would stand for it.
		if (isNativeAsset(token.symbol) || token.symbol === 'hbd_savings') continue;
		const incumbent = bySymbol.get(token.symbol);
		if (!incumbent) {
			bySymbol.set(token.symbol, token);
			continue;
		}
		const held = (c: CustomToken) => heldContractIds?.has(c.contractId) === true;
		// Held beats not-held; among equals, pool-backed beats transfer-only.
		const better =
			held(token) !== held(incumbent)
				? held(token)
				: !!token.poolContractId && !incumbent.poolContractId;
		if (better) bySymbol.set(token.symbol, token);
	}

	return [...bySymbol.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** One token contract as the indexer's registry knows it. */
export type TokenRegistryEntry = {
	contractId: string;
	/** Lowercase symbol — matches `Coin.value`. */
	symbol: string;
	/** Upper-case symbol, for display. */
	label: string;
	name: string;
	decimals: number;
	/** The owner has paused the contract: every transfer on it aborts. Shown
	 *  (a paused token is still held) but refused as a transfer source. */
	paused: boolean;
	/** The account that can mint and switch staking on, as a DID. */
	owner: string;
};

/**
 * Contracts the wallet does not show.
 *
 * Mainnet carries two LASSECASH deployments. `vsc1BUDsVcc…` is the live one —
 * 41 holders and 1,195 transfers on 2026-12-27 — against 4 holders and 19
 * transfers on the other, which is a dead first attempt. Two chips and two
 * rows both reading LASSECASH is a coin flip for the reader, so the wallet
 * offers only the one people actually use.
 *
 * 🚨 This hides a real balance: the four accounts holding the dead contract
 * stop seeing it in the wallet. Nothing changes on chain and the contract
 * still answers; it is the wallet that looks away.
 */
const HIDDEN_CONTRACTS = new Set(['vsc1Bq7L9VhLbN6eJdCD8My9jmjAdpxADJLEGR']);

/** Whether the wallet looks away from this contract. Callers that read raw
 *  balance rows need it: a hidden contract never resolves against the
 *  registry, so without this check a holder's row looks like a token the
 *  registry has not caught up with yet. */
export function isHiddenContract(contractId: string): boolean {
	return HIDDEN_CONTRACTS.has(contractId);
}

let registryInFlight: Promise<TokenRegistryEntry[]> | null = null;
let registryCache: TokenRegistryEntry[] | null = null;

/**
 * EVERY magi_token contract the indexer knows, pool-backed or not, keyed by
 * CONTRACT — which is what a transaction gives you. `fetchPoolTokens` cannot
 * answer this: it starts from pools, so a token with no pool is missing, and
 * two contracts can share a symbol (mainnet has two LASSECASH), so the symbol
 * alone cannot say which one a call was addressed to.
 *
 * Never throws; an empty result is not cached, so the next caller retries.
 */
export async function fetchTokenRegistry(fresh = false): Promise<TokenRegistryEntry[]> {
	if (registryCache && !fresh) return registryCache;
	if (!registryInFlight) {
		registryInFlight = (async () => {
			try {
				const overview = await fetchTokenOverview();
				const rows: TokenRegistryEntry[] = [];
				for (const [contractId, row] of overview) {
					const symbol = (row.symbol ?? '').toLowerCase();
					if (!symbol || HIDDEN_CONTRACTS.has(contractId)) continue;
					rows.push({
						contractId,
						symbol,
						label: symbol.toUpperCase(),
						name: row.name ?? symbol.toUpperCase(),
						decimals: Number(row.decimals ?? 0) || 0,
						paused: row.paused === true,
						owner: row.owner ?? ''
					});
				}
				if (rows.length) registryCache = rows;
				return rows;
			} catch (err) {
				console.error('Failed to fetch the token registry', err);
				return [];
			} finally {
				registryInFlight = null;
			}
		})();
	}
	return registryInFlight;
}

/** Decimals by lowercase symbol, for formatting pool amounts. Custom tokens
 *  are not all 3 dp — LASSECASH is 8 — and getting this wrong misreports
 *  reserves and price ratios by orders of magnitude. */
export async function fetchTokenDecimals(): Promise<Record<string, number>> {
	const tokens = await fetchPoolTokens();
	return Object.fromEntries(tokens.map((t) => [t.symbol, t.decimals]));
}
