import { describe, expect, it, vi } from 'vitest';
import {
	fetchTxContexts,
	hiveAccountOf,
	startingToBlock,
	walkHiveEngine,
	walkHiveHistory,
	walkLedger,
	type LedgerPageArgs
} from './fetchTaxExport';
import type { HiveEngineEvent, HiveHistoryEntry, HydratedTx, LedgerExportRecord } from './taxRows';

const DID = 'hive:tibfox';

function rec(block: number, iso: string, id = `${block}-${iso}`): LedgerExportRecord {
	return {
		id,
		amount: -1000,
		asset: 'hive',
		block_height: block,
		from: '',
		owner: DID,
		timestamp: iso,
		type: 'transfer',
		tx_id: ''
	};
}

/** A fetcher serving fixed pages in order, recording the args it was called with. */
function pager(pages: LedgerExportRecord[][]) {
	const calls: LedgerPageArgs[] = [];
	let i = 0;
	return {
		calls,
		fetch: async (args: LedgerPageArgs) => {
			calls.push({ ...args });
			return pages[i++] ?? [];
		}
	};
}

describe('startingToBlock', () => {
	it('starts at the head when there is no end date', () => {
		expect(startingToBlock(null)).toBeUndefined();
	});

	it('starts above the estimated end block, never below it', () => {
		// The estimate comes from a linear block-time model and can be hours out.
		// Too high costs a page the timestamp check then drops; too low would
		// silently lose the newest days of the range, so the slack is one-sided.
		const estimate = () => 100_000;
		const at = startingToBlock(new Date('2026-06-01T00:00:00Z'), estimate);
		expect(at).toBeGreaterThan(100_000);
	});

	it('does not hand the node a negative height', () => {
		expect(startingToBlock(new Date('2020-01-01T00:00:00Z'), () => -10_000_000)).toBeUndefined();
	});
});

