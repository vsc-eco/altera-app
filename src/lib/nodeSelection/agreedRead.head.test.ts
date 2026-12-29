/**
 * The Hive head that decides which Magi nodes are current is what a
 * majority of the listed Hive nodes report within HIVE_HEAD_MARGIN, settled as
 * soon as they have answered, never waiting for a node that hangs or does not
 * resolve. No such majority (split, too few answers): no head, and readAgreed
 * then counts every Magi node.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { hiveHeadBlock, HIVE_HEAD_MARGIN } = await import('./agreedRead');
const { nodesFor } = await import('./env');
const { currentNetwork } = await import('./select');

const HEAD = 112_805_730;
const NODES = nodesFor('hive', currentNetwork());

/** Per node: a head after `ms`, 'hang' (until its own timeout aborts it), or 'down'. */
type Plan = { head: number; ms?: number } | 'hang' | 'down';
let plan: Plan[] = [];

beforeEach(() => {
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: { signal?: AbortSignal }) => {
			const p = plan[NODES.indexOf(url)] ?? 'down';
			if (p === 'down') return Promise.reject(new TypeError('fetch failed'));
			if (p === 'hang')
				return new Promise((_, reject) =>
					init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
				);
			const reply = () => new Response(JSON.stringify({ result: { head_block_number: p.head } }));
			return p.ms
				? new Promise((r) => setTimeout(() => r(reply()), p.ms))
				: Promise.resolve(reply());
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

/** The head, with how long it took; 'still waiting' after 2 s. */
async function timed(): Promise<{ head: number | null | 'still waiting'; ms: number }> {
	const t0 = Date.now();
	const head = await Promise.race([
		hiveHeadBlock(),
		new Promise<'still waiting'>((r) => setTimeout(() => r('still waiting'), 2000))
	]);
	return { head, ms: Date.now() - t0 };
}

describe('hiveHeadBlock', () => {
	it('four listed nodes (the built-in list)', () => {
		expect(NODES.length).toBe(4);
	});

	it('three of four agreeing: settled at once, a node that hangs is not waited for', async () => {
		plan = [{ head: HEAD }, { head: HEAD + 1 }, { head: HEAD }, 'hang'];
		const { head, ms } = await timed();
		expect(head).toBe(HEAD);
		expect(ms).toBeLessThan(1000);
	});

	it('two agreeing answers are not a majority of four: the third is waited for', async () => {
		plan = [{ head: HEAD }, { head: HEAD }, { head: HEAD, ms: 60 }, 'down'];
		const { head, ms } = await timed();
		expect(head).toBe(HEAD);
		expect(ms).toBeGreaterThanOrEqual(50);
	});

	it('one node far off answering first: the three that agree set the head', async () => {
		plan = [
			{ head: HEAD - 1_000_000 },
			{ head: HEAD },
			{ head: HEAD + 1, ms: 60 },
			{ head: HEAD, ms: 60 }
		];
		const { head, ms } = await timed();
		expect(head).toBe(HEAD);
		expect(ms).toBeGreaterThanOrEqual(50);
	});

	it('two of four far behind (half the list): no head', async () => {
		const behind = HEAD - 1_000_000;
		plan = [{ head: behind }, { head: behind }, { head: HEAD }, { head: HEAD, ms: 60 }];
		expect((await timed()).head).toBeNull();
	});

	it('two of four far ahead (half the list): no head', async () => {
		const far = HEAD + 1_000_000;
		plan = [{ head: far }, { head: far }, { head: HEAD }, { head: HEAD, ms: 60 }];
		expect((await timed()).head).toBeNull();
	});

	it('only two nodes answer: two are not a majority of four, no head', async () => {
		plan = ['down', 'down', { head: HEAD }, { head: HEAD }];
		expect((await timed()).head).toBeNull();
	});

	it('a third answer further apart than the margin: the fourth is waited for', async () => {
		plan = [
			{ head: HEAD },
			{ head: HEAD },
			{ head: HEAD - HIVE_HEAD_MARGIN - 1 },
			{ head: HEAD, ms: 60 }
		];
		const { head, ms } = await timed();
		expect(head).toBe(HEAD);
		expect(ms).toBeGreaterThanOrEqual(50);
	});

	it('two high answers within the margin of a current node: the head moves by the margin at most', async () => {
		plan = [
			{ head: HEAD + HIVE_HEAD_MARGIN },
			{ head: HEAD + HIVE_HEAD_MARGIN },
			{ head: HEAD },
			'hang'
		];
		const { head } = await timed();
		expect(head).toBeGreaterThanOrEqual(HEAD);
		expect(head).toBeLessThanOrEqual(HEAD + HIVE_HEAD_MARGIN);
	});

	it('no node answers: null', async () => {
		plan = ['down', 'down', 'down', 'down'];
		expect((await timed()).head).toBeNull();
	});
});
