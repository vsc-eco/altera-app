import { describe, expect, it, vi } from 'vitest';

const queryOnce = vi.fn();
vi.mock('$lib/queryOnce', () => ({ queryOnce: (...a: unknown[]) => queryOnce(...a) }));
let baseFee: bigint | null = 100_000_000n;
vi.mock('./withdrawFee', async (importOriginal) => ({
	...(await importOriginal<typeof import('./withdrawFee')>()),
	fetchEthBaseFee: async () => baseFee
}));

import {
	fetchEvmPayoutGas,
	gasForLimit,
	parsePayoutGas,
	payoutArrival,
	payoutGasLimitFromEstimate
} from './payoutFee';

describe('fetchEvmPayoutGas: a bridge with no fresh Ethereum block', () => {
	const answer = (info: object) =>
		queryOnce.mockResolvedValue({
			data: { simulateContractCalls: [{ success: true, ret: JSON.stringify(info) }] }
		});
	it("ETH: the limit is set by Ethereum's own fee, and no fee is claimed", async () => {
		answer({ payout_gas_fee: '' });
		const g = await fetchEvmPayoutGas('hive:alice', 'eth', 25_200);
		// 25,200 x (2 x 0.1 gwei + 2 gwei)
		expect(g).toEqual({ status: 'unavailable', guess: 55_440_000_000_000 });
		expect(gasForLimit(g)).toEqual({ fee: 55_440_000_000_000 });
		expect(payoutArrival(1e16, 0, g).gas).toBeNull();
	});
	it("ETH with no limit of its own: the bridge's default gas", async () => {
		answer({ payout_gas_fee: '' });
		expect(await fetchEvmPayoutGas('hive:alice', 'eth')).toEqual({
			status: 'unavailable',
			guess: 550_000_000_000_000
		});
	});
	it('Ethereum does not answer either, or USDC: no figure', async () => {
		answer({ payout_gas_fee: '' });
		expect(await fetchEvmPayoutGas('hive:alice', 'usdc')).toEqual({ status: 'unavailable' });
		baseFee = null;
		const g = await fetchEvmPayoutGas('hive:alice', 'eth', 30_000);
		expect(g).toEqual({ status: 'unavailable' });
		expect(gasForLimit(g)).toEqual({ fee: null });
		baseFee = 100_000_000n;
	});
	it("priced: the bridge's own figure, in wei too", async () => {
		answer({ payout_gas_fee: '16795800000000', payout_gas_wei: '16795800000000' });
		const g = await fetchEvmPayoutGas('hive:alice', 'eth', 40_000);
		expect(gasForLimit(g)).toEqual({ fee: 16_795_800_000_000, gasWei: '16795800000000' });
	});
});

describe('parsePayoutGas', () => {
	it('reads the fee a PAYOUT-1 bridge reports', () => {
		expect(
			parsePayoutGas('{"symbol":"usdc","proof_fee":"150000","payout_gas_fee":"400400"}')
		).toEqual({
			status: 'priced',
			fee: 400400
		});
	});
	it('reads the gas in wei and that it is from an older block', () => {
		expect(
			parsePayoutGas(
				'{"payout_gas_fee":"121264","payout_gas_wei":"79330000000000","stale":"1","symbol":"USDC"}'
			)
		).toEqual({ status: 'priced', fee: 121264, wei: '79330000000000', stale: true });
	});
	it('a bridge without the field is the old one (refund later on Magi)', () => {
		expect(parsePayoutGas('{"symbol":"usdc","proof_fee":"150000"}')).toEqual({ status: 'legacy' });
	});
	it('an empty fee: the bridge cannot price a payout now', () => {
		expect(parsePayoutGas('{"payout_gas_fee":""}')).toEqual({ status: 'unavailable' });
	});
	it('no answer or garbage: unknown', () => {
		expect(parsePayoutGas(undefined)).toEqual({ status: 'unknown' });
		expect(parsePayoutGas('not json')).toEqual({ status: 'unknown' });
	});
});

describe('payoutArrival', () => {
	// The 11-21 mainnet swap at the new fee: min out 3.209774 USDC, proof fee
	// 0.15, gas 0.6604 (65,000 gas at 1.5 x 2.52 gwei + 2 gwei, 1,760 USDC/ETH).
	it('takes the proof fee and the gas from the minimum output', () => {
		const r = payoutArrival(3_209_774, 150_000, { status: 'priced', fee: 660_400 });
		expect(r).toEqual({ sent: 3_059_774, gas: 660_400, arrives: 2_399_374, heavy: true });
	});
	it('is not heavy at a tenth or less', () => {
		expect(payoutArrival(100_150_000, 150_000, { status: 'priced', fee: 660_400 }).heavy).toBe(
			false
		);
	});
	it('says nothing about gas it does not know', () => {
		expect(payoutArrival(3_209_774, 150_000, { status: 'legacy' })).toEqual({
			sent: 3_059_774,
			gas: null,
			arrives: null,
			heavy: false
		});
	});
});

describe('payoutGasLimitFromEstimate', () => {
	it('adds 20% to the estimate', () => {
		expect(payoutGasLimitFromEstimate(21_000n)).toBe(25_200);
		expect(payoutGasLimitFromEstimate(207_000n)).toBe(248_400); // a new account after Glamsterdam
	});
	it('is never below a plain transfer nor above the bridge limit', () => {
		expect(payoutGasLimitFromEstimate(1n)).toBe(21_000);
		// Capped at the bridge's payout limit (MaxPayoutGasLimit): above it the
		// bridge refuses the payout and the whole swap fails.
		expect(payoutGasLimitFromEstimate(5_000_000n)).toBe(300_000);
		expect(payoutGasLimitFromEstimate(260_000n)).toBe(300_000);
		expect(payoutGasLimitFromEstimate(250_000n)).toBe(300_000);
		expect(payoutGasLimitFromEstimate(240_000n)).toBe(288_000);
	});
});
