import { beforeEach, expect, test, vi } from 'vitest';

/** What the node answers: '' for a call it takes. */
let refused: string[] = [];
let tried: Array<{ contract: string; action: string; payload: string }> = [];
vi.mock('$lib/magiTransactions/contractCalls', async (load) => ({
	...(await load<object>()),
	tryOut: async (_: string, calls: typeof tried) => {
		tried = calls;
		return {
			refused: calls.map((_, i) => refused[i] ?? ''),
			need: [],
			used: [],
			have: 0,
			block: 0
		};
	}
}));

import { tryLive } from './calls';
import type { Lists } from './lists';
import type { Migration } from './state';

const m = (stake?: string) => ({ step: 'finalize', name: 'x', token: 'vsc1T', stake }) as Migration;
const lists = (...rows: string[]) =>
	({
		liquid: rows.map((r) => ({ account: r.split(':')[0], value: r.split(':')[1] })),
		staking: []
	}) as unknown as Lists;
const live = [{ contract: 'vsc1T', action: 'finalize', payload: '' }];
const actions = () => tried.map((c) => c.action);

beforeEach(() => ([refused, tried] = [[], []]));

test('a sound token passes, and everything holders do next was tried behind "Go live"', async () => {
	await tryLive('me', m('vsc1S'), lists('ann:5', 'me:2'), live);
	expect(actions()).toEqual(['finalize', 'transfer', 'increaseAllowance', 'stake', 'unstake']);
	expect(tried[1].payload).toBe('{"to":"hive:ann","amount":"1"}');
});

test.each([1, 2, 3, 4])('call %i refused: it does not go live', async (i) => {
	refused[i] = 'broken';
	await expect(tryLive('me', m('vsc1S'), lists('ann:5', 'me:2'), live)).rejects.toMatchObject({
		title: 'The finished token failed its last check.',
		why: 'broken'
	});
});

test('"Go live" itself refused keeps its own message', async () => {
	refused[0] = 'the last batch is not in';
	await expect(tryLive('me', m(), lists('ann:5', 'me:2'), live)).rejects.not.toMatchObject({
		title: 'The finished token failed its last check.'
	});
});

test('no staking contract: only a transfer. Nothing to try it with: never in the way', async () => {
	await tryLive('me', m(), lists('ann:5', 'me:2'), live);
	expect(actions()).toEqual(['finalize', 'transfer']);
	for (const l of [lists('ann:5'), lists('ann:5', 'me:1'), lists()]) {
		tried = [];
		await tryLive('me', m('vsc1S'), l, live);
		expect(tried).toEqual([]);
	}
});

test('no more calls than a node tries in one go, and never one of "Go live" left out', async () => {
	const rewards = Array.from({ length: 8 }, () => ({ ...live[0], action: 'reward' }));
	await tryLive('me', m('vsc1S'), lists('ann:5', 'me:2'), [...live, ...rewards]);
	expect(actions()).toEqual(['finalize', ...rewards.map(() => 'reward'), 'transfer']);
});
