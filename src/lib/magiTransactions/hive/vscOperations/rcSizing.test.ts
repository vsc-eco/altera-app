import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// rcSizing imports the houdini store for `estimateCallRc`; the pure helpers
// under test never touch it.
vi.mock('$houdini', () => ({ SimulateContractCallsStore: class {} }));

import {
	BTC_PAYOUT_EVM_INPUT_EXTRA_RC,
	BTC_PAYOUT_SWAP_MIN_RC,
	BTC_PAYOUT_SWAP_MIN_RC_V0_15,
	btcPayoutMinRcForInput,
	btcPayoutShortfallMessage,
	btcPayoutSwapMinRc,
	btcPayoutSwapRcLimit,
	EVM_PAYOUT_SWAP_MIN_RC,
	HIVE_RETURN_PAYOUT_EXTRA_RC,
	interpretSimulation,
	MAX_RC_LIMIT,
	RC_MARGIN,
	rcShortfallMessage,
	sizeRcLimit
} from './rcSizing';

describe('sizeRcLimit', () => {
	it('pads the measured cost by half when the account can afford it', () => {
		// 80,000-sat mainnet unmap measured at 19,153 RC (2026-10-17 dry run).
		expect(sizeRcLimit(19_153, 40_000)).toEqual({ ok: true, rcLimit: 28_730 });
	});

	/**
	 * The padding is deliberately generous: overshooting the cap is free (the
	 * node charges what the call uses), while undershooting it charges the
	 * whole limit AND fails. Pinned so the factor is not trimmed back without
	 * that trade being considered.
	 */
	it('pads by half, the factor the swap path uses', () => {
		expect(RC_MARGIN).toBe(1.5);
		// Read rather than imported: swap.test.ts mocks this module out, and
		// importing swap.ts here drags in the Houdini client. The two paths
		// size the same calls, so they are kept at the same factor.
		const swapSrc = readFileSync(
			resolve(process.cwd(), 'src/lib/magiTransactions/hive/vscOperations/swap.ts'),
			'utf-8'
		);
		expect(swapSrc).toMatch(/export const RC_COST_MARGIN = 1\.5;/);
	});

	it('clamps the padding to the RC the account has', () => {
		// eliel's third try: 20,885 RC available, 19,153 needed. The old fixed
		// 10,000 limit failed it; the padded limit would exceed what he has.
		expect(sizeRcLimit(19_153, 20_885)).toEqual({ ok: true, rcLimit: 20_885 });
	});

	it('reports a shortfall when the measured cost exceeds the RC available', () => {
		expect(sizeRcLimit(19_153, 10_014)).toEqual({
			ok: false,
			reason: 'insufficient-rc',
			needed: 19_153,
			available: 10_014
		});
	});

	it('never exceeds the node maximum, however much RC the account has', () => {
		expect(sizeRcLimit(90_000, 500_000)).toEqual({ ok: true, rcLimit: MAX_RC_LIMIT });
	});

	it('is never below 1 (the node rejects rc_limit 0)', () => {
		expect(sizeRcLimit(0, 10_000)).toEqual({ ok: true, rcLimit: 1 });
	});
});

describe('interpretSimulation', () => {
	it('successful dry run → sized limit', () => {
		expect(interpretSimulation({ success: true, rc_used: 5_624 }, 37_753)).toEqual({
			ok: true,
			rcLimit: 8_436,
			rcUsed: 5_624,
			available: 37_753
		});
	});

	it('gas_limit_hit → not enough RC, exact cost unknown', () => {
		expect(
			interpretSimulation(
				{ success: false, err: 'gas_limit_hit', err_msg: 'cost limit exceeded', rc_used: 10_014 },
				10_014
			)
		).toEqual({ ok: false, reason: 'insufficient-rc', available: 10_014 });
	});

	it('any other failure → the call itself fails; pass the node message through', () => {
		expect(
			interpretSimulation(
				{
					success: false,
					err: 'insufficient_balance',
					err_msg: 'caller balance 0 insufficient for amount+fee 5000',
					rc_used: 555
				},
				10_014
			)
		).toEqual({
			ok: false,
			reason: 'call-fails',
			error: 'caller balance 0 insufficient for amount+fee 5000'
		});
	});
});

