import { describe, expect, it, vi } from 'vitest';

/** The contract side ships on testnet first, so the flag is read, not assumed. */
const flags = vi.hoisted(() => ({ active: true }));
vi.mock('$lib/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/constants')>()),
	get EVM_DEPOSIT_PROOF_FEE_ACTIVE() {
		return flags.active;
	}
}));

import {
	depositProofFee,
	depositSplit,
	depositSwapInput,
	paysDepositProofFee
} from './depositProofFee';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

/** Mainnet's values on 2026-12-27: 0.00005 ETH and 0.15 USDC. */
const FEES = { eth: 50_000_000_000_000, usdc: 150_000 };

describe('depositProofFee', () => {
	it('gives the asset its own pf- value', () => {
		expect(depositProofFee(Coin.eth.value, FEES)).toBe(50_000_000_000_000);
		expect(depositProofFee(Coin.usdc.value, FEES)).toBe(150_000);
	});
	it('is nothing for an asset the bridge does not carry', () => {
		expect(depositProofFee(Coin.hbd.value, FEES)).toBe(0);
		expect(depositProofFee(undefined, FEES)).toBe(0);
	});
	it('is nothing while the deployed bridge still credits deposits in full', () => {
		flags.active = false;
		try {
			expect(depositProofFee(Coin.usdc.value, FEES)).toBe(0);
			expect(depositSwapInput(15_000_000, Coin.usdc.value, Network.ethMainnet.value, FEES)).toEqual(
				{ amount: 15_000_000, fee: 0, net: 15_000_000 }
			);
		} finally {
			flags.active = true;
		}
	});
	it('never reports a negative or fractional fee', () => {
		expect(depositProofFee(Coin.usdc.value, { eth: 0, usdc: -5 })).toBe(0);
		expect(depositProofFee(Coin.usdc.value, { eth: 0, usdc: 150_000.7 })).toBe(150_000);
	});
});

describe('paysDepositProofFee', () => {
	it('is true only for an EVM asset coming from Ethereum', () => {
		expect(paysDepositProofFee(Coin.eth.value, Network.ethMainnet.value)).toBe(true);
		expect(paysDepositProofFee(Coin.usdc.value, Network.ethMainnet.value)).toBe(true);
	});
	it('is false for the same coin already on Magi: no deposit happens', () => {
		expect(paysDepositProofFee(Coin.usdc.value, Network.magi.value)).toBe(false);
		expect(paysDepositProofFee(Coin.eth.value, Network.magi.value)).toBe(false);
	});
	it('is false for another chain and for a coin the bridge does not carry', () => {
		expect(paysDepositProofFee(Coin.btc.value, Network.btcMainnet.value)).toBe(false);
		expect(paysDepositProofFee(Coin.hbd.value, Network.ethMainnet.value)).toBe(false);
		expect(paysDepositProofFee(undefined, undefined)).toBe(false);
	});
});

describe('depositSplit', () => {
	it('takes the fee out of the amount', () => {
		expect(depositSplit(15_000_000, 150_000)).toEqual({
			amount: 15_000_000,
			fee: 150_000,
			net: 14_850_000
		});
	});
	it('clamps the fee to the amount, as the contract does', () => {
		expect(depositSplit(100_000, 150_000)).toEqual({ amount: 100_000, fee: 100_000, net: 0 });
	});
	it('treats an empty or broken amount as nothing, never as a negative input', () => {
		expect(depositSplit(0, 150_000)).toEqual({ amount: 0, fee: 0, net: 0 });
		expect(depositSplit(-1, 150_000)).toEqual({ amount: 0, fee: 0, net: 0 });
		expect(depositSplit(Number.NaN, 150_000)).toEqual({ amount: 0, fee: 0, net: 0 });
	});
	it('works in whole smallest units', () => {
		expect(depositSplit(15_000_000.9, 150_000.9)).toEqual({
			amount: 15_000_000,
			fee: 150_000,
			net: 14_850_000
		});
	});
});

describe('depositSwapInput: what the pool is quoted on', () => {
	it('a USDC swap paid from Ethereum swaps the amount less the fee', () => {
		// The 12-26/27 case: 15 USDC in, 14.85 USDC swapped.
		expect(depositSwapInput(15_000_000, Coin.usdc.value, Network.ethMainnet.value, FEES)).toEqual({
			amount: 15_000_000,
			fee: 150_000,
			net: 14_850_000
		});
	});
	it('an ETH swap paid from Ethereum swaps the amount less the fee', () => {
		expect(
			depositSwapInput(1_000_000_000_000_000, Coin.eth.value, Network.ethMainnet.value, FEES)
		).toEqual({ amount: 1_000_000_000_000_000, fee: 50_000_000_000_000, net: 950_000_000_000_000 });
	});
	it('a swap of the same coin held on Magi is quoted on the whole amount', () => {
		expect(depositSwapInput(15_000_000, Coin.usdc.value, Network.magi.value, FEES)).toEqual({
			amount: 15_000_000,
			fee: 0,
			net: 15_000_000
		});
	});
});
