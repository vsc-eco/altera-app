/** The whole bill before the first click, and words for every step. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Preview } from './hiveEngine';
import type { Migration, Step } from './state';

const funds = vi.hoisted(() => ({ rc: 10_000, magiHbd: 0, hiveHbd: 100, hive: 10 }));
/** HBD that only cover RC used before. */
const hidden = vi.hoisted(() => ({ hbd: 0 }));
const no = vi.hoisted(() => ({ hbd: null as unknown, room: null as unknown }));
vi.mock('$lib/magiTransactions/needs', () => ({
	fundsOf: async () => ({ ...funds }),
	hbdMore: async (_: string, need: number[], have: number) =>
		need.map((rc) => Math.ceil((rc - have) / 1000) + hidden.hbd),
	enoughHbd: async () => {
		if (no.hbd) throw no.hbd;
	},
	enoughHiveRoom: async (_: string, ops: unknown[]) => {
		if (no.room) throw no.room;
		asked.push(JSON.stringify(ops).length);
	}
}));
vi.mock('./calls', () => ({ DEPLOY_FEE: '10.000' }));
vi.mock('../../client', () => ({ getHbdAssetName: () => 'HBD' }));
const asked: number[] = [];

const { budget } = await import('./budget');
const { Problem } = await import('$lib/magiTransactions/problem');
const { button, delay, when, STEPS, text } = await import('./words');

const seen = (rc: number, batches = 3) => ({ rc, batches }) as Preview;
beforeEach(() => {
	Object.assign(funds, { rc: 10_000, magiHbd: 0, hiveHbd: 100 });
	Object.assign(no, { hbd: null, room: null });
	asked.length = 0;
});

describe('budget', () => {
	it('says nothing when it all goes through', async () => {
		expect(await budget('alice', seen(9_000), 2)).toEqual({
			fees: 20,
			hiveHbd: 100,
			rc: 9_000,
			haveRc: 10_000,
			days: 0,
			short: []
		});
		expect(asked[0]).toBeGreaterThan(7_000); // Hive has to have room for a batch, not only for a click
	});

	it('names the HBD that does it at once, and the days without them', async () => {
		const b = await budget('alice', seen(30_000), 1);
		expect(b.days).toBe(10); // 20,000 more, 2,000 a day
		expect(b.short).toHaveLength(1);
		expect(b.short[0]).toMatchObject({ fix: { kind: 'topUp', hbd: 20, needRc: 30_000 } });
		// The fee is not offered away.
		funds.hiveHbd = 29;
		expect((await budget('alice', seen(30_000), 1)).short[0].fix).toBeUndefined();
		funds.hiveHbd = 30;
		expect((await budget('alice', seen(30_000), 1)).short[0].fix).toBeDefined();
		Object.assign(funds, { hiveHbd: 100 });
		hidden.hbd = 6;
		expect((await budget('alice', seen(30_000), 1)).short[0]).toMatchObject({
			message: expect.stringContaining('With 26 HBD more'),
			fix: { kind: 'topUp', hbd: 26 }
		});
		hidden.hbd = 0;
	});

	it('counts the RC that leave Magi with the fee', async () => {
		Object.assign(funds, { rc: 35_000, magiHbd: 25, hiveHbd: 0 });
		expect((await budget('alice', seen(30_000), 2)).short).toHaveLength(0);
		no.hbd = new Problem('No HBD', '', { kind: 'toHive', hbd: 20, needHbd: 20 });
		const { short, days } = await budget('alice', seen(30_000), 2);
		expect(short[1]).toMatchObject({
			title:
				'All steps together need about 30,000 RC, and you have 14,800 once the fee is in your Hive wallet.',
			message: expect.stringContaining('With 16 HBD more')
		});
		expect(short[1].fix).toBeUndefined();
		expect(days).toBe(6); // 15,200 more, 2,960 a day
	});

	it('collects everything that is short, and hides no real failure', async () => {
		no.hbd = new Problem('No HBD', '');
		no.room = new Problem('No room', '');
		expect((await budget('alice', seen(30_000), 1)).short.map((p) => p.title)).toEqual([
			'No HBD',
			'No room',
			'All steps together need about 30,000 RC, and you have 10,000.'
		]);
		// Before the first click there is nothing that was not sent.
		no.hbd = new Problem('No HBD', 'Nothing was sent. Get some.');
		expect((await budget('alice', seen(1), 1)).short[0].message).toBe('Get some.');
		no.hbd = new TypeError('bug');
		await expect(budget('alice', seen(1), 1)).rejects.toThrow('bug');
	});
});

describe('words', () => {
	const every: Step[] = [
		...(['closed', 'taken', 'unknown', 'stays', 'not_issuer', 'stopped', 'request'] as const),
		...(['snapshot', 'deploy_token', 'start', 'deploy_stake', 'attach_stake'] as const),
		...(['token_batches', 'stake_batches', 'finalize', 'list_token', 'approval'] as const),
		...(['declined', 'pool', 'init_pool', 'list_pool', 'done'] as const)
	];
	const m = (step: Step, more = {}) => ({ step, issuer: 'leofinance', ...more }) as Migration;

	it.each(every)('explains %s', (step) => {
		expect(text(m(step, { why: 'No website.' }), 'alice').length).toBeGreaterThan(25);
	});
	it('has a button for each step that is signed, and none for one that is waited for', () => {
		const waits = ['snapshot', 'approval', 'pool'];
		for (const step of STEPS.flatMap((s) => s.at))
			expect(!!button(step), step).toBe(!waits.includes(step));
	});

	it('tells the real issuer from a stranger', () => {
		expect(text(m('not_issuer'), 'alice')).toContain('Only @leofinance');
		expect(text(m('not_issuer'), 'alice', 'alice')).toContain('Our list still names @leofinance');
		expect(text(m('not_issuer', { token: 't', allIn: true }), 'bob')).toContain('is in. @leof');
		expect(text(m('token_batches', { helper: true }), 'bob')).toMatch(
			/^You are helping @leofinance\. One click/
		);
	});

	it('says why a snapshot takes long, for this request only', () => {
		const at = { block: 900 };
		const s = (code: string, request = 900) => ({ code, request, next: 1_800_000_000 }) as never;
		expect(delay(null, m('snapshot', at), 1000)).toBe('');
		expect(delay(null, m('snapshot', at), 1400)).toContain('longer than usual');
		expect(delay(s('often'), m('snapshot', at), 1000)).toContain('three times in five days');
		expect(delay(s('often', 800), m('snapshot', at), 1000)).toBe('');
		for (const code of ['issuer', 'staking', 'trouble', 'old', 'other'])
			expect(delay(s(code), m('snapshot', at), 1000)).not.toBe('');
		// Our trouble is not theirs: no advice to click, and a day for when it does not end.
		expect(delay(s('trouble'), m('snapshot', at), 1000)).toContain('Nothing to do for you');
		expect(delay(s('trouble'), m('snapshot', at), 1000)).toContain(
			when(Date.now() / 1000 + 28_700 * 3)
		);
		expect(delay(s('old'), m('snapshot', at), 1000)).toContain('Ask for a new snapshot');
		expect(delay(s('other'), m('snapshot', at), 1400)).toContain('longer than usual');
	});
});
