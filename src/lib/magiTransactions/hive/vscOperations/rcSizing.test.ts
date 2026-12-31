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
	sizeRcLimit,
	ADD_LIQUIDITY_MIN_RC,
	ADD_LIQUIDITY_TOKEN_MIN_RC,
	ADD_LIQUIDITY_MAX_RC,
	addLiquidityRcLimit,
	freeRcRemaining,
	hbdPullRcCeiling,
	maxHbdForPoolDeposit,
	poolDepositHbdCapMessage,
	APPROVE_RC_LIMIT,
	SWAP_HBD_MIN_RC,
	SWAP_HBD_CUSTOM_MIN_RC,
	hbdSwapRcLimit,
	maxHbdForSwap,
	swapHbdCapMessage
} from './rcSizing';
import { FREE_RC_ALLOWANCE } from '$lib/calc';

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
		// 100 of them the node takes aside before the call runs.
		expect(sizeRcLimit(19_153, 20_885)).toEqual({ ok: true, rcLimit: 20_785 });
	});

	it('reports a shortfall when the measured cost exceeds the RC available', () => {
		expect(sizeRcLimit(19_153, 10_014)).toEqual({
			ok: false,
			reason: 'insufficient-rc',
			needed: 19_253,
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
				'Deposit or swap at least 9.14 HBD into Magi to cover it, or try a smaller amount.'
		);
	});

	it('does not invent a cost when the dry run ran out of RC first', () => {
		expect(
			rcShortfallMessage({ ok: false, reason: 'insufficient-rc', available: 10_014 }, 'withdrawal')
		).toBe(
			'Not enough RC for this withdrawal: it needs more than the 10,014 RC you have. ' +
				'Deposit or swap into HBD on Magi to raise your RC, or try a smaller amount.'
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

// ───────────────────────────────────────────────────────────────────────────
// Pool deposits: the HBD a deposit pulls and the rc_limit that leaves it
// spendable. Every number below is from mainnet on 2026-12-07 — the account
// is hive:tibfox at 17,931 milli-HBD on the Magi ledger with getAccountRC
// reporting 16,750, i.e. 11,181 of the 10,000 free allowance frozen, so NONE
// of the allowance is left to back an rc_limit.
// ───────────────────────────────────────────────────────────────────────────

const TIBFOX_HBD = 17_931;
const TIBFOX_RC = 16_750;

describe('freeRcRemaining', () => {
	it('is zero once more than the whole allowance is frozen', () => {
		// RC *below* the ledger HBD is the tell: the allowance is overdrawn.
		expect(freeRcRemaining(TIBFOX_RC, TIBFOX_HBD)).toBe(0);
	});

	it('is the whole allowance for an account with nothing frozen', () => {
		expect(freeRcRemaining(50_000 + FREE_RC_ALLOWANCE, 50_000)).toBe(FREE_RC_ALLOWANCE);
	});

	it('is the unfrozen part in between', () => {
		// 4,000 frozen of the 10,000 allowance.
		expect(freeRcRemaining(50_000 + 6_000, 50_000)).toBe(6_000);
	});
});

describe('hbdPullRcCeiling', () => {
	// Confirmed to the unit against mainnet simulateContractCalls: at each
	// rc_limit below, a pull of the stated size succeeded and one milli more
	// failed `ledger_error: insufficient balance`.
	it.each([
		[15_931, 2_000],
		[12_931, 5_000],
		[17_431, 500],
		[17_331, 600]
	])('a %i milli pull may declare at most rc_limit %i', (pull, limit) => {
		expect(hbdPullRcCeiling(TIBFOX_RC, TIBFOX_HBD, pull)).toBe(limit);
	});

	it('adds back the free allowance an account still has', () => {
		// Same balance, but nothing frozen: the allowance backs the limit, so a
		// pull of the WHOLE balance still leaves room for 10,000 of rc_limit.
		const available = TIBFOX_HBD + FREE_RC_ALLOWANCE;
		expect(hbdPullRcCeiling(available, TIBFOX_HBD, TIBFOX_HBD)).toBe(FREE_RC_ALLOWANCE);
	});

	it('discounts the allowance an approve ahead of it spends', () => {
		const available = TIBFOX_HBD + FREE_RC_ALLOWANCE;
		expect(hbdPullRcCeiling(available, TIBFOX_HBD, TIBFOX_HBD, APPROVE_RC_LIMIT)).toBe(
			FREE_RC_ALLOWANCE - APPROVE_RC_LIMIT
		);
	});
});

describe('addLiquidityRcLimit', () => {
	it('refuses the deposit that failed on mainnet instead of sending it', () => {
		// Tx e8f8b33b7ac2d2dd4d09cbf28728027a898c50a6: all 17.931 HBD into the
		// HBD/HIVE pool at the old hardcoded rc_limit 2000. The node reserved
		// the whole 2,000 and the pull was 2,000 short -> "insufficient balance".
		const sizing = addLiquidityRcLimit(TIBFOX_RC, TIBFOX_HBD, TIBFOX_HBD);
		expect(sizing.ok).toBe(false);
		expect(sizing).toMatchObject({ reason: 'insufficient-rc', needed: ADD_LIQUIDITY_MIN_RC });
	});

	it('declares exactly the floor for a deposit sized to the cap', () => {
		const max = maxHbdForPoolDeposit(TIBFOX_RC, TIBFOX_HBD);
		expect(addLiquidityRcLimit(TIBFOX_RC, TIBFOX_HBD, max)).toEqual({
			ok: true,
			rcLimit: ADD_LIQUIDITY_MIN_RC
		});
	});

	it('still declares the old fixed limit whenever the deposit has room', () => {
		// The no-regression guard: a deposit that worked before this sizing
		// existed must send the same rc_limit it always sent.
		expect(addLiquidityRcLimit(TIBFOX_RC, TIBFOX_HBD, 1_000)).toEqual({
			ok: true,
			rcLimit: ADD_LIQUIDITY_MAX_RC
		});
	});

	it('lets an account with its allowance intact deposit every last milli', () => {
		const available = TIBFOX_HBD + FREE_RC_ALLOWANCE;
		expect(addLiquidityRcLimit(available, TIBFOX_HBD, TIBFOX_HBD)).toEqual({
			ok: true,
			rcLimit: ADD_LIQUIDITY_MAX_RC
		});
	});

	it('holds back more for a mapped or custom-token leg', () => {
		// 3SP/HBD measured 958 RC against 334 for HBD/HIVE, so the floor is higher
		// and the cap correspondingly lower.
		const sizing = addLiquidityRcLimit(
			TIBFOX_RC,
			TIBFOX_HBD,
			TIBFOX_HBD - ADD_LIQUIDITY_MIN_RC,
			ADD_LIQUIDITY_TOKEN_MIN_RC,
			APPROVE_RC_LIMIT
		);
		expect(sizing.ok).toBe(false);
	});

	it('refuses when the account cannot pay the floor at all', () => {
		// 100 milli-HBD on the ledger and the allowance spent: nothing fits.
		expect(addLiquidityRcLimit(100, 100, 50)).toMatchObject({
			ok: false,
			reason: 'insufficient-rc'
		});
	});
});

describe('maxHbdForPoolDeposit', () => {
	it('is the balance less the floor when the allowance is spent', () => {
		// Verified on mainnet: a 17,331 pull at rc_limit 600 simulated clean
		// (rc_used 334), and the account holds 17,931.
		expect(maxHbdForPoolDeposit(TIBFOX_RC, TIBFOX_HBD)).toBe(17_331);
	});

	it('holds back the token floor for a mapped leg', () => {
		expect(maxHbdForPoolDeposit(TIBFOX_RC, TIBFOX_HBD, ADD_LIQUIDITY_TOKEN_MIN_RC)).toBe(
			TIBFOX_HBD - ADD_LIQUIDITY_TOKEN_MIN_RC
		);
	});

	it('is the whole balance while the free allowance covers the floor', () => {
		// This is why "deposit everything" normally works and made the failure
		// look like a bug: the same call succeeds with the allowance intact.
		const available = TIBFOX_HBD + FREE_RC_ALLOWANCE;
		expect(maxHbdForPoolDeposit(available, TIBFOX_HBD)).toBe(TIBFOX_HBD);
	});

	it('never goes negative on a dust balance', () => {
		expect(maxHbdForPoolDeposit(5, 5)).toBe(0);
	});

	it('agrees with addLiquidityRcLimit at the cap, for every allowance state', () => {
		// The docstring's "by construction" claim, checked across the regimes:
		// allowance spent, partly spent, and intact.
		for (const frozen of [0, 2_500, 9_999, 10_000, 11_181, 20_000]) {
			for (const minRc of [ADD_LIQUIDITY_MIN_RC, ADD_LIQUIDITY_TOKEN_MIN_RC]) {
				const available = Math.max(0, TIBFOX_HBD + FREE_RC_ALLOWANCE - frozen);
				const max = maxHbdForPoolDeposit(available, TIBFOX_HBD, minRc);
				const sizing = addLiquidityRcLimit(available, TIBFOX_HBD, max, minRc);
				expect(sizing.ok, `frozen=${frozen} minRc=${minRc}`).toBe(true);
				// One milli more than the cap must not fit.
				const over = addLiquidityRcLimit(available, TIBFOX_HBD, max + 1, minRc);
				if (max < TIBFOX_HBD) {
					expect(over.ok, `frozen=${frozen} minRc=${minRc} over`).toBe(false);
				}
			}
		}
	});
});

describe('poolDepositHbdCapMessage', () => {
	it('names the cap and why it is not the whole balance', () => {
		expect(poolDepositHbdCapMessage(17_331, ADD_LIQUIDITY_MIN_RC)).toBe(
			'Not enough HBD left to pay for this deposit: you can add at most 17.331 HBD ' +
				"right now. Magi holds back 0.600 HBD of your balance to pay the deposit's " +
				'RC, because your free RC allowance is currently used up - it frees up again ' +
				'as recent activity ages out, or right away if you deposit more HBD to Magi.'
		);
	});
});

describe('hbdSwapRcLimit', () => {
	/** SWAP_ONE_HOP_RC_LIMIT. Inlined: importing swap.ts here would pull in the
	 *  houdini client. swap.test.ts asserts the real constant. */
	const CAP = 1_500;

	it('declares the route cap when the swap leaves room for it', () => {
		// Half the balance: the reservation has the other half to come out of.
		const sizing = hbdSwapRcLimit(TIBFOX_RC, TIBFOX_HBD, 8_000, CAP);
		expect(sizing).toEqual({ ok: true, rcLimit: CAP });
	});

	it('lowers the limit for a swap near the top of the balance', () => {
		// The bug: a fixed CAP reserved CAP − freeRc of the HBD, so a pull this
		// close to the balance was short and the node said "insufficient
		// balance". tibfox's allowance is fully frozen (RC below the ledger), so
		// 16.900 of 17.931 HBD leaves 1,031 RC — under the cap, over the floor.
		const sizing = hbdSwapRcLimit(TIBFOX_RC, TIBFOX_HBD, 16_900, CAP);
		expect(sizing).toEqual({ ok: true, rcLimit: 1_031 });
		// Exactly what the pull leaves: balance − pulled + free RC.
		expect(sizing.ok && sizing.rcLimit).toBe(hbdPullRcCeiling(TIBFOX_RC, TIBFOX_HBD, 16_900));
	});

	it('refuses a limit under what the swap costs (12-17: HBD->ETH used 952 RC)', () => {
		// 17.000 leaves 931 RC. Declared, the swap runs out and is charged all
		// 931; the 900 floor before let it through.
		expect(hbdSwapRcLimit(TIBFOX_RC, TIBFOX_HBD, 17_000, CAP)).toMatchObject({ ok: false });
	});

	it('refuses the whole balance, because no limit is small enough', () => {
		// Not a regression: with the allowance frozen the reservation comes
		// entirely out of the balance, so swapping the last milli is impossible
		// however the limit is chosen. The Max button caps at maxHbdForSwap for
		// exactly this reason, and the refusal quotes that figure.
		const sizing = hbdSwapRcLimit(TIBFOX_RC, TIBFOX_HBD, TIBFOX_HBD, CAP);
		expect(sizing).toEqual({
			ok: false,
			reason: 'insufficient-rc',
			needed: SWAP_HBD_MIN_RC,
			available: 0
		});
	});

	it('agrees with maxHbdForSwap at the cap, to the milli', () => {
		const max = maxHbdForSwap(TIBFOX_RC, TIBFOX_HBD);
		expect(hbdSwapRcLimit(TIBFOX_RC, TIBFOX_HBD, max, CAP)).toEqual({
			ok: true,
			rcLimit: SWAP_HBD_MIN_RC
		});
		// One milli more than the Max button offers cannot be paid for.
		expect(hbdSwapRcLimit(TIBFOX_RC, TIBFOX_HBD, max + 1, CAP).ok).toBe(false);
	});

	it('refuses below the floor rather than send a call that runs out of gas', () => {
		expect(hbdSwapRcLimit(TIBFOX_RC, TIBFOX_HBD, TIBFOX_HBD - 100, CAP)).toEqual({
			ok: false,
			reason: 'insufficient-rc',
			needed: SWAP_HBD_MIN_RC,
			available: 100 + freeRcRemaining(TIBFOX_RC, TIBFOX_HBD)
		});
	});

	it('never declares more RC than the account has', () => {
		// A funded ledger but RC frozen down to 1,000: the cap is unaffordable.
		const sizing = hbdSwapRcLimit(1_000, TIBFOX_HBD, 1, CAP);
		expect(sizing).toEqual({ ok: true, rcLimit: 1_000 });
	});
});

describe('maxHbdForSwap', () => {
	it('offers the whole balance while the free allowance covers the floor', () => {
		// Fresh account: RC is the balance plus the untouched allowance.
		const available = TIBFOX_HBD + FREE_RC_ALLOWANCE;
		expect(maxHbdForSwap(available, TIBFOX_HBD)).toBe(TIBFOX_HBD);
	});

	it('holds back only the part of the floor the allowance cannot back', () => {
		// Allowance fully frozen (RC === the ledger), so the floor comes out of
		// the balance: 17.931 − 1.000 HBD.
		expect(maxHbdForSwap(TIBFOX_HBD, TIBFOX_HBD)).toBe(TIBFOX_HBD - SWAP_HBD_MIN_RC);
	});

	it('holds back more for HBD into a custom pool, which costs more (12-17: up to 1,090 RC)', () => {
		expect(maxHbdForSwap(TIBFOX_HBD, TIBFOX_HBD, SWAP_HBD_CUSTOM_MIN_RC)).toBe(TIBFOX_HBD - 1_200);
		expect(SWAP_HBD_MIN_RC).toBe(1_000);
	});

	it('is never negative on a balance smaller than the floor', () => {
		expect(maxHbdForSwap(100, 100)).toBe(0);
	});
});

describe('swapHbdCapMessage', () => {
	it('quotes the cap and the held-back amount in HBD, not RC', () => {
		const msg = swapHbdCapMessage(17_031);
		expect(msg).toContain('at most 17.031 HBD');
		expect(msg).toContain('holds back 1.000 HBD');
		expect(msg).not.toContain('RC,  ');
	});
});
