import { describe, expect, it, vi } from 'vitest';

// swap.ts pulls in the price API for the (inactive) OsaSwap fee; the op shape
// under test never calls it.
vi.mock('$lib/sendswap/v4v/api-types/cryptoprices', () => ({ getCryptoPrices: vi.fn() }));
// The account's RC, as the node reports it (fetchAccountRc).
const accountRc = vi.hoisted(() => ({ value: undefined as number | undefined }));
vi.mock('./rcSizing', () => ({ fetchAccountRc: vi.fn(async () => accountRc.value) }));
// The node's dry run (estimateSwapRcUsed). Default: a failed simulation, which
// is what a swap funded from the Hive wallet always gets — its funding op is
// not part of the simulation, so the node answers "insufficient balance".
const sim = vi.hoisted(() => ({
	result: {
		success: false,
		err: 'ledger_error',
		err_msg: 'insufficient balance',
		rc_used: 100
	} as { success: boolean; err?: string | null; err_msg?: string | null; rc_used: number } | null,
	throws: false
}));
vi.mock(import('$houdini'), async (importOriginal) => ({
	...(await importOriginal()),
	SimulateContractCallsStore: class {}
}));
vi.mock('$lib/queryOnce', () => ({
	queryOnce: vi.fn(async () => {
		if (sim.throws) throw new Error('node unreachable');
		return { data: { simulateContractCalls: sim.result ? [sim.result] : [] } };
	})
}));

import { CoinAmount } from '$lib/currency/CoinAmount';
import { Coin } from '$lib/sendswap/utils/sendOptions';
import {
	getHiveSwapOp,
	hivePaidSwapRcNeeded,
	hivePaidSwapRcShortfall,
	hiveSwapRcLimit,
	SWAP_ONE_HOP_RC_LIMIT
} from './swap';

async function rcLimitOf(destinationChain?: string, payoutRcLimit?: number) {
	const swapOp = await getHiveSwapOp(
		'audiohive-me',
		new CoinAmount('25', Coin.hive),
		Coin.hive,
		Coin.btc,
		1454,
		destinationChain,
		destinationChain === 'BTC'
			? 'bc1qk90rvuqpmewgplaxt2x9s46pce6rh0vdjcpw20csf77x99rcqn9qnjdj97'
			: undefined,
		payoutRcLimit
	);
	return JSON.parse(swapOp[1].json).rc_limit;
}

describe('getHiveSwapOp rc_limit', () => {
	it('uses the sized limit for a BTC payout', async () => {
		expect(await rcLimitOf('BTC', 13_000)).toBe(13_000);
	});

	it('keeps 10,000 for a BTC payout nobody sized (old callers)', async () => {
		expect(await rcLimitOf('BTC')).toBe(10_000);
	});

	it('uses the sized limit for an Ethereum payout (destination_chain ETH)', async () => {
		expect(await rcLimitOf('ETH', 21_812)).toBe(21_812);
	});

	it('ignores a payout limit for a HIVE destination, and uses the route limit', async () => {
		// A Hive destination is always one hop (HIVE<->HBD is the only pair that
		// settles there), so it takes the hop limit, not the 10,000 that a
		// BTC/ETH payout falls back to. Measured cost 410 rc_used (12-02).
		// This helper's pair is HIVE->BTC, which is two hops (neither side is
		// HBD), so it takes the two-hop limit. A Hive destination is not always
		// one hop: BTC->HIVE goes BTC->HBD->HIVE.
		expect(await rcLimitOf('HIVE', 50_000)).toBe(3_200);
	});

	// By route since 11-21; 1.5x the most each used in the 12-17 mainnet dry
	// runs: one hop 1,500 (975 at most), two hops 3,200 (2,112 at most). An
	// HBD input is one hop and the node keeps rc_limit/1000 HBD back from it, so
	// 1,500 (below the old 2,000) leaves more of the balance swappable.
	it('gives a two-hop swap that stays on Magi 3,200 (HIVE->BTC goes through HBD)', async () => {
		expect(await rcLimitOf(undefined, 50_000)).toBe(3_200);
	});

	it('gives a one-hop swap that stays on Magi 1,500, so an HBD input keeps less HBD back', async () => {
		const op = await getHiveSwapOp(
			'audiohive-me',
			new CoinAmount('20', Coin.hbd),
			Coin.hbd,
			Coin.btc,
			1454
		);
		expect(JSON.parse(op[1].json).rc_limit).toBe(1_500);
	});
});

