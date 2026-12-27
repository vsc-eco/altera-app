import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decode } from './cborg_utils/decode';

/** A node as transaction-pool.go counts: it names only what is in a block, takes
 *  the same number twice (one of the two runs) and refuses a gap. */
const node = {
	confirmed: 5,
	pool: new Map<number, string[]>(),
	lose: '' as '' | 'before' | 'after',
	rc: 1
};
let seq = 0;

vi.mock('$lib/auth/reown/reconnect', () => ({ ensureWalletConnection: async () => true }));
vi.mock('../../../client', () => ({ currentGqlUrl: () => 'x', vscNetworkId: 'vsc-mainnet' }));
vi.mock('$houdini', () => {
	let kept: unknown = null;
	const sent = new Map<string, unknown>();
	class GetAccountNonceStore {
		observer = { cleanup: async () => {} };
		// Without NetworkOnly the store hands back its first answer.
		async fetch(a: { policy?: string }) {
			if (a.policy !== 'NetworkOnly' && kept) return kept;
			return (kept = { data: { getAccountNonce: { nonce: node.confirmed } }, errors: null });
		}
	}
	class SubmitTransactionV1Store {
		async fetch(a: { variables: { tx: string }; policy?: string }) {
			if (a.policy !== 'NetworkOnly' && sent.has(a.variables.tx)) return sent.get(a.variables.tx);
			const answer = this.answer(a.variables.tx);
			if (answer.data) sent.set(a.variables.tx, answer);
			return answer;
		}
		answer(tx: string) {
			const bytes = Uint8Array.from(atob(tx), (c) => c.charCodeAt(0));
			const n = (decode(bytes) as { headers: { nonce: number } }).headers.nonce;
			// What the page's proxy makes of a node that does not answer: neither data nor errors.
			const nothing = { data: null, errors: null };
			if (node.lose === 'before') return nothing;
			const no = (message: string) => ({ data: null, errors: [{ message }] });
			if (node.rc < 1) return no('not enough RCS available: 0 < 100');
			if (n < node.confirmed) return no(`nonce too low: ${n} < ${node.confirmed}`);
			if (n > node.confirmed && !node.pool.has(n - 1))
				return no(`missing previous nonce ${n - 1} in transaction pool`);
			const id = `tx${++seq}`;
			node.pool.set(n, [...(node.pool.get(n) ?? []), id]);
			return node.lose === 'after'
				? nothing
				: { data: { submitTransactionV1: { id } }, errors: null };
		}
	}
	return { GetAccountNonceStore, SubmitTransactionV1Store };
});

const { createClient, signAndBrodcastTransaction } = await import('./client');
const { OUTCOME_UNKNOWN } = await import('../outcomeUnknown');
let user = '';
const op = () =>
	({ op: 'transfer', payload: { from: user, to: 'b', amount: '1.000', asset: 'hbd' } }) as const;
const press = () =>
	signAndBrodcastTransaction(
		[op()],
		async () => ({ sigs: [] }) as never,
		createClient(user),
		undefined
	);
/** A block: one of each number runs, in order. */
const block = () => {
	let ran = 0;
	while (node.pool.has(node.confirmed)) {
		node.pool.delete(node.confirmed++);
		ran++;
	}
	return ran;
};

describe('the number of a wallet payment', () => {
	beforeEach(() => {
		Object.assign(node, { confirmed: 5, pool: new Map(), lose: '', rc: 1 });
		user = `did:pkh:eip155:1:0x${++seq}`;
	});

	it('two payments before the next block both run', async () => {
		await press();
		await press();
		expect(block()).toBe(2);
	});

	it('a payment after the block runs too', async () => {
		await press();
		block();
		await press();
		expect(block()).toBe(1);
	});

	it('a lost answer, pressed again: only one runs, whether the node had it or not', async () => {
		for (const lose of ['before', 'after'] as const) {
			node.lose = lose;
			await expect(press()).rejects.toThrow(OUTCOME_UNKNOWN);
			node.lose = '';
			await press();
			expect(block()).toBe(1);
		}
	});

	it('a lost answer whose payment ran: says so once, then pays', async () => {
		node.lose = 'after';
		await expect(press()).rejects.toThrow(OUTCOME_UNKNOWN);
		node.lose = '';
		expect(block()).toBe(1);
		await expect(press()).rejects.toThrow(/went through since/);
		expect(node.pool.size).toBe(0);
		await press();
		expect(block()).toBe(1);
	});

	it('a refusal does not forget the payment without an answer', async () => {
		node.lose = 'after';
		await expect(press()).rejects.toThrow(OUTCOME_UNKNOWN);
		node.lose = '';
		// The block comes between the reading and the sending of the second press.
		const late = signAndBrodcastTransaction(
			[op()],
			async () => (block(), { sigs: [] }) as never,
			createClient(user),
			undefined
		);
		await expect(late).rejects.toThrow(/nonce too low/);
		await expect(press()).rejects.toThrow(/went through since/);
		expect(node.pool.size).toBe(0);
	});

	it('a refusal for RC between two payments: the third still runs', async () => {
		await press();
		node.rc = 0;
		await expect(press()).rejects.toThrow(/RCS/);
		node.rc = 1;
		await press();
		expect(block()).toBe(2);
	});

	it('a node that dropped the payment before: refused once, then it goes', async () => {
		await press();
		node.pool.clear();
		await expect(press()).rejects.toThrow(/did not take an earlier payment/);
		await press(); // the same payment under the same number: it must leave the page
		expect(block()).toBe(1);
	});
});
