import { describe, expect, it } from 'vitest';
import { limits } from './contractCalls';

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
