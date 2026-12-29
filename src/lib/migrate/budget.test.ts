/** What is short before the click, and words for every step. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NameStatus } from './files';
import type { Migration, Step } from './state';

const no = vi.hoisted(() => ({ hbd: null as unknown, room: null as unknown }));
const asked = vi.hoisted(() => [] as unknown[]);
vi.mock('$lib/magiTransactions/needs', () => ({
	enoughHbd: async (_: string, fee: number, what: string) => {
		asked.push([fee, what]);
		if (no.hbd) throw no.hbd;
	},
	enoughHiveRoom: async () => {
		if (no.room) throw no.room;
	}
}));
vi.mock('./calls', () => ({ DEPLOY_FEE: '10.000' }));

const { shortOf } = await import('./budget');
const { Problem } = await import('$lib/magiTransactions/problem');
const { delay, DOING, text, unanswered, when } = await import('./words');

beforeEach(() => {
	Object.assign(no, { hbd: null, room: null });
	asked.length = 0;
});

describe('what is short', () => {
	it('asks for the HBD of what is paid now, and for none when all is paid', async () => {
		expect(await shortOf('alice', 2)).toEqual([]);
		expect(await shortOf('alice', 1)).toEqual([]);
		expect(await shortOf('alice', 0)).toEqual([]);
		expect(asked).toEqual([
			[20, 'the two contracts'],
			[10, 'the contract']
		]);
	});

	it('collects everything that is short, and hides no real failure', async () => {
		no.hbd = new Problem('No HBD', 'Nothing was sent. Get some.');
		no.room = new Problem('No room', '');
		const short = await shortOf('alice', 1);
		expect(short.map((p) => p.title)).toEqual(['No HBD', 'No room']);
		// Before the click there is nothing that was not sent.
		expect(short[0].message).toBe('Get some.');
		no.hbd = new TypeError('bug');
		await expect(shortOf('alice', 1)).rejects.toThrow('bug');
	});
});

describe('words', () => {
	const every: Step[] = [
		...(['closed', 'taken', 'unknown', 'stays', 'not_issuer', 'stopped', 'request'] as const),
		...(['snapshot', 'contracts', 'copying', 'list_token', 'approval'] as const),
		...(['declined', 'pool', 'done'] as const)
	];
	const m = (step: Step, more = {}) => ({ step, issuer: 'leofinance', ...more }) as Migration;
	const say = (at: Migration, ...who: [string, string?]) => text(at.step, at, ...who);

	it.each(every)('explains %s', (step) => {
		expect(say(m(step, { why: 'No website.' }), 'alice').length).toBeGreaterThan(5);
	});
	it('goes on by itself everywhere but where a person or magi.dao has to say yes', () => {
		const stops = ['closed', 'taken', 'unknown', 'stays', 'not_issuer', 'stopped', 'request'];
		for (const step of every) {
			const on = ![...stops, 'approval', 'declined', 'done'].includes(step);
			expect(!!DOING[step], step).toBe(on);
			expect(/Nothing more to do for you.*close this page/.test(say(m(step), 'alice'))).toBe(on);
		}
	});

	it('tells the real issuer from a stranger', () => {
		expect(say(m('not_issuer'), 'alice')).toContain('Only @leofinance');
		expect(say(m('not_issuer'), 'alice', 'alice')).toContain('Our list still names @leofinance');
		expect(say(m('not_issuer', { issuer: 'null' }), 'alice', 'null')).toMatch(
			/^Nobody has the key/
		);
	});

	const s = (code: string, request = '900') =>
		({ code, request, left: 0, next: 1_800_000_000 }) as NameStatus;
	const at = (more = {}) => m('snapshot', { block: 900, ...more });

	it('asks for another click only when this one gets no answer any more', () => {
		expect(unanswered(null, at())).toBe('');
		expect(unanswered(s('often'), at())).toContain('three times in five days');
		expect(unanswered(s('often', '800'), at())).toBe('');
		expect(unanswered(s('old'), at())).toContain('no quiet minute');
		for (const code of ['soon', 'other', 'issuer', 'staking', 'trouble'])
			expect(unanswered(s(code), at()), code).toBe('');
		expect(unanswered(null, m('request'))).toBe('');
		expect(unanswered(null, m('request', { voided: true }))).toContain('not get the same list');
		expect(unanswered(null, m('request', { lapsed: true }))).toContain('more than a day old');
	});

	it('says why a list takes long, for this click only', () => {
		for (const code of ['issuer', 'staking', 'trouble'])
			expect(delay(s(code), at()), code).not.toBe('');
		expect(delay(s('trouble', '800'), at())).toBe('');
		// One of our two machines is through: nothing the issuer has to know.
		for (const code of ['soon', 'other']) expect(delay(s(code), at())).toBe('');
		expect(delay(null, at())).toBe('');
	});

	it('names a day when there is none', () => expect(when()).toBe('tomorrow'));
});