describe('walkLedger', () => {
	it('stops when a page comes back short — the end of this account\u2019s history', async () => {
		const p = pager([[rec(100, '2026-12-01T00:00:00'), rec(99, '2026-11-30T00:00:00')]]);
		const out = await walkLedger(p.fetch, { start: null, end: null, pageSize: 10 });
		expect(out.records).toHaveLength(2);
		expect(out.truncated).toBe(false);
		expect(p.calls).toHaveLength(1);
	});

	it('stops on an empty page', async () => {
		const p = pager([[]]);
		const out = await walkLedger(p.fetch, { start: null, end: null, pageSize: 10 });
		expect(out.records).toEqual([]);
		expect(p.calls).toHaveLength(1);
	});

	it('moves the cursor to one below the page\u2019s oldest block', async () => {
		const p = pager([
			[rec(100, '2026-12-01T00:00:00'), rec(90, '2026-11-01T00:00:00')],
			[rec(80, '2026-10-01T00:00:00')]
		]);
		const out = await walkLedger(p.fetch, { start: null, end: null, pageSize: 2 });
		expect(out.records).toHaveLength(3);
		expect(p.calls[0].toBlock).toBeUndefined();
		expect(p.calls[1].toBlock).toBe(89);
		expect(p.calls[1].offset).toBe(0);
	});

	it('walks a crowded block with offset instead of skipping the rest of it', async () => {
		// A full page whose records all sit in ONE block: moving the cursor to
		// height-1 would drop whatever of that block the page did not reach.
		const p = pager([
			[rec(100, '2026-12-01T00:00:00', 'a'), rec(100, '2026-12-01T00:00:01', 'b')],
			[rec(100, '2026-12-01T00:00:02', 'c')]
		]);
		const out = await walkLedger(p.fetch, { start: null, end: null, pageSize: 2 });
		expect(p.calls[1].toBlock).toBeUndefined();
		expect(p.calls[1].offset).toBe(2);
		expect(out.records.map((r) => r.id)).toEqual(['a', 'b', 'c']);
	});

	it('skips records newer than the end date, since the cursor starts above it', async () => {
		const p = pager([
			[rec(100, '2026-12-20T00:00:00', 'too-new'), rec(90, '2026-06-01T00:00:00', 'keep')]
		]);
		const out = await walkLedger(p.fetch, {
			start: null,
			end: new Date('2026-12-01T00:00:00Z'),
			pageSize: 2
		});
		expect(out.records.map((r) => r.id)).toEqual(['keep']);
	});

	it('stops at the first record older than the start date', async () => {
		const p = pager([
			[rec(100, '2026-06-01T00:00:00', 'keep'), rec(90, '2025-12-01T00:00:00', 'too-old')],
			[rec(80, '2025-11-01T00:00:00', 'never-asked')]
		]);
		const out = await walkLedger(p.fetch, {
			start: new Date('2026-01-01T00:00:00Z'),
			end: null,
			pageSize: 2
		});
		expect(out.records.map((r) => r.id)).toEqual(['keep']);
		// Everything behind that record is older still, so no second page.
		expect(p.calls).toHaveLength(1);
	});

	it('reports truncation at the page ceiling instead of handing back a short file quietly', async () => {
		// Always a full page, always a new block: the walk never finds an end.
		let block = 1_000_000;
		const fetchPage = async () => [
			rec(block--, '2026-06-01T00:00:00'),
			rec(block--, '2026-06-01T00:00:00')
		];
		const out = await walkLedger(fetchPage, {
			start: null,
			end: null,
			pageSize: 2,
			maxPages: 3
		});
		expect(out.truncated).toBe(true);
		expect(out.records).toHaveLength(6);
	});

	it('stops when the caller cancels, without claiming truncation', async () => {
		let cancelled = false;
		const p = pager([
			[rec(100, '2026-12-01T00:00:00'), rec(99, '2026-11-01T00:00:00')],
			[rec(98, '2026-10-01T00:00:00'), rec(97, '2026-09-01T00:00:00')]
		]);
		const out = await walkLedger(
			async (args) => {
				const page = await p.fetch(args);
				cancelled = true;
				return page;
			},
			{ start: null, end: null, pageSize: 2, isCancelled: () => cancelled }
		);
		expect(out.truncated).toBe(false);
		expect(p.calls).toHaveLength(1);
	});

	it('reports each page as it lands, with the oldest timestamp it saw', async () => {
		const seen: number[] = [];
		const p = pager([[rec(100, '2026-12-01T00:00:00'), rec(90, '2026-11-01T00:00:00')]]);
		await walkLedger(p.fetch, {
			start: null,
			end: null,
			pageSize: 10,
			onPage: (records, oldest) => {
				seen.push(records.length);
				expect(oldest?.toISOString()).toBe('2026-11-01T00:00:00.000Z');
			}
		});
		expect(seen).toEqual([2]);
	});

	it('never asks the node for a negative block height', async () => {
		const p = pager([[rec(1, '2026-12-01T00:00:00'), rec(0, '2026-11-01T00:00:00')]]);
		const out = await walkLedger(p.fetch, { start: null, end: null, pageSize: 2 });
		expect(p.calls).toHaveLength(1);
		expect(out.records).toHaveLength(2);
	});
});

describe('fetchTxContexts', () => {
	const tx = (id: string): HydratedTx => ({
		id,
		ops: [{ index: 0, type: 'transfer', data: { from: DID, to: 'hive:bob', asset: 'hive' } }]
	});

	it('asks in chunks, because the node caps a query at 100 field selections', async () => {
		const fetchChunk = vi.fn(async (ids: string[]) => ids.map(tx));
		const ids = Array.from({ length: 7 }, (_, i) => `tx${i}`);
		const out = await fetchTxContexts(ids, { chunkSize: 3, fetchChunk });
		expect(fetchChunk).toHaveBeenCalledTimes(3);
		expect(out.size).toBe(7);
	});

	it('keeps going when one chunk fails — a missing column beats a failed export', async () => {
		const fetchChunk = vi.fn(async (ids: string[]) => {
			if (ids.includes('tx1')) throw new Error('node said no');
			return ids.map(tx);
		});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const out = await fetchTxContexts(['tx0', 'tx1', 'tx2'], { chunkSize: 1, fetchChunk });
		expect(out.has('tx0')).toBe(true);
		expect(out.has('tx1')).toBe(false);
		expect(out.has('tx2')).toBe(true);
		warn.mockRestore();
	});

	it('drops empty ids rather than asking the node about nothing', async () => {
		const fetchChunk = vi.fn(async (ids: string[]) => ids.map(tx));
		await fetchTxContexts(['', 'tx1', ''], { chunkSize: 10, fetchChunk });
		expect(fetchChunk).toHaveBeenCalledWith(['tx1']);
	});

	it('asks for nothing at all when there are no ids', async () => {
		const fetchChunk = vi.fn();
		await fetchTxContexts([], { fetchChunk });
		expect(fetchChunk).not.toHaveBeenCalled();
	});

	it('stops when the caller cancels', async () => {
		const fetchChunk = vi.fn(async (ids: string[]) => ids.map(tx));
		await fetchTxContexts(['a', 'b', 'c'], { chunkSize: 1, fetchChunk, isCancelled: () => true });
		expect(fetchChunk).not.toHaveBeenCalled();
	});
});