// A swap paid from the Hive wallet (its HIVE/HBD deposited in the same
// transaction) names the account on Hive as its return address: a swap that
// fails goes back there, never staying in the Magi balance.
describe('getHiveSwapOp return_address', () => {
	async function payloadOf(assetIn: typeof Coin.hive | typeof Coin.btc, returnToHive?: boolean) {
		const op = await getHiveSwapOp(
			'audiohive-me',
			new CoinAmount('25', assetIn),
			assetIn,
			Coin.usdc,
			3_000_000,
			'ETH',
			'0x00000000000000000000000000000000000000e2',
			21_812,
			returnToHive
		);
		return JSON.parse(JSON.parse(op[1].json).payload);
	}

	it('names the Hive account for a swap paid from the Hive wallet', async () => {
		expect((await payloadOf(Coin.hive, true)).return_address).toEqual({
			chain: 'HIVE',
			address: 'hive:audiohive-me'
		});
	});

	it('names none for a swap paid from the Magi balance', async () => {
		expect((await payloadOf(Coin.hive, false)).return_address).toBeUndefined();
		expect((await payloadOf(Coin.hive)).return_address).toBeUndefined();
	});

	it('names none for an input that is not HIVE or HBD (the router refuses it)', async () => {
		expect((await payloadOf(Coin.btc, true)).return_address).toBeUndefined();
	});
});

describe('getHiveSwapOp rc_limit with return_address on HIVE', () => {
	async function rcOf(destinationChain?: string, payoutRcLimit?: number) {
		const op = await getHiveSwapOp(
			'audiohive-me',
			new CoinAmount('25', Coin.hive),
			Coin.hive,
			Coin.hbd,
			1454,
			destinationChain,
			destinationChain === 'HIVE' ? 'hive:audiohive-me' : undefined,
			payoutRcLimit,
			true
		);
		return JSON.parse(op[1].json).rc_limit;
	}
	it('adds the self-call headroom to a fixed route limit', async () => {
		expect(await rcOf()).toBe(1_500 + 600);
		// Was 10,000 + 600: a Hive payout is no longer a reason for a bigger cap.
		expect(await rcOf('HIVE')).toBe(1_500 + 600);
	});
	it('leaves a payout sized from the account alone', async () => {
		expect(await rcOf('ETH', 21_812)).toBe(21_812);
	});
});

describe('hiveSwapRcLimit with a custom token (12-17 mainnet dry runs)', () => {
	const tok = {
		...Coin.hbd,
		value: '3sp',
		label: '3SP',
		unit: '3SP',
		decimalPlaces: 0
	} as typeof Coin.hbd;
	const tok2 = {
		...Coin.hbd,
		value: 'starpro',
		label: 'STARPRO',
		unit: 'STARPRO'
	} as typeof Coin.hbd;
	it('one hop through a custom pool gets 1,800 (it used up to 1,176, paid out on Hive)', () => {
		expect(hiveSwapRcLimit(tok, Coin.hbd)).toBe(1_800);
		expect(hiveSwapRcLimit(Coin.hbd, tok)).toBe(1_800);
	});
	it('custom to custom, or to any non-HBD asset, is two hops: 3,200 (it used up to 2,112)', () => {
		expect(hiveSwapRcLimit(tok, tok2)).toBe(3_200);
		expect(hiveSwapRcLimit(tok, Coin.eth)).toBe(3_200);
	});
	it('a native one hop keeps 1,500', () => {
		expect(hiveSwapRcLimit(Coin.hive, Coin.hbd)).toBe(1_500);
		expect(hiveSwapRcLimit(Coin.hbd, Coin.usdc)).toBe(1_500);
	});
});

