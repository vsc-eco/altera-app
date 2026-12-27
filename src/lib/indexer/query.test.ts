/**
 * The pool registry and the token overview are each read by several parts of a
 * page as it loads, and every caller was its own request to the indexer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../client', () => ({
	getMagiIndexerBaseUrl: () => 'https://indexer.test',
	GQL_PROXY_INDEXER: 'https://indexer.test/gql',
	gqlUpstreamHeaders: () => ({ 'content-type': 'application/json' })
}));
const { hasuraQueryRaw, hasuraQuery } = await import('./query');

const Q = 'query Thing { rows { id } }';
let calls: () => number;

beforeEach(() => {
	let n = 0;
	const f = vi.fn(
		async () => new Response(JSON.stringify({ data: { rows: [{ id: n++ }] } }), { status: 200 })
	);
	vi.stubGlobal('fetch', f);
	calls = () => f.mock.calls.length;
});

describe('hasuraQueryRaw', () => {
	it('two identical questions asked at once share one answer', async () => {
		const [a, b] = await Promise.all([hasuraQueryRaw(Q, { a: 1 }), hasuraQueryRaw(Q, { a: 1 })]);
		expect(calls()).toBe(1);
		expect(a.data).toEqual(b.data);
	});

	it('one asked after the first answered is its own request', async () => {
		const first = await hasuraQueryRaw<{ rows: { id: number }[] }>(Q, { a: 1 });
		const second = await hasuraQueryRaw<{ rows: { id: number }[] }>(Q, { a: 1 });
		expect(calls()).toBe(2);
		expect(second.data?.rows[0].id).not.toBe(first.data?.rows[0].id);
	});

	it('different variables are different questions', async () => {
		await Promise.all([hasuraQueryRaw(Q, { a: 1 }), hasuraQueryRaw(Q, { a: 2 })]);
		expect(calls()).toBe(2);
	});

	it('a failure reaches BOTH callers and leaves nothing behind', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('offline');
			})
		);
		const both = await Promise.allSettled([
			hasuraQueryRaw(Q, { a: 1 }),
			hasuraQueryRaw(Q, { a: 1 })
		]);
		expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected']);
		// The entry is gone, so the next attempt really is attempted.
		let tried = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				tried++;
				return new Response(JSON.stringify({ data: { rows: [] } }), { status: 200 });
			})
		);
		await hasuraQueryRaw(Q, { a: 1 });
		expect(tried).toBe(1);
	});

	it('hasuraQuery still unwraps data and reports errors', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(JSON.stringify({ data: null, errors: [{ message: 'boom' }] }), {
						status: 200
					})
			)
		);
		expect(await hasuraQuery(Q, { a: 3 })).toBeNull();
		expect(err).toHaveBeenCalled();
		err.mockRestore();
	});
});
