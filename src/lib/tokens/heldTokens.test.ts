/** An indexer that does not answer must never read as "you have no tokens". */
import { get } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({
	rows: [] as object[],
	down: false,
	/** It answers, with an error in place of the data. */
	error: false,
	noStakes: false,
	known: [] as object[],
	later: [] as object[],
	hidden: [] as string[],
	fresh: 0
}));
vi.mock('$lib/indexer/query', () => ({
	hasuraQuery: async () => {
		if (at.down) throw new Error('502');
		return at.error ? null : { magi_token_balances: at.rows };
	}
}));
vi.mock('$lib/staking/staking', () => ({
	fetchStakedIn: async () => {
		if (at.noStakes) throw new Error('no such view');
		return {};
	}
}));
vi.mock('./customTokens', () => ({
	fetchTokenRegistry: async (fresh = false) => {
		if (fresh) at.fresh++;
		return fresh ? at.later : at.known;
	},
	isHiddenContract: (id: string) => at.hidden.includes(id)
}));
const { heldTokens, refreshHeldTokens } = await import('./heldTokens');
const token = (contractId: string) => ({ contractId, label: contractId.toUpperCase() });
const row = (contract_id: string, balance = '5') => ({ contract_id, balance });

beforeEach(() =>
	Object.assign(at, {
		down: false,
		error: false,
		noStakes: false,
		rows: [],
		known: [token('a')],
		later: [],
		hidden: [],
		fresh: 0
	})
);

it('keeps what it had while the indexer is down, and says so', async () => {
	at.rows = [row('a')];
	await refreshHeldTokens('hive:alice');
	expect(get(heldTokens)).toMatchObject({ loaded: true, failed: false, tokens: [{ raw: 5 }] });
	at.down = true;
	await refreshHeldTokens('hive:alice');
	expect(get(heldTokens)).toMatchObject({ loaded: true, failed: true, tokens: [{ raw: 5 }] });
	// Another account: nothing is known of it, and nothing of the first one is shown.
	await refreshHeldTokens('hive:bob');
	expect(get(heldTokens)).toMatchObject({ loaded: false, failed: true, tokens: [] });
	at.down = false;
	at.rows = [];
	await refreshHeldTokens('hive:bob');
	expect(get(heldTokens)).toMatchObject({ loaded: true, failed: false, tokens: [] });
});

it('finds a token that was made after the page was opened', async () => {
	at.rows = [row('a'), row('new')];
	at.later = [token('a'), token('new')];
	await refreshHeldTokens('hive:alice');
	expect(get(heldTokens).tokens.map((t) => t.contractId)).toEqual(['a', 'new']);
	// Held, and no list of tokens to be had: that is a failure too.
	at.known = at.later = [];
	await refreshHeldTokens('hive:alice');
	expect(get(heldTokens).failed).toBe(true);
});

it('does not take an error for "you have no tokens"', async () => {
	at.error = true;
	await refreshHeldTokens('hive:carol');
	expect(get(heldTokens)).toMatchObject({ loaded: false, failed: true, tokens: [] });
});

it('says when only the stakes are missing', async () => {
	at.rows = [row('a')];
	at.noStakes = true;
	await refreshHeldTokens('hive:alice');
	expect(get(heldTokens)).toMatchObject({ failed: false, noStakes: true, tokens: [{ raw: 5 }] });
	at.noStakes = false;
	await refreshHeldTokens('hive:alice');
	expect(get(heldTokens).noStakes).toBe(false);
});

it('does not refetch the registry for a balance in a hidden contract', async () => {
	// A hidden contract is never in the registry, so treating it as "a token
	// made since we looked" would refetch the whole registry on every single
	// load, for as long as the reader holds it.
	at.rows = [row('a'), row('dead')];
	at.hidden = ['dead'];
	await refreshHeldTokens('hive:alice');
	expect(at.fresh).toBe(0);
	expect(get(heldTokens).tokens.map((t) => t.contractId)).toEqual(['a']);
	// An unknown contract that is NOT hidden still gets the fresh look.
	at.rows = [row('a'), row('new')];
	at.later = [token('a'), token('new')];
	await refreshHeldTokens('hive:alice');
	expect(at.fresh).toBe(1);
});
