import { describe, it, expect } from 'vitest';
import { SLIP_FEE_RULE } from './swapCalc';

/**
 * SLIP_FEE_RULE is what every quote uses unless a rule is named. Mainnet passed
 * its PendulumSlipParityHeight (112,096,000) on 2026-11-29 and testnet passed
 * its own (8,582,000) before it, so both networks quote THORChain's rule, the
 * one the chain charges (SWAP-QUOTE-BOTH-RULES-1).
 */
describe('SLIP_FEE_RULE', () => {
	it("is 'on', the rule both networks charge", () => {
		expect(SLIP_FEE_RULE).toBe('on');
	});
});
