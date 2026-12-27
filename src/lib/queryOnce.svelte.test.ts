/**
 * Regression test for the "site hangs after ~1h" leak.
 *
 * `new SomeQueryStore().fetch()` registers the document as a Houdini cache
 * subscriber and only releases it when the store's last Svelte subscriber goes
 * away. Fire-and-forget pollers never subscribe, so before `queryOnce` every
 * tick added a permanent subscriber (11 for GetAccountBalance, several hundred
 * for GetTransactions) and every later cache write re-read the whole selection
 * once per leaked subscriber.
 *
 * These tests pin both halves: the leak exists with a bare `.fetch()`, and
 * `queryOnce` leaves the cache exactly as it found it while still returning
 * the data.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { GetAccountBalanceStore } from '$houdini';
import cache from '$houdini/runtime/cache';
import { queryOnce } from '$lib/queryOnce';

/** Total cache subscribers across every record/field in the shared cache. */
function countSubscriptions(): number {
	const subs = (
		cache as unknown as {
			_internal_unstable: {
				subscriptions: { subscribers: Map<string, Map<string, { selections: unknown[] }>> };
			};
		}
	)._internal_unstable.subscriptions.subscribers;
	let total = 0;
	for (const [, fields] of subs) {
		for (const [, field] of fields) total += field.selections.length;
	}
	return total;
}

const balancePayload = (rc: number) => ({
	data: {
		getAccountBalance: {
			hbd: 100,
			hbd_savings: 0,
			hbd_claim: 0,
			pending_hbd_unstaking: 0,
			hive: 5,
			hive_consensus: 0,
			consensus_unstaking: 0
		},
		// Vary a field per call — Houdini only notifies subscribers of fields
		// that actually changed, so a constant payload would hide the cost.
		getAccountRC: { amount: 1000 + rc, block_height: 42 + rc }
	}
});

describe('queryOnce', () => {
	beforeEach(() => {
		let n = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify(balancePayload(n++)), { status: 200 }))
		);
	});

	it('a bare .fetch() per poll leaks a cache subscription every time', async () => {
		const before = countSubscriptions();
		for (let i = 0; i < 5; i++) {
			await new GetAccountBalanceStore().fetch({
				variables: { account: 'hive:leaky' },
				policy: 'NetworkOnly'
			});
		}
		// 11 selected fields per poll, never released.
		expect(countSubscriptions() - before).toBe(55);
	});

	it('leaves no subscription behind, however many times it runs', async () => {
		const before = countSubscriptions();
		for (let i = 0; i < 5; i++) {
			await queryOnce(new GetAccountBalanceStore(), {
				variables: { account: 'hive:clean' },
				policy: 'NetworkOnly'
			});
			expect(countSubscriptions()).toBe(before);
		}
	});

	it('still returns the query result', async () => {
		const res = await queryOnce(new GetAccountBalanceStore(), {
			variables: { account: 'hive:clean' },
			policy: 'NetworkOnly'
		});
		expect(res.data?.getAccountBalance?.hbd).toBe(100);
		expect(res.data?.getAccountRC?.amount).toBeGreaterThan(0);
	});
});

/**
 * Several parts of a page ask the same question as it loads, each with its own
 * store, so the node answered the same question two and three times within a
 * few milliseconds. Joining a request that has not come back yet cannot return
 * anything different from making it again.
 */
describe('queryOnce coalescing', () => {
	const args = { variables: { account: 'hive:same' }, policy: 'NetworkOnly' } as const;
	let calls: () => number;

	beforeEach(() => {
		let n = 0;
		const f = vi.fn(async () => new Response(JSON.stringify(balancePayload(n++)), { status: 200 }));
		vi.stubGlobal('fetch', f);
		calls = () => f.mock.calls.length;
	});

	it('two identical queries in flight at once make ONE request', async () => {
		const [a, b] = await Promise.all([
			queryOnce(new GetAccountBalanceStore(), args),
			queryOnce(new GetAccountBalanceStore(), args)
		]);
		expect(calls()).toBe(1);
		expect(a.data?.getAccountRC?.amount).toBe(b.data?.getAccountRC?.amount);
	});

	it('but one asked AFTER the first answered is its own request', async () => {
		// The entry has to be cleared BEFORE the promise resolves. Clearing it
		// from a `.finally()` on a derived promise is a microtask too late and
		// this second call is handed the first call's answer.
		const first = await queryOnce(new GetAccountBalanceStore(), args);
		const second = await queryOnce(new GetAccountBalanceStore(), args);
		expect(calls()).toBe(2);
		expect(second.data?.getAccountRC?.amount).not.toBe(first.data?.getAccountRC?.amount);
	});

	it('different variables are different questions', async () => {
		await Promise.all([
			queryOnce(new GetAccountBalanceStore(), {
				variables: { account: 'hive:a' },
				policy: 'NetworkOnly'
			}),
			queryOnce(new GetAccountBalanceStore(), {
				variables: { account: 'hive:b' },
				policy: 'NetworkOnly'
			})
		]);
		expect(calls()).toBe(2);
	});

	it('reads `observer` only AFTER fetch(), which is what starts the client', async () => {
		// Houdini's `observer` is a lazy getter that calls getClient(), and
		// getClient() throws until fetch() has run initClient(). Keying the
		// coalescer on `store.observer.artifact.name` therefore broke every
		// call site at once; the name is on the store itself.
		const order: string[] = [];
		const store = {
			name: 'LazyObserver',
			fetch: async () => {
				order.push('fetch');
				return 'answer';
			},
			get observer() {
				order.push('observer');
				if (!order.includes('fetch')) throw new Error('getClient() before initClient()');
				return { cleanup: async () => {} };
			}
		};
		expect(await queryOnce(store as never, undefined as never)).toBe('answer');
		expect(order).toEqual(['fetch', 'observer']);
	});

	it('a store with no name is simply not joined', async () => {
		const store = () => ({
			fetch: async () => 'x',
			observer: { cleanup: async () => {} }
		});
		const [a, b] = await Promise.all([
			queryOnce(store() as never, undefined as never),
			queryOnce(store() as never, undefined as never)
		]);
		expect([a, b]).toEqual(['x', 'x']);
	});
});