describe('rcShortfallMessage', () => {
	it('names the cost, the balance and the HBD to deposit when the cost is known', () => {
		expect(
			rcShortfallMessage(
				{ ok: false, reason: 'insufficient-rc', needed: 19_153, available: 10_014 },
				'withdrawal'
			)
		).toBe(
			'Not enough RC for this withdrawal: it needs 19,153 RC and you have 10,014. ' +
				'Deposit at least 9.14 HBD to Magi to cover it, or try a smaller amount.'
		);
	});

	it('does not invent a cost when the dry run ran out of RC first', () => {
		expect(
			rcShortfallMessage({ ok: false, reason: 'insufficient-rc', available: 10_014 }, 'withdrawal')
		).toBe(
			'Not enough RC for this withdrawal: it needs more than the 10,014 RC you have. ' +
				'Deposit HBD to Magi to raise your RC, or try a smaller amount.'
		);
	});
});

describe('btcPayoutSwapRcLimit', () => {
	it('gives a BTC payout everything the account can spend, not the old fixed 10,000', () => {
		// audiohive-me 2026-11-05: 10,000 free + 3 HBD on Magi; the payout swap
		// measured 12,007 RC on mainnet and failed with rc_limit 10,000.
		expect(btcPayoutSwapRcLimit(13_000, 0)).toEqual({ ok: true, rcLimit: 13_000 });
	});

	it('leaves an HBD input pulled from Magi spendable', () => {
		// The node reserves (rc_limit - free RC) of the HBD before the pull, so a
		// limit of all 30,000 RC would leave 10 of the 20 HBD for a 15 HBD swap.
		expect(btcPayoutSwapRcLimit(30_000, 15_000)).toEqual({ ok: true, rcLimit: 15_000 });
	});

	it('refuses before signing when the account cannot pay a payout', () => {
		// The free 10,000 alone: below the cheapest payout measured on mainnet.
		expect(btcPayoutSwapRcLimit(10_000, 0)).toEqual({
			ok: false,
			reason: 'insufficient-rc',
			needed: BTC_PAYOUT_SWAP_MIN_RC,
			available: 10_000
		});
	});

	it('counts the HBD input against the RC it leaves', () => {
		expect(btcPayoutSwapRcLimit(20_000, 10_000)).toEqual({
			ok: false,
			reason: 'insufficient-rc',
			needed: BTC_PAYOUT_SWAP_MIN_RC,
			available: 10_000
		});
	});

	it('never exceeds the node maximum', () => {
		expect(btcPayoutSwapRcLimit(500_000, 0)).toEqual({ ok: true, rcLimit: MAX_RC_LIMIT });
	});

	it('is above the 10,000 every BTC payout swap failed with', () => {
		expect(BTC_PAYOUT_SWAP_MIN_RC).toBeGreaterThan(10_000);
	});

	it('uses the higher minimum when none is passed', () => {
		// A caller that has not asked the chain must not be let through on the
		// lower minimum: before consensus 0.15 the swap would fail on chain.
		expect(btcPayoutSwapRcLimit(BTC_PAYOUT_SWAP_MIN_RC - 1, 0)).toMatchObject({
			ok: false,
			needed: BTC_PAYOUT_SWAP_MIN_RC
		});
	});

	it('from consensus 0.15 lets the free 10,000 RC pay for a payout', () => {
		// The account the old minimum refused: 10,000 free RC, no HBD on Magi.
		expect(btcPayoutSwapRcLimit(10_000, 0, BTC_PAYOUT_SWAP_MIN_RC_V0_15)).toEqual({
			ok: true,
			rcLimit: 10_000
		});
	});

	it('from consensus 0.15 still refuses below the new minimum, and names it', () => {
		expect(
			btcPayoutSwapRcLimit(BTC_PAYOUT_SWAP_MIN_RC_V0_15 - 1, 0, BTC_PAYOUT_SWAP_MIN_RC_V0_15)
		).toEqual({
			ok: false,
			reason: 'insufficient-rc',
			needed: BTC_PAYOUT_SWAP_MIN_RC_V0_15,
			available: BTC_PAYOUT_SWAP_MIN_RC_V0_15 - 1
		});
	});
});

