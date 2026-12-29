import { describe, expect, it } from 'vitest';
import { Coin } from './sendOptions';
import { payoutFeeLimit, roundUpTwoDigits } from './payoutFeeLimit';

describe('roundUpTwoDigits', () => {
	it('never rounds down', () => {
		expect(roundUpTwoDigits(762)).toBe(770n);
		expect(roundUpTwoDigits(770)).toBe(770n);
		expect(roundUpTwoDigits(7)).toBe(7n);
		expect(roundUpTwoDigits(6.2)).toBe(7n);
		expect(roundUpTwoDigits(654_321_000_000_001)).toBe(660_000_000_000_000n);
		expect(roundUpTwoDigits(0)).toBe(0n);
		expect(roundUpTwoDigits(NaN)).toBe(0n);
	});
});

describe('payoutFeeLimit', () => {
	const btc = (amount: number, fee: number | null, usdPerUnit = 80_000) =>
		payoutFeeLimit({ coin: Coin.btc, amount, fee, usdPerUnit });

	it('a small payout: a dollar, so a fee that only doubled does not send it back', () => {
		// 25,000 sats ($20), 300 sats of fee: 3x is 900, 1% is 250, $1 is 1,250.
		expect(btc(25_000, 300)).toEqual({ units: 1_300, maxFee: '1300' });
	});
	it('a dear fee: three times it', () => {
		expect(btc(1_000_000, 5_000)).toEqual({ units: 15_000, maxFee: '15000' });
	});
	it('a large payout: 1% of it', () => {
		expect(btc(100_000_000, 800)).toEqual({ units: 1_000_000, maxFee: '1000000' });
	});
	it('never above half of the payout', () => {
		expect(btc(2_000, 400)).toEqual({ units: 1_000, maxFee: '1000' });
	});
	it('the fee on screen always passes, even above half', () => {
		expect(btc(2_000, 1_200)).toEqual({ units: 1_500, maxFee: '1500' });
	});
	it('no fee read: half, the ceiling the bridges use themselves', () => {
		expect(btc(100_000, null)).toEqual({ units: 50_000, maxFee: '50000' });
	});
	it('no price: the fee and the share still set it', () => {
		expect(btc(100_000, 300, 0)).toEqual({ units: 1_000, maxFee: '1000' });
	});
	it('nothing to pay out: none', () => {
		expect(btc(0, 300)).toBeNull();
	});

	it('ETH: in wei, a whole number the router reads', () => {
		// 0.02 ETH out, 25,200 gas at 2 gwei, ETH at $1,528: a dollar.
		const l = payoutFeeLimit({
			coin: Coin.eth,
			amount: 2e16,
			fee: 50_400_000_000_000,
			usdPerUnit: 1_528
		})!;
		expect(l).toEqual({ units: 660_000_000_000_000, maxFee: '660000000000000' });
		expect(JSON.stringify({ max_fee: Number(l.maxFee) })).toBe('{"max_fee":660000000000000}');
	});
	it('stays inside an int64, and JSON writes it out in full', () => {
		const l = payoutFeeLimit({ coin: Coin.eth, amount: 1e22, fee: 1e14, usdPerUnit: 1_528 })!;
		expect(l.maxFee).toBe('9000000000000000000');
		expect(JSON.stringify(Number(l.maxFee))).toBe('9000000000000000000');
	});

	it('USDC: shown in USDC, signed in wei at the bridge rate', () => {
		// 0.12 USDC of gas is 80,000 gwei: $1 is 666,666 gwei, rounded down.
		expect(
			payoutFeeLimit({
				coin: Coin.usdc,
				amount: 10_000_000,
				fee: 120_000,
				gasWei: '80000000000000',
				usdPerUnit: 1
			})
		).toEqual({ units: 1_000_000, maxFee: '666666666666666' });
	});
	it('USDC on a bridge that does not say the gas in wei: none', () => {
		const p = { coin: Coin.usdc, amount: 10_000_000, fee: 120_000, usdPerUnit: 1 };
		expect(payoutFeeLimit(p)).toBeNull();
		expect(payoutFeeLimit({ ...p, fee: null, gasWei: '80000000000000' })).toBeNull();
	});
});
