/** Nothing is signed twice, and nothing that was signed is forgotten. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const result = vi.hoisted(() => ({ now: { state: 'pending' } as object }));
vi.mock('$lib/magiTransactions/l2Result', () => ({ awaitL2Result: async () => result.now }));
vi.mock('../../client', () => ({
	vscNetworkId: 'vsc-mainnet',
	getHbdAssetName: () => 'HBD',
	getHiveAssetName: () => 'HIVE'
}));
const hive = vi.hoisted(() => ({ head: 1000 }));
vi.mock('$lib/magiTransactions/dhive', () => ({
	DHive: {
		database: { getDynamicGlobalProperties: async () => ({ head_block_number: hive.head }) }
	}
}));
vi.mock('$lib/vscQuery', () => ({ vscQuery: vi.fn() }));
const { Flow } = await import('./flow.svelte');

let step: string;
let who: string;
let node: 'up' | 'down';
const make = () =>
	new Flow<string>({
		read: async () => {
			if (node === 'down') throw new Error('The Magi node did not answer. Trying again.');
			return step;
		},
		mark: (s) => s,
		scope: () => who,
		poll: 1
	});
const run = vi.fn(async (): Promise<string | void> => 'tx1');

beforeEach(() => {
	localStorage.clear();
	[step, who, node] = ['one', 'alice:leo', 'up'];
	result.now = { state: 'pending' };
	run.mockReset().mockResolvedValue('tx1');
});

describe('Flow', () => {
	it('answers when the chain shows the next step', async () => {
		const f = make();
		await f.look();
		const p = f.act('Signing', 'one', run);
		await vi.waitFor(() => expect(f.sent?.tx).toBe('tx1'));
		expect(await f.act('Signing', 'one', run)).toBe(false); // a second click
		step = 'two';
		expect(await p).toBe(true);
		expect([f.now, f.sent, f.busy, f.problem]).toEqual(['two', null, '', null]);
		expect(run).toHaveBeenCalledOnce();
	});

	it('signs nothing when the chain is ahead of the screen', async () => {
		const f = make();
		await f.look();
		step = 'two';
		expect(await f.act('Signing', 'one', run)).toBe(false);
		expect(run).not.toHaveBeenCalled();
		expect(f.now).toBe('two');
	});

	it('signs nothing when the chain cannot be read', async () => {
		const f = make();
		await f.look();
		node = 'down';
		expect(await f.act('Signing', 'one', run)).toBe(false);
		expect(run).not.toHaveBeenCalled();
		expect(f.trouble).not.toBeNull();
		expect(f.now).toBe('one'); // what was there stays on the screen
		node = 'up';
		await f.look();
		expect(f.trouble).toBeNull();
	});

	it('still knows of it after a reload, for this token and account only', async () => {
		const f = make();
		await f.look();
		void f.act('Signing', 'one', run);
		await vi.waitFor(() => expect(f.sent).not.toBeNull());
		const g = make();
		g.reset();
		expect(g.sent?.tx).toBe('tx1');
		expect(await g.act('Signing', 'one', run)).toBe(false);
		who = 'alice:sps';
		g.reset();
		expect(g.sent).toBeNull();
		who = 'alice:leo';
		g.reset();
		step = 'two';
		await g.look();
		expect(g.sent).toBeNull();
		g.reset();
		expect(g.sent).toBeNull();
	});

	it('shows the refusal, and lets it be tried again', async () => {
		const f = make();
		await f.look();
		result.now = { state: 'failed', error: 'cost limit exceeded' };
		expect(await f.act('Signing', 'one', run)).toBe(false);
		expect(f.problem?.message).toContain('Nothing was carried out');
		expect(f.sent).toBeNull();
		result.now = { state: 'pending' };
		const p = f.act('Signing', 'one', run);
		await vi.waitFor(() => expect(f.sent).not.toBeNull());
		step = 'two';
		expect(await p).toBe(true);
		expect(f.problem).toBeNull();
	});

	it('takes a step that somebody else did as done, whatever became of ours', async () => {
		const f = make();
		await f.look();
		result.now = { state: 'failed', error: 'batch 3 is in already' };
		run.mockImplementation(async () => {
			step = 'two';
			return 'tx1';
		});
		expect(await f.act('Signing', 'one', run)).toBe(true);
		expect(f.problem).toBeNull();
	});

	it('gives a signature up that Hive never took', async () => {
		const f = make();
		localStorage.setItem(
			'sent:vsc-mainnet:alice:leo',
			JSON.stringify({ tx: 'old', at: Date.now() - 7 * 60_000, mark: 'one', what: 'Signing' })
		);
		f.reset();
		result.now = { state: 'pending' }; // the node has read it, or says nothing of itself
		await f.look();
		expect(f.sent?.tx).toBe('old');
		// Not seen, by a node that is behind: signing again would do it twice.
		[result.now, hive.head] = [{ state: 'pending', unseenAt: 900 }, 1000];
		await f.look();
		expect(f.sent?.tx).toBe('old');
		expect([f.now, f.problem]).toEqual(['one', null]);
		expect(f.trouble).toMatchObject({
			title: 'The Magi node this page reads is 5 minutes behind.',
			message: expect.stringContaining('Do not sign it again')
		});
		result.now = { state: 'pending', unseenAt: 999 };
		await f.look();
		expect([f.sent, f.trouble]).toEqual([null, null]);
		expect(f.problem).toMatchObject({ title: 'Hive did not take the last signature.' });
	});

	it('gives no second signature right after a wallet that did not say no', async () => {
		vi.useFakeTimers();
		const f = make();
		await f.look();
		run.mockRejectedValue(
			new Error('There was an error broadcasting this transaction, please try again.')
		);
		const p = f.act('Signing', 'one', run);
		await vi.advanceTimersByTimeAsync(14_000);
		expect(f.busy).toBe('Signing');
		await vi.advanceTimersByTimeAsync(2000);
		expect(await p).toBe(false);
		expect(f.busy).toBe('');
		vi.useRealTimers();
	});

	it('keeps what was signed with the token it was signed for', async () => {
		const f = make();
		await f.look();
		run.mockImplementation(async () => {
			who = 'alice:sps'; // the person picked another token while the wallet was open
			f.reset();
			return 'tx1';
		});
		expect(await f.act('Signing', 'one', run)).toBe(false);
		expect(f.sent).toBeNull();
		expect(localStorage.getItem('sent:vsc-mainnet:alice:leo')).toContain('tx1');
	});
});