describe('hiveSwapRcLimit for a swap paid from the Hive wallet', () => {
	it('adds the self-call headroom to a HIVE input', () => {
		expect(hiveSwapRcLimit(Coin.hive, Coin.hbd, undefined, undefined, true)).toBe(1_500 + 600);
		expect(hiveSwapRcLimit(Coin.hive, Coin.btc, undefined, undefined, true)).toBe(3_200 + 600);
	});
	it('adds none to an HBD input (the node holds rc_limit back from an HBD draw)', () => {
		expect(hiveSwapRcLimit(Coin.hbd, Coin.hive, undefined, undefined, true)).toBe(1_500);
		// The HBD hold is max(0, rc_limit - free RC)/1000 HBD, so the old 10,000
		// here held ~0.41 HBD against an account with 9,589 free RC and blocked a
		// 0.300 HBD swap outright. At 1,500 the hold is nil.
		expect(hiveSwapRcLimit(Coin.hbd, Coin.hive, 'HIVE', undefined, true)).toBe(1_500);
	});
	it('keeps a sized payout limit', () => {
		expect(hiveSwapRcLimit(Coin.hive, Coin.usdc, 'ETH', 21_812, true)).toBe(21_812);
	});
});

describe('hivePaidSwapRcShortfall', () => {
	/**
	 * The regression. This asserted `needed: 10_000` for an HBD swap paid out on
	 * Hive — the exact case a user hit on 12-02 with 9,589 RC: "it needs 10,000
	 * RC and you have 9,589". 10,000 was the call's rc_limit, a CAP, and the
	 * call uses ~410. The guard existed because that same 10,000 cap held back
	 * ~0.41 HBD from the draw; with the cap at 1,500 (below the free RC) the
	 * hold is nil and there is nothing left to guard against.
	 */
	it('lets an HBD swap paid out on Hive through on the measured cost', async () => {
		accountRc.value = 9_589; // the user's actual RC
		expect(await hivePaidSwapRcShortfall('hive:a', Coin.hbd, Coin.hive, 'HIVE')).toBeNull();
		accountRc.value = 1_499;
		expect(await hivePaidSwapRcShortfall('hive:a', Coin.hbd, Coin.hive, 'HIVE')).toEqual({
			needed: 1_500,
			available: 1_499
		});
	});
	it('lets a HIVE swap paid out on Hive go on the measured cost, not any rc_limit', async () => {
		// 1,500 = the one-hop fallback (worst measured one-hop route x1.5), used
		// when the node cannot simulate — which is always, for a swap funded
		// from the Hive wallet.
		accountRc.value = 1_500;
		expect(await hivePaidSwapRcShortfall('hive:a', Coin.hive, Coin.hbd, 'HIVE')).toBeNull();
		accountRc.value = 1_499;
		expect(await hivePaidSwapRcShortfall('hive:a', Coin.hive, Coin.hbd, 'HIVE')).toEqual({
			needed: 1_500,
			available: 1_499
		});
	});
	it('goes on as before when the node cannot say', async () => {
		accountRc.value = undefined;
		expect(await hivePaidSwapRcShortfall('hive:a', Coin.hbd, Coin.hive)).toBeNull();
	});
	it('leaves payouts on Bitcoin and Ethereum to their own sizing', async () => {
		accountRc.value = 0;
		expect(await hivePaidSwapRcShortfall('hive:a', Coin.hive, Coin.usdc, 'ETH')).toBeNull();
	});
});

describe('getHiveSwapOp payout_gas_limit', () => {
	async function payloadOf(out: typeof Coin.eth | typeof Coin.usdc, limit: number | null) {
		const op = await getHiveSwapOp(
			'audiohive-me',
			new CoinAmount('25', Coin.hive),
			Coin.hive,
			out,
			1,
			'ETH',
			'0x00000000000000000000000000000000000000e2',
			21_812,
			true,
			limit
		);
		return JSON.parse(JSON.parse(op[1].json).payload);
	}
	it('carries the sized limit on an ETH payout', async () => {
		expect((await payloadOf(Coin.eth, 25_200)).payout_gas_limit).toBe(25_200);
	});
	it('leaves it out for a token payout or when there is no estimate', async () => {
		expect((await payloadOf(Coin.usdc, 25_200)).payout_gas_limit).toBeUndefined();
		expect((await payloadOf(Coin.eth, null)).payout_gas_limit).toBeUndefined();
	});
});

