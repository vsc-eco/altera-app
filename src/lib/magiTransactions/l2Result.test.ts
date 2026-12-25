import { afterEach, describe, expect, it, vi } from 'vitest';
import { awaitL2Result } from './l2Result';

/** A node that gives these answers one after the other, the last one for good. */
const node = (...rows: Array<{ status: string; error?: string } | null>) =>
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			const row = rows.length > 1 ? rows.shift() : rows[0];
			return Response.json({
				data: {
					findTransaction: row ? [{ id: 'x', error: null, ...row }] : [],
					localNodeInfo: { last_processed_block: 77 }
				}
			});
		})
	);
const wait = (timeoutMs = 200) => awaitL2Result('x', { intervalMs: 1, timeoutMs });

afterEach(() => vi.unstubAllGlobals());

describe('awaitL2Result', () => {
	it('waits for what became of a call, not for the node having read it', async () => {
		node(null, { status: 'INCLUDED' }, { status: 'FAILED', error: 'not yours' });
		expect(await wait()).toEqual({ state: 'failed', status: 'FAILED', error: 'not yours' });
		node({ status: 'INCLUDED' }, { status: 'CONFIRMED' });
		expect(await wait()).toEqual({ state: 'confirmed', status: 'CONFIRMED' });
	});
	it('says pending for a call that was read and not carried out in time', async () => {
		node({ status: 'INCLUDED' });
		expect(await wait(20)).toEqual({ state: 'pending' });
		expect(await wait(0)).toEqual({ state: 'pending' });
	});
	it('says how far a node has read that does not know it', async () => {
		node(null);
		expect(await wait(0)).toEqual({ state: 'pending', unseenAt: 77 });
	});
});
