/** What an account has in staking, token by token. */
import { fetchTokenRegistry, isHiddenContract } from '$lib/tokens/customTokens';
import { fetchStake, fetchStakedIn, totalStaked } from './staking';
import type { StakeToken } from './StakeDialog.svelte';

export type StakedToken = StakeToken & {
	symbol: string;
	name: string;
	/** Also what is lent out. What is on its way out is not in it. */
	staked: bigint;
	lent: bigint;
	leaving: bigint;
	/** Lent to this account by others. It stays theirs. */
	received: bigint;
};

/** Throws when the indexer or the node does not answer: that must not read as "nothing". */
export async function fetchStaked(did: string): Promise<StakedToken[]> {
	const [staking, known] = await Promise.all([fetchStakedIn(did), fetchTokenRegistry()]);
	const ids = Object.keys(staking).filter((id) => !isHiddenContract(id));
	const has = new Set(known.map((t) => t.contractId));
	// The registry is kept from the first look. A token made since is not in it.
	const registry = ids.every((id) => has.has(id)) ? known : await fetchTokenRegistry(true);
	if (ids.length && !registry.length) throw new Error('The indexer did not answer.');
	const sum = (xs: Array<{ amount: bigint }>) => xs.reduce((n, x) => n + x.amount, 0n);
	const all = await Promise.all(
		registry
			.filter((t) => ids.includes(t.contractId))
			.map(async ({ contractId, label, symbol, name, decimals }) => {
				const s = await fetchStake(staking[contractId].contract, did);
				return {
					...{ contractId, label, symbol, name, decimals },
					staked: totalStaked(s),
					lent: sum(s.delegated),
					leaving: s.unstaking.reduce((n, u) => n + u.left, 0n),
					received: s.received
				};
			})
	);
	return all
		.filter((t) => t.staked > 0n || t.leaving > 0n || t.received > 0n)
		.sort((a, b) => a.label.localeCompare(b.label));
}