describe('btcPayoutSwapMinRc', () => {
	it('is the original minimum up to consensus 0.14', () => {
		expect(btcPayoutSwapMinRc({ major: 0, consensus: 12 })).toBe(BTC_PAYOUT_SWAP_MIN_RC);
		expect(btcPayoutSwapMinRc({ major: 0, consensus: 14 })).toBe(BTC_PAYOUT_SWAP_MIN_RC);
	});

	it('is the lower minimum from consensus 0.15', () => {
		expect(btcPayoutSwapMinRc({ major: 0, consensus: 15 })).toBe(BTC_PAYOUT_SWAP_MIN_RC_V0_15);
		expect(btcPayoutSwapMinRc({ major: 0, consensus: 16 })).toBe(BTC_PAYOUT_SWAP_MIN_RC_V0_15);
	});

	it('is the original minimum when the chain could not be asked', () => {
		// Too high a minimum refuses a swap that would have passed; too low a
		// one sends a swap that fails on chain and is charged its whole limit.
		expect(btcPayoutSwapMinRc(undefined)).toBe(BTC_PAYOUT_SWAP_MIN_RC);
	});

	it('fits inside the 10,000 RC every Hive account has for free', () => {
		expect(BTC_PAYOUT_SWAP_MIN_RC_V0_15).toBeLessThan(10_000);
		expect(BTC_PAYOUT_SWAP_MIN_RC_V0_15).toBeGreaterThan(0);
	});

	it('from consensus 0.15 sits above every measured route with room for one more vault input', () => {
		// Mainnet 2026-11-19 repriced at 1 RC a new byte; testnet 2026-11-19 at 0.15 live.
		const mainnet = { hbdToBtc: 4_485, hiveToBtc: 4_806 };
		const testnet = { hbdToBtc: 5_487, hiveToBtcEstimate: 5_487 + 320 };
		const dearest = Math.max(...Object.values(mainnet), ...Object.values(testnet));
		expect(BTC_PAYOUT_SWAP_MIN_RC_V0_15).toBeGreaterThanOrEqual(dearest + 300);
	});

	it('up to consensus 0.14 sits above both mainnet routes with room for one more vault input', () => {
		// The dearest mainnet dry run so far (HIVE -> HBD -> BTC, 2026-11-05).
		expect(BTC_PAYOUT_SWAP_MIN_RC).toBeGreaterThanOrEqual(12_007 + 300);
	});
});

describe('btcPayoutShortfallMessage', () => {
	it('names the cost, the RC and the HBD to deposit', () => {
		expect(
			btcPayoutShortfallMessage({
				ok: false,
				reason: 'insufficient-rc',
				needed: 12_400,
				available: 10_000
			})
		).toBe(
			'Not enough RC to pay out to a Bitcoin address: it needs at least 12,400 RC and you ' +
				'have 10,000. Deposit at least 2.40 HBD to Magi to cover it.'
		);
	});

	it('quotes the minimum the sizing refused at', () => {
		const refused = btcPayoutSwapRcLimit(1_000, 0, BTC_PAYOUT_SWAP_MIN_RC_V0_15);
		if (refused.ok) throw new Error('expected a refusal');
		expect(btcPayoutShortfallMessage(refused)).toContain(
			`at least ${BTC_PAYOUT_SWAP_MIN_RC_V0_15.toLocaleString('en-US')} RC and you have 1,000`
		);
	});
});

describe('btcPayoutMinRcForInput', () => {
	it('adds the bridge pull and the extra hop only for an ETH/USDC input', () => {
		expect(btcPayoutMinRcForInput(6_200, true)).toBe(6_200 + BTC_PAYOUT_EVM_INPUT_EXTRA_RC);
		expect(btcPayoutMinRcForInput(6_200, false)).toBe(6_200);
	});

	it('covers the ETH payout measured at 0.15 with room for one more vault input', () => {
		// testnet 2026-11-19: ETH -> HBD -> BTC 6,544 RC.
		expect(btcPayoutMinRcForInput(BTC_PAYOUT_SWAP_MIN_RC_V0_15, true)).toBeGreaterThanOrEqual(
			6_544 + 300
		);
	});
});

// A payout paid from the Hive wallet needs the router's self-call on top
// (HIVE_RETURN_PAYOUT_EXTRA_RC): an account short of that is refused before
// signing, not left to run out of RC with its deposit on Magi.
describe('Hive-return payout floor', () => {
	const floor = EVM_PAYOUT_SWAP_MIN_RC + HIVE_RETURN_PAYOUT_EXTRA_RC;
	it('refuses an account with only the plain minimum', () => {
		expect(btcPayoutSwapRcLimit(EVM_PAYOUT_SWAP_MIN_RC, 0, floor).ok).toBe(false);
	});
	it('takes an account with the raised minimum', () => {
		expect(btcPayoutSwapRcLimit(floor, 0, floor)).toEqual({ ok: true, rcLimit: floor });
	});
});