/**
 * The point of the change: ask the node what the call costs instead of reading
 * its rc_limit, which is a cap. The cap and the cost were conflated, and the
 * cap for a Hive payout was a flat 10,000 borrowed from a BTC/ETH fallback.
 */
describe('hivePaidSwapRcNeeded: measured, not capped', () => {
	it('uses the dry run when the node can answer, with margin', async () => {
		sim.result = { success: true, rc_used: 410 };
		// 410 is the real cost measured on mainnet for HIVE->HBD settling on Hive.
		expect(await hivePaidSwapRcNeeded('hive:a', Coin.hive, Coin.hbd, 'HIVE')).toBe(615);
	});

	it('rounds the margin up rather than down', async () => {
		sim.result = { success: true, rc_used: 411 };
		expect(await hivePaidSwapRcNeeded('hive:a', Coin.hive, Coin.hbd, 'HIVE')).toBe(617);
	});

	/**
	 * A Hive-paid swap's simulation ALWAYS fails: the HIVE/HBD is deposited in
	 * the same transaction and `simulateContractCalls` covers only the call, so
	 * the node answers `ledger_error / insufficient balance` (or
	 * `ledger_intent_error` with the intent left off). That is an artefact, not
	 * a verdict — it must fall back to the measured cost, never be reported as
	 * "this swap cannot run".
	 */
	it('falls back to the measured cost when the simulation fails', async () => {
		sim.result = {
			success: false,
			err: 'ledger_error',
			err_msg: 'insufficient balance',
			rc_used: 100
		};
		expect(await hivePaidSwapRcNeeded('hive:a', Coin.hive, Coin.hbd, 'HIVE')).toBe(1_500);
		expect(await hivePaidSwapRcNeeded('hive:a', Coin.btc, Coin.eth)).toBe(3_200);
	});

	it('falls back when the node is unreachable or answers nothing', async () => {
		sim.throws = true;
		expect(await hivePaidSwapRcNeeded('hive:a', Coin.hive, Coin.hbd, 'HIVE')).toBe(1_500);
		sim.throws = false;
		sim.result = null;
		expect(await hivePaidSwapRcNeeded('hive:a', Coin.hive, Coin.hbd, 'HIVE')).toBe(1_500);
	});

	it('never returns the old flat 10,000 for a Hive payout', async () => {
		for (const r of [
			{ success: true, rc_used: 410 },
			{ success: false, err: 'ledger_error', err_msg: 'insufficient balance', rc_used: 100 }
		]) {
			sim.result = r;
			expect(await hivePaidSwapRcNeeded('hive:a', Coin.hbd, Coin.hive, 'HIVE')).toBeLessThan(
				10_000
			);
		}
	});
});

describe('hiveSwapRcLimit with a sized HBD limit', () => {
	it('takes the sized limit when it is below the route cap', () => {
		expect(hiveSwapRcLimit(Coin.hbd, Coin.hive, undefined, undefined, false, 950)).toBe(950);
	});

	it('keeps the route cap when the sized limit is above it', () => {
		// Sizing only ever LOWERS a limit: a swap with RC headroom declares
		// exactly what it always did.
		expect(hiveSwapRcLimit(Coin.hbd, Coin.hive, undefined, undefined, false, 99_000)).toBe(
			SWAP_ONE_HOP_RC_LIMIT
		);
	});

	it('is unchanged when no sized limit is passed', () => {
		expect(hiveSwapRcLimit(Coin.hbd, Coin.hive)).toBe(SWAP_ONE_HOP_RC_LIMIT);
	});

	it('leaves a BTC payout to its own sizing', () => {
		// payoutRcLimit wins for BTC/ETH: those were already sized against the
		// pull, by btcPayoutSwapRcLimit.
		expect(hiveSwapRcLimit(Coin.hbd, Coin.btc, 'BTC', 12_000, false, 950)).toBe(12_000);
	});
});
