/**
 * USDC withdrawal to Ethereum: the figures the withdraw screen and Review show
 * must be what the EVM bridge charges (account-mapping main 7581855).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getBlock = vi.fn();
vi.mock('$lib/auth/reown', () => ({
	initModal: () => {},
	wagmiConfig: {}
}));
vi.mock('@wagmi/core', () => ({ getBlock: (...a: unknown[]) => getBlock(...a) }));

const { usdcWithdrawFee, ethWithdrawFee, describeEvmWithdraw, fetchEthBaseFee, resetBaseFeeCache } =
	await import('./withdrawFee');

/** offgridlife's withdrawal of 12-16 (Magi nonce 3): the header's base fee
 *  behind its 4,974,949,266 wei fee cap (2 x base + 2 gwei). */
const BASE = 1_487_474_633n;

describe('usdcWithdrawFee', () => {
	it('reproduces mainnet 12-16: 3 USDC at 200,000 gas and 1,760, the gas held at the 1.5 cap', () => {
		const f = usdcWithdrawFee(3_000_000, 3_000_000, 150_000, 200_000, 1_760_000_000n, BASE);
		expect(f).toMatchObject({
			held: 1_500_000,
			heldMax: 1_500_000,
			arrives: 1_500_000,
			debit: 3_150_000,
			priced: true
		});
		// Mainnet gave back 1,230,597 (62,248 gas at 2.87 gwei). The estimate
		// prices the burn at 65,000 gas and today's base, so it never promises more.
		expect(f.back).toBeLessThanOrEqual(1_230_597);
		expect(f.back).toBeGreaterThan(1_100_000);
	});

	it('after the two proposals (100,000 gas, 1,350): 0.671619 held, as the bridge test computed', () => {
		const f = usdcWithdrawFee(3_000_000, 3_000_000, 150_000, 100_000, 1_350_000_000n, BASE);
		expect(f.held).toBe(671_619);
		expect(f.arrives).toBe(2_328_381);
		expect(f.debit).toBe(3_150_000);
		// The bridge test's settlement gave back 430,370 at the mainnet receipt.
		expect(f.back).toBeLessThanOrEqual(430_370);
	});

	it("matches the bridge's own test figure: 200,000 gas at 4 gwei and 1,760 = 1.408 USDC", () => {
		// payout_test.go TestPayout_TokenPaysAnERC20TransferAtTheExpectedPrice ("the old charge").
		const f = usdcWithdrawFee(3_094_000, 3_000_000, 0, 200_000, 1_760_000_000n, 1_000_000_000n);
		expect(f.held).toBe(1_408_000);
	});

	it('rounds the gas up, as tokenGasFee does', () => {
		// 65,000 x (2 x 1 wei + 2 gwei) x 1 / 1e18 is a fraction of a unit: 1.
		const f = usdcWithdrawFee(5_000_000, 3_000_000, 0, 0, 1n, 1n);
		expect(f.held).toBe(1);
	});

	it('a registry without a gas limit prices 65,000 units', () => {
		const a = usdcWithdrawFee(5_000_000, 3_000_000, 0, 0, 1_350_000_000n, 1_000_000_000n);
		const b = usdcWithdrawFee(5_000_000, 3_000_000, 0, 65_000, 1_350_000_000n, 1_000_000_000n);
		expect(a.held).toBe(b.held);
		expect(a.held).toBe(351_000); // 65,000 x 4 gwei x 1,350
	});

	it('no rate set: the bridge charges no gas, the reserve pays it', () => {
		const f = usdcWithdrawFee(3_000_000, 3_000_000, 150_000, 100_000, 0n, BASE);
		expect(f).toMatchObject({ held: 0, arrives: 3_000_000, back: 0, priced: true });
	});

	it('without the base fee it shows the worst case and promises nothing back', () => {
		const f = usdcWithdrawFee(3_000_000, 3_000_000, 150_000, 100_000, 1_350_000_000n, null);
		expect(f).toMatchObject({
			held: 1_500_000,
			arrives: 1_500_000,
			back: null,
			debit: 3_150_000,
			priced: false
		});
		const g = usdcWithdrawFee(3_000_000, 3_000_000, 150_000, 100_000, null, BASE);
		expect(g.priced).toBe(false);
	});
});

describe('ethWithdrawFee', () => {
	it("matches the bridge's own test: 60,000 gas at 1 gwei, a plain transfer back", () => {
		// payout_test.go TestPayout_OwnWithdrawalKeepsItsRefund: prepaid
		// safeGasFee(60,000, 1 gwei, x2, 2 gwei) = 0.00024; back = that - 21,000 x 3 gwei.
		const f = ethWithdrawFee(10_000_000_000_000_000, 0, 60_000, 1_000_000_000n, true, true);
		expect(f.held).toBe(240_000_000_000_000);
		expect(f.back).toBe(240_000_000_000_000 - 63_000_000_000_000);
		expect(f.arrives).toBe(10_000_000_000_000_000 - 240_000_000_000_000);
	});

	it('no egl set: the 21,000 default', () => {
		const f = ethWithdrawFee(10_000_000_000_000_000, 0, 0, 1_000_000_000n, true, true);
		expect(f.held).toBe(21_000 * 4_000_000_000);
		expect(f.back).toBe(21_000 * 1_000_000_000);
	});

	it('gas on top: the amount arrives, the exact fee is on top of what leaves Magi', () => {
		const f = ethWithdrawFee(
			20_000_000_000_000_000,
			50_000_000_000_000,
			250_000,
			1_000_000_000n,
			false,
			true
		);
		expect(f).toMatchObject({ arrivesExact: true, arrives: 20_000_000_000_000_000 });
		expect(f.debit).toBe(20_000_000_000_000_000 + 1_000_000_000_000_000 + 50_000_000_000_000);
		// the whole held gas is the user's: back = held - 21,000 x (base + tip)
		expect(f.back).toBe(1_000_000_000_000_000 - 63_000_000_000_000);
	});

	it('unknown recipient: "back" assumes the whole limit burns', () => {
		const f = ethWithdrawFee(20_000_000_000_000_000, 0, 250_000, 1_000_000_000n, true, null);
		expect(f.back).toBe(250_000 * 1_000_000_000);
	});

	it('not priced: no gas figure, nothing promised', () => {
		const f = ethWithdrawFee(20_000_000_000_000_000, 0, 250_000, null, true, true);
		expect(f).toMatchObject({ held: null, arrives: null, back: null, priced: false });
		const d = describeEvmWithdraw(f, (n) => String(n));
		expect(d.gas).toBe('priced when it is sent');
		expect(d.arrives).toBe('the amount less the gas');
	});
});

describe('fetchEthBaseFee', () => {
	beforeEach(() => {
		resetBaseFeeCache();
		getBlock.mockReset();
	});

	it('reads the latest block once and caches it', async () => {
		getBlock.mockResolvedValue({ baseFeePerGas: 123n });
		expect(await fetchEthBaseFee()).toBe(123n);
		expect(await fetchEthBaseFee()).toBe(123n);
		expect(getBlock).toHaveBeenCalledTimes(1);
	});

	it('null when the RPC fails', async () => {
		getBlock.mockRejectedValue(new Error('down'));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await fetchEthBaseFee()).toBeNull();
	});
});
