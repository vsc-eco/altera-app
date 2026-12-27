import { blocksBehind } from '$lib/magiTransactions/needs';
import { vscQuery } from '$lib/vscQuery';
import { chainNow } from './state';

/** Hive blocks in which all contract calls on Magi share 15,000 RC. */
const SLOT = 10;
/** Half an hour: twenty lists go round in ten minutes, and the first turn comes some time after the start. */
const RECENT = 600;
const PAGE = 100;

type Calls = {
	findTransaction: Array<{
		anchr_height: number;
		ops: Array<{ data: { contract_id?: string; action?: string } | null }>;
	}>;
};
type State = { mig?: string; cfg?: string; mig_want?: string } | null;

/**
 * The tokens whose lists were started or got a batch lately and are not through, and whose
 * batch was the last one. A staking list keeps its token's place: as a newcomer it would
 * land in somebody else's slot.
 */
async function copying(block: number) {
	const seen = new Map<string, number>(); // and the block of its last batch
	for (let offset = 0, more = true; more; offset += PAGE) {
		const { findTransaction: txs } = await vscQuery<Calls>(
			`query Copying($from: Uint64!, $offset: Int!) {
				findTransaction(filterOptions: { byType: ["call"], fromBlock: $from, offset: $offset, limit: ${PAGE} }) { anchr_height ops { data } }
			}`,
			{ from: Math.max(0, block - RECENT), offset }
		);
		for (const { anchr_height, ops } of txs)
			for (const { data } of ops) {
				const what = /^(init_migration|init_stake|(migrate|stake)_mint)$/.exec(data?.action ?? '');
				const id = data?.contract_id ?? '';
				if (what && /^vsc1\w+$/.test(id))
					seen.set(id, Math.max(seen.get(id) ?? 0, what[2] ? anchr_height : 0));
			}
		more = txs.length === PAGE;
	}
	const open = new Set<string>();
	let last = { token: '', block: 0 };
	if (!seen.size) return { open, last };
	const states = await vscQuery<Record<string, State>>(
		`query States { ${[...seen.keys()].map((id) => `${id}: getStateByKeys(contractId: "${id}", keys: ["mig", "cfg", "mig_want"])`).join(' ')} }`,
		{}
	);
	const staking = new Map<string, boolean>();
	for (const [id, batch] of seen) {
		const { cfg, mig } = states[id] ?? {};
		const token = cfg?.split('|')[3] ?? id;
		if (cfg) staking.set(token, mig === 'run');
		if (mig === 'run') open.add(token);
		if (batch > last.block || (batch === last.block && token > last.token))
			last = { token, block: batch };
	}
	for (const id of seen.keys()) {
		const { cfg, mig, mig_want } = states[id] ?? {};
		if (!cfg && mig === 'done' && !staking.has(id) && !mig_want?.endsWith('|0')) open.add(id);
	}
	return { open, last };
}

/**
 * How many slots until this token's turn to send, 0 for now, and how many lists take
 * turns. A full slot refuses everybody's calls, swaps too. So of all lists that are being
 * copied one sends in a slot, once, and at most half of what the slot has: after the one
 * that sent last comes the next, in the order of their contracts, and who does not send
 * is passed over. They all read that from the chain and need not know each other. The
 * `push` program keeps the same rule.
 *
 * `after`: the slot this list has sent in.
 */
export async function turn(
	token: string,
	after = 0
): Promise<{ slots: number; lists: number; slot: number }> {
	const { block } = await chainNow();
	// Hive's own count: a node can stand still for ten blocks and then jump.
	const [{ open, last }, late] = await Promise.all([copying(block), blocksBehind(block)]);
	const all = [...open.add(token)].sort();
	const n = all.length;
	// Alone it goes on as soon as the last batches are in: they are when their slot is over.
	if (n === 1) return { slots: 0, lists: n, slot: 0 };
	const next = block + Math.max(late ?? 0, 0) + 1; // the first block that can take it
	const [slot, at] = [Math.floor(next / SLOT), next % SLOT];
	const passed = slot - Math.floor(last.block / SLOT) - 1; // slots since the last one
	const first = Math.max(
		all.findIndex((id) => id > last.token),
		0
	);
	let slots = (((all.indexOf(token) - first - passed) % n) + n) % n;
	// Later than that it can land in somebody else's.
	if (!slots && (slot <= after || passed < 0 || at > 3)) slots = n;
	return { slots, lists: n, slot };
}