describe('hiveAccountOf', () => {
	it('gives the Hive name behind a hive DID', () => {
		expect(hiveAccountOf('hive:tibfox')).toBe('tibfox');
		expect(hiveAccountOf('hive:tibfox.vsc')).toBe('tibfox.vsc');
	});

	it('gives null for an account that has no Hive history at all', () => {
		// An Ethereum or Bitcoin DID: offering it a Hive export would only ever
		// come back empty.
		expect(hiveAccountOf('did:pkh:eip155:1:0xAbC')).toBeNull();
		expect(hiveAccountOf('did:pkh:bip122:0000:bc1qxyz')).toBeNull();
		expect(hiveAccountOf('hive:')).toBeNull();
		expect(hiveAccountOf('hive:NOT A NAME')).toBeNull();
	});
});

describe('walkHiveHistory', () => {
	const entry = (index: number, iso: string): HiveHistoryEntry => [
		index,
		{ trx_id: `t${index}`, block: 1000 + index, timestamp: iso, op: ['transfer', {}] }
	];

	it('starts at the node\u2019s "newest" cursor, then walks real indexes back', async () => {
		const calls: [number, number][] = [];
		const pages: HiveHistoryEntry[][] = [
			// A page is ASCENDING by history index.
			[entry(10, '2026-06-01T00:00:00'), entry(11, '2026-06-02T00:00:00')],
			[entry(8, '2026-05-01T00:00:00')]
		];
		let i = 0;
		const out = await walkHiveHistory(
			async (cursor, limit) => {
				calls.push([cursor, limit]);
				return pages[i++] ?? [];
			},
			{ start: null, end: null, pageSize: 2 }
		);
		expect(calls[0][0]).toBe(-1);
		// One below the first index of the previous page.
		expect(calls[1][0]).toBe(9);
		expect(out.entries).toHaveLength(3);
	});

	it('never asks for more operations than the cursor has behind it', async () => {
		const calls: [number, number][] = [];
		await walkHiveHistory(
			async (cursor, limit) => {
				calls.push([cursor, limit]);
				return calls.length === 1
					? [entry(4, '2026-06-01T00:00:00'), entry(5, '2026-06-02T00:00:00')]
					: [];
			},
			{ start: null, end: null, pageSize: 100 }
		);
		// Second call: cursor 3, so limit 3 — asking for 100 would be rejected.
		expect(calls[1]).toEqual([3, 3]);
	});

	it('reads a page newest-first and stops below the start date', async () => {
		const out = await walkHiveHistory(
			async () => [entry(10, '2025-06-01T00:00:00'), entry(11, '2026-06-02T00:00:00')],
			{ start: new Date('2026-01-01T00:00:00Z'), end: null, pageSize: 2 }
		);
		expect(out.entries.map((e) => e[0])).toEqual([11]);
	});

	it('skips operations newer than the end date', async () => {
		let served = false;
		const out = await walkHiveHistory(
			async () => {
				if (served) return [];
				served = true;
				return [entry(10, '2026-06-01T00:00:00'), entry(11, '2026-12-02T00:00:00')];
			},
			{ start: null, end: new Date('2026-07-01T00:00:00Z'), pageSize: 2 }
		);
		expect(out.entries.map((e) => e[0])).toEqual([10]);
	});

	it('stops at index 0 rather than asking for a negative cursor', async () => {
		let calls = 0;
		await walkHiveHistory(
			async () => {
				calls += 1;
				return [entry(0, '2026-06-01T00:00:00'), entry(1, '2026-06-02T00:00:00')];
			},
			{ start: null, end: null, pageSize: 2 }
		);
		expect(calls).toBe(1);
	});

	it('reports truncation at the page ceiling', async () => {
		let index = 100000;
		const out = await walkHiveHistory(
			async () => {
				index -= 2;
				return [entry(index, '2026-06-01T00:00:00'), entry(index + 1, '2026-06-01T00:00:00')];
			},
			{ start: null, end: null, pageSize: 2, maxPages: 3 }
		);
		expect(out.truncated).toBe(true);
	});

	it('stops when the caller cancels', async () => {
		let calls = 0;
		await walkHiveHistory(
			async () => {
				calls += 1;
				return [entry(500, '2026-06-01T00:00:00'), entry(501, '2026-06-01T00:00:00')];
			},
			{ start: null, end: null, pageSize: 2, isCancelled: () => calls >= 1 }
		);
		expect(calls).toBe(1);
	});
});

