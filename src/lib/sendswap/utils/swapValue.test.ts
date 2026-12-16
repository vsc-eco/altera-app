import { describe, it, expect } from 'vitest';
import {
	valueLossPct,
	valueLossLevel,
	valueLossMessage,
	VALUE_LOSS_WARN_PCT,
	VALUE_LOSS_CONFIRM_PCT
} from './swapValue';

describe('valueLossPct: paid value that does not come back, at market prices', () => {
	it('the 12-16 swap: 6 HBD ($4.94) for about 2.6 USDC arriving is ~47%', () => {
		const pct = valueLossPct(4.94, 2.62)!;
		expect(pct).toBeGreaterThan(46);
		expect(pct).toBeLessThan(48);
	});

	it('a fair swap loses only its fees', () => {
		expect(valueLossPct(100, 99.5)).toBeCloseTo(0.5, 5);
	});

	it('an output worth more than the input is a negative loss', () => {
		expect(valueLossPct(10, 14)).toBeCloseTo(-40, 5);
	});

	it('cannot measure without both prices', () => {
		expect(valueLossPct(null, 3)).toBeNull();
		expect(valueLossPct(3, null)).toBeNull();
		expect(valueLossPct(0, 3)).toBeNull();
		expect(valueLossPct(NaN, 3)).toBeNull();
		expect(valueLossPct(3, Infinity)).toBeNull();
	});
});

describe('valueLossLevel', () => {
	it('nothing under the warning line', () => {
		expect(valueLossLevel(VALUE_LOSS_WARN_PCT - 0.01)).toBe('none');
		expect(valueLossLevel(-40)).toBe('none');
		expect(valueLossLevel(null)).toBe('none');
	});
	it('a warning from 5%', () => {
		expect(valueLossLevel(VALUE_LOSS_WARN_PCT)).toBe('warn');
		expect(valueLossLevel(14.9)).toBe('warn');
	});
	it('a confirmation from 15%', () => {
		expect(valueLossLevel(VALUE_LOSS_CONFIRM_PCT)).toBe('confirm');
		expect(valueLossLevel(47)).toBe('confirm');
	});
});

describe('valueLossMessage', () => {
	it('rounds to a whole percent', () => {
		expect(valueLossMessage(34.4)).toBe('You get about 34% less than you pay, at market prices.');
	});
});
