import { beforeEach, describe, expect, it, vi } from 'vitest';

type Contract = { token?: string; staked?: boolean; doneAt: number };
/** `block`: as far as the node that is asked has got; `head`: Hive itself. */
const chain = {
	block: 0,
	head: 0,
	calls: [] as Array<{ block: number; contract: string; action: string }>,
	contracts: new Map<string, Contract>()
};
vi.mock('./state', () => ({ chainNow: async () => ({ block: chain.block }) }));
vi.mock('$lib/magiTransactions/needs', () => ({
	blocksBehind: async (block: number) => chain.head - block
}));
vi.mock('$lib/vscQuery', () => ({
	vscQuery: async (q: string, v: { from: number; offset: number }) => {
		if (q.includes('getStateByKeys'))
			return Object.fromEntries(
				[...q.matchAll(/(\w+): getStateByKeys\(contractId: "(\w+)"/g)].map(([, as, id]) => {
					const { token, staked, doneAt } = chain.contracts.get(id) ?? { doneAt: Infinity };
					const mig = chain.block >= doneAt ? 'done' : 'run';
					if (token) return [as, { mig, cfg: `leo|LEO|net|${token}|9|9|1` }];
					return [as, { mig, mig_want: `leo|net|9|9|1|${staked ? 10 : 0}` }];
				})
			);
		return {
			findTransaction: chain.calls
				.filter((c) => c.block >= v.from && c.block <= chain.block)
				.slice(v.offset, v.offset + 100)
				.map((c) => ({
					anchr_height: c.block,
					ops: [{ data: { contract_id: c.contract, action: c.action } }]
				}))
		};
	}
}));
const { turn } = await import('./turns');

const ids = (n: number) =>
	Array.from({ length: n }, (_, i) => `vsc1${String.fromCharCode(97 + i)}`);
type List = { token: string; batches: number; stake?: string; lines?: number; away?: boolean };
/**
 * All lists look at every block and send when it is their turn. Every second one asks a
 * node that is two blocks behind, the others one that only moves every ten. Answers which
 * tokens landed in each slot.
 */
async function play(lists: List[], blocks: number) {
	const slots = new Map<number, string[]>();
	const mine = lists.map(() => ({ slot: 0, settled: 0 }));
	const left = new Map<string, number>();
	for (const l of lists) left.set(l.token, l.batches).set(l.stake ?? '', l.lines ?? 0);
	let n = 0;
	for (let now = 1000; now < 1000 + blocks; now++)
		for (const [i, { token, stake, away }] of lists.entries()) {
			const contract = left.get(token) ? token : stake!;
			if (away || !left.get(contract) || now < mine[i].settled) continue;
			chain.head = now;
			chain.block = i % 2 ? now - 2 : now - ((now + 9) % 10);
			const t = await turn(token, mine[i].slot);
			if (t.slots) continue;
			const lands = now + 1 + (n++ % 6);
			const slot = Math.floor(lands / 10);
			slots.set(slot, [...(slots.get(slot) ?? []), token]);
			chain.calls.push({
				block: lands,
				contract,
				action: contract === token ? 'migrate_mint' : 'stake_mint'
			});
			left.set(contract, left.get(contract)! - 1);
			// Magi has it when the slot is over.
			if (!left.get(contract)) chain.contracts.get(contract)!.doneAt = slot * 10 + 12;
			mine[i] = { slot: t.slot, settled: slot * 10 + 13 };
		}
	return { slots, left: [...left.values()].reduce((a, b) => a + b, 0) };
}
const start = (lists: List[]) => {
	for (const { token, stake } of lists) {
		chain.contracts.set(token, { staked: !!stake, doneAt: Infinity });
		if (stake) chain.contracts.set(stake, { token, doneAt: Infinity });
		chain.calls.push({ block: 700, contract: token, action: 'init_migration' });
	}
	return lists;
};
const met = (slots: Map<number, string[]>) => [...slots].filter(([, s]) => s.length > 1);

describe('turns of the lists that are being copied', () => {
	beforeEach(() => {
		chain.calls = [];
		chain.contracts.clear();
	});

	it.each([1, 2, 3, 10, 20])('%i: one in a slot, none wasted, all as often', async (n) => {
		const { slots } = await play(start(ids(n).map((token) => ({ token, batches: 999 }))), 1000);
		expect(met(slots)).toEqual([]);
		expect(slots.size).toBeGreaterThanOrEqual(n === 1 ? 75 : 99);
		const each = ids(n).map((id) => [...slots.values()].filter((s) => s.includes(id)).length);
		expect(Math.max(...each) - Math.min(...each)).toBeLessThanOrEqual(1);
	});

	it('twenty tokens with staking that start at once never meet, to the last batch', async () => {
		const lists = ids(20).map((token, i) => ({
			token,
			batches: 1 + (i % 7),
			stake: `vsc1stake${i}`,
			lines: 1 + (i % 4)
		}));
		const all = lists.reduce((a, l) => a + l.batches + l.lines, 0);
		const { slots, left } = await play(start(lists), 10 * (all + 5));
		expect([met(slots), left]).toEqual([[], 0]);
	});

	it('who closed the page is passed over', async () => {
		const lists = ids(5).map((token, i) => ({ token, batches: 6, away: i % 2 === 1 }));
		const { slots, left } = await play(start(lists), 350);
		expect([met(slots), left]).toEqual([[], 12]);
	});

	it('a list that is through, and other calls, take no turn', async () => {
		chain.block = chain.head = 1000;
		chain.calls = [
			{ block: 995, contract: 'vsc1a', action: 'migrate_mint' },
			{ block: 995, contract: 'vsc1c', action: 'execute' }
		];
		expect((await turn('vsc1b')).lists).toBe(2);
		chain.contracts.set('vsc1a', { doneAt: 0 });
		expect((await turn('vsc1b')).lists).toBe(1);
	});

	it('one that stopped half an hour ago is out, and more than 100 calls are all read', async () => {
		chain.block = chain.head = 1000;
		chain.calls = [
			{ block: 390, contract: 'vsc1a', action: 'migrate_mint' },
			...Array.from({ length: 150 }, () => ({ block: 990, contract: 'vsc1x', action: 'execute' })),
			{ block: 991, contract: 'vsc1c', action: 'migrate_mint' }
		];
		expect((await turn('vsc1b')).lists).toBe(2);
	});

	it('never starts where it can land in the next slot, and once in its own', async () => {
		start([{ token: 'vsc1a', batches: 1 }]);
		chain.calls.push({ block: 991, contract: 'vsc1a', action: 'migrate_mint' });
		for (const [head, slots] of [
			[1008, 2], // its slot, but it lands in 1009 or in the next one
			[1009, 1], // the other one's
			[1018, 1],
			[1019, 0],
			[1022, 0],
			[1023, 2] // lands in 1024 to 1030
		]) {
			[chain.head, chain.block] = [head, 1001];
			expect([head, (await turn('vsc1b')).slots]).toEqual([head, slots]);
		}
		chain.head = 1019;
		expect(await turn('vsc1b', 102)).toMatchObject({ slots: 2, slot: 102 });
	});
});