describe('walkHiveEngine', () => {
	const event = (id: string): HiveEngineEvent => ({
		_id: id,
		blockNumber: 1,
		transactionId: id,
		timestamp: 1798113450,
		operation: 'tokens_transfer',
		from: 'a',
		to: 'b',
		symbol: 'BEE',
		quantity: '1'
	});

	it('pages by offset until a short page, which is the end', async () => {
		const offsets: number[] = [];
		const out = await walkHiveEngine(
			async (offset) => {
				offsets.push(offset);
				return offsets.length === 1 ? [event('a'), event('b')] : [event('c')];
			},
			{ pageSize: 2 }
		);
		expect(offsets).toEqual([0, 2]);
		expect(out.events).toHaveLength(3);
		expect(out.truncated).toBe(false);
	});

	it('stops on an empty page', async () => {
		const out = await walkHiveEngine(async () => [], { pageSize: 2 });
		expect(out.events).toEqual([]);
	});

	it('reports truncation at the ceiling, since curation rewards run to thousands', async () => {
		const out = await walkHiveEngine(async () => [event('a'), event('b')], {
			pageSize: 2,
			maxPages: 3
		});
		expect(out.truncated).toBe(true);
		expect(out.events).toHaveLength(6);
	});

	it('retries a dropped page, since the service answers 503 under load', async () => {
		let calls = 0;
		const out = await walkHiveEngine(
			async () => {
				calls += 1;
				if (calls === 2) throw new Error('accounts.hive-engine.com answered 503');
				return calls >= 3 ? [event('c')] : [event('a'), event('b')];
			},
			{ pageSize: 2 }
		);
		expect(calls).toBe(3);
		expect(out.events).toHaveLength(3);
		expect(out.truncated).toBe(false);
	});

	it('keeps the rows it already has when a page fails for good', async () => {
		let calls = 0;
		const out = await walkHiveEngine(
			async () => {
				calls += 1;
				if (calls === 1) return [event('a'), event('b')];
				throw new Error('503');
			},
			{ pageSize: 2 }
		);
		// Thousands of curation rewards must not be thrown away over one bad page.
		expect(out.events).toHaveLength(2);
		expect(out.truncated).toBe(true);
	});

	it('gives up loudly when the very first page fails', async () => {
		await expect(
			walkHiveEngine(
				async () => {
					throw new Error('503');
				},
				{ pageSize: 2 }
			)
		).rejects.toThrow('503');
	});

	it('stops when the caller cancels', async () => {
		let calls = 0;
		await walkHiveEngine(
			async () => {
				calls += 1;
				return [event('a'), event('b')];
			},
			{ pageSize: 2, isCancelled: () => calls >= 1 }
		);
		expect(calls).toBe(1);
	});
});
