import { describe, expect, it, vi } from 'vitest';

/** What the node answers. */
let says: Array<{ success: boolean; rc_used: number; err_msg?: string }> | undefined;
vi.mock('$lib/queryOnce', () => ({
	queryOnce: async () => ({
		data: { simulateContractCalls: says, getAccountRC: { amount: 9000 }, localNodeInfo: {} }
	})
}));

import { limits, tryOut } from './contractCalls';

describe('tryOut', () => {
	const calls = ['a', 'b', 'c'].map((action) => ({ contract: 'vsc1', action, payload: '' }));
	const ok = { success: true, rc_used: 100 };
	it('says which call is refused, also when the node stops there', async () => {
		says = [ok, { success: false, rc_used: 5, err_msg: 'no' }];
		const got = await tryOut('hive:me', calls, true);
		expect(got.refused).toEqual(['', 'no', 'not tried']);
		expect(got.need).toEqual([131, 8, 1]);
		says = [ok, ok, ok];
		expect((await tryOut('hive:me', calls, true)).refused).toEqual(['', '', '']);
	});
	it('takes no short answer for a yes', async () => {
		for (says of [undefined, [], [ok], [ok, ok]])
			await expect(tryOut('hive:me', calls, true)).rejects.toThrow('did not answer');
	});
});

describe('limits', () => {
	it('leaves room for what others sign in the same moment, when the account has it', () => {
		expect(limits([179], 9_000)).toEqual([1_679]); // the click that failed on testnet with 259
		expect(limits([200, 300], 10_000)).toEqual([1_700, 1_800]);
	});
	it('never gives more than the account has beside the RC the node keeps back', () => {
		for (const have of [600, 601, 1_000, 2_333, 3_599, 3_600, 50_000]) {
			const may = limits([200, 300], have);
			expect(may[0] + may[1]).toBeLessThanOrEqual(have - 100);
			expect(may[0]).toBeGreaterThanOrEqual(200);
			expect(may[1]).toBeGreaterThanOrEqual(300);
		}
	});
	it('stays within what the node accepts', () => {
		expect(limits([99_500], 300_000)).toEqual([100_000]);
	});
});
