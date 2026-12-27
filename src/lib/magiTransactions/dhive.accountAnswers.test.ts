/**
 * On mainnet (24.12): one listed Hive node did not resolve, and dhive's
 * timeout never aborts a request in flight, so the agreed account check waited
 * on it. Every node is now a bounded fetch, and the check answers as soon as the
 * nodes still open cannot change the outcome.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hiveAccountAnswers, HIVE_ACCOUNT_TIMEOUT_MS } from './dhive';
import { hiveAccountExists } from './bitcoin/swapDeposit';

const seen: { url: string; signal?: AbortSignal | null }[] = [];
function stub(answer: (i: number) => 'yes' | 'no' | 'hang' | 'fail') {
	seen.length = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init?: RequestInit) => {
			const i = seen.push({ url, signal: init?.signal }) - 1;
			const a = answer(i);
			if (a === 'hang') return new Promise(() => {});
			if (a === 'fail') return Promise.reject(new TypeError('fetch failed'));
			const result = a === 'yes' ? [{ name: 'bob' }] : [];
			return Promise.resolve(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result })));
		})
	);
}
afterEach(() => vi.unstubAllGlobals());

describe('hiveAccountAnswers: bounded, every node at once', () => {
	it('asks every listed node, each with its own time limit', async () => {
		stub(() => 'yes');
		const { asked, answers } = await hiveAccountAnswers('bob');
		expect(asked).toBeGreaterThanOrEqual(3);
		expect(answers).toEqual(Array(asked).fill(true));
		expect(new Set(seen.map((s) => s.url)).size).toBe(asked);
		for (const s of seen) expect(s.signal).toBeInstanceOf(AbortSignal);
	});

	it('a slow connection, every node answering after 40 s: the answer (5 s refused it)', async () => {
		vi.useFakeTimers();
		// AbortSignal.timeout runs on a real timer; drive it from the fake clock.
		vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
			const c = new AbortController();
			setTimeout(() => c.abort(new DOMException('timed out', 'TimeoutError')), ms);
			return c.signal;
		});
		try {
			vi.stubGlobal(
				'fetch',
				vi.fn((_url: string, init?: RequestInit) => {
					const body = JSON.stringify({ jsonrpc: '2.0', id: 1, result: [{ name: 'bob' }] });
					return new Promise((resolve, reject) => {
						init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
						setTimeout(() => resolve(new Response(body)), 40_000);
					});
				})
			);
			const p = hiveAccountExists('bob');
			await vi.advanceTimersByTimeAsync(40_001);
			expect(await p).toBe(true);
		} finally {
			vi.restoreAllMocks();
			vi.useRealTimers();
		}
	});

	it('every node hanging: no answer once the limit runs out, not forever', async () => {
		vi.useFakeTimers();
		vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
			const c = new AbortController();
			setTimeout(() => c.abort(new DOMException('timed out', 'TimeoutError')), ms);
			return c.signal;
		});
		try {
			vi.stubGlobal(
				'fetch',
				vi.fn(
					(_url: string, init?: RequestInit) =>
						new Promise((_, reject) =>
							init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
						)
				)
			);
			const p = hiveAccountExists('bob');
			const settled = expect(p).rejects.toThrow('did not agree');
			await vi.advanceTimersByTimeAsync(HIVE_ACCOUNT_TIMEOUT_MS + 10);
			await settled;
		} finally {
			vi.restoreAllMocks();
			vi.useRealTimers();
		}
	});

	it('a node that never answers does not hold the check once the others agree', async () => {
		stub((i) => (i === 0 ? 'hang' : 'yes'));
		const t = Date.now();
		expect(await hiveAccountExists('bob')).toBe(true);
		expect(Date.now() - t).toBeLessThan(1000);
	});

	it('a node that does not resolve counts as no answer', async () => {
		stub((i) => (i === 0 ? 'fail' : 'no'));
		expect(await hiveAccountExists('bob')).toBe(false);
	});

	it('one wrong node among good ones: the good answer', async () => {
		stub((i) => (i === 0 ? 'yes' : 'no'));
		expect(await hiveAccountExists('bobb')).toBe(false);
	});
});
