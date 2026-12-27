/**
 * Every Magi custom token an account actually HOLDS.
 *
 * Distinct from `customTokenBalances`, which starts from the DEX pool registry
 * and so can only ever report pool-backed tokens: 3SP has no pool and was
 * invisible to it, as is any token whose pool has not been deployed yet. A
 * balance is not a swap — the holding exists whether or not the DEX can route
 * it — so this module starts from the balance rows instead and joins the token
 * registry onto them for symbol, name and decimals.
 *
 * Keyed by CONTRACT, never by symbol: mainnet has two `LASSECASH` contracts,
 * and only the contract id says which one a balance belongs to.
 *
 * `raw` is smallest units of the token's own `decimals`, matching
 * `accountBalance.bal` — pass it to `new CoinAmount(raw, coin, true)`.
 */

import { writable } from 'svelte/store';
import { hasuraQuery } from '$lib/indexer/query';
import { fetchStakedIn } from '$lib/staking/staking';
import { fetchTokenRegistry, isHiddenContract, type TokenRegistryEntry } from './customTokens';

export type HeldToken = TokenRegistryEntry & {
	/** Raw smallest units of this token's own `decimals`. 0 for a token that is
	 *  only held staked. */
	raw: number;
};

export type HeldTokensState = {
	tokens: HeldToken[];
	loading: boolean;
	/** DID the holdings belong to, so a stale response can be discarded. */
	did: string | null;
	/** True once a fetch has completed for `did` — tells "none" from "not yet". */
	loaded: boolean;
	/** The indexer did not answer the last time. `tokens` are of the time before, if any:
	 *  an empty list would tell a holder that their tokens are gone. */
	failed: boolean;
	/** Only the stakes did not come: a token that is all staked can be missing. */
	noStakes?: boolean;
};

export const heldTokens = writable<HeldTokensState>({
	tokens: [],
	loading: false,
	did: null,
	loaded: false,
	failed: false
});

/**
 * Balance rows for one account across EVERY `magi_token` contract.
 *
 * `balance: {_gt: 0}` is applied server-side: a token contract keeps a row per
 * account it has ever touched, so an account that spent a token down to zero
 * still has a row, and listing it would claim a holding that is not there.
 */
async function fetchBalanceRows(did: string): Promise<Map<string, number>> {
	const query = `
		query HeldTokenBalances($account: String!) {
			magi_token_balances(where: { account: { _eq: $account }, balance: { _gt: 0 } }) {
				contract_id
				balance
			}
		}
	`;
	const data = await hasuraQuery(query, { account: did });
	// An answer with an error in it has no data, and must not read as "none".
	if (!data?.magi_token_balances) throw new Error('The indexer did not answer.');
	const rows = data.magi_token_balances as Array<{
		contract_id: string;
		balance: number | string;
	}>;
	return new Map(rows.map((r) => [r.contract_id, Number(r.balance) || 0]));
}

/**
 * Every token `did` holds, largest holding first within a stable symbol order.
 *
 * A balance row whose contract the registry does not know is DROPPED rather
 * than shown raw: without `decimals` the amount cannot be rendered at all, and
 * a count of smallest units labelled as whole tokens would be wrong by orders
 * of magnitude. Throws when the indexer does not answer.
 */
export async function fetchHeldTokens(
	did: string
): Promise<{ tokens: HeldToken[]; noStakes: boolean }> {
	let noStakes = false;
	const [balances, known, staked] = await Promise.all([
		fetchBalanceRows(did),
		fetchTokenRegistry(),
		// Without this the rest of the list still stands.
		fetchStakedIn(did).catch((err) => {
			console.error('Failed to look for staked tokens', err);
			noStakes = true;
			return {} as Record<string, unknown>;
		})
	]);
	// The registry is kept from the first look. A token made since is not in it.
	const has = new Set(known.map((t) => t.contractId));
	// A hidden contract is never in the registry, so leaving it in would make
	// the completeness check below miss forever and refetch on every load.
	const held = [...balances.keys(), ...Object.keys(staked)].filter((id) => !isHiddenContract(id));
	const registry = held.every((id) => has.has(id)) ? known : await fetchTokenRegistry(true);
	if (held.length && !registry.length) throw new Error('The indexer did not answer.');
	const out: HeldToken[] = [];
	for (const entry of registry) {
		const raw = balances.get(entry.contractId) ?? 0;
		if (raw <= 0 && !staked[entry.contractId]) continue;
		out.push({ ...entry, raw });
	}
	out.sort((a, b) => a.label.localeCompare(b.label) || a.contractId.localeCompare(b.contractId));
	return { tokens: out, noStakes };
}

/** DID of the most recent refresh, so an earlier in-flight response that lands
 *  after an account switch cannot write the previous account's holdings over
 *  the new one. */
let latestDid: string | null = null;

/** Load `did`'s holdings into the `heldTokens` store. Never throws. */
export async function refreshHeldTokens(did: string): Promise<void> {
	latestDid = did || null;
	if (!did) {
		heldTokens.set({ tokens: [], loading: false, did: null, loaded: true, failed: false });
		return;
	}
	heldTokens.update((s) =>
		s.did === did
			? { ...s, loading: true }
			: { ...s, tokens: [], loading: true, did, loaded: false }
	);
	try {
		const { tokens, noStakes } = await fetchHeldTokens(did);
		if (latestDid === did)
			heldTokens.set({ tokens, noStakes, loading: false, did, loaded: true, failed: false });
	} catch (err) {
		console.error('Failed to fetch held Magi tokens', err);
		if (latestDid === did) heldTokens.update((s) => ({ ...s, loading: false, failed: true }));
	}
}
