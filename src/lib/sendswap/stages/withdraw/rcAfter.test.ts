import { expect, it } from 'vitest';
import { rcAfterWithdrawal } from './rcAfter';

it('counts the RC that leave with the HBD', () => {
	expect(rcAfterWithdrawal(24_000, 11)).toBeUndefined(); // 12,800 are left
	expect(rcAfterWithdrawal(13_000, 11)).toBe(1_800);
	expect(rcAfterWithdrawal(5_000, 11)).toBe(0);
	expect(rcAfterWithdrawal(14_200, 11)).toBeUndefined(); // just 3,000
});
