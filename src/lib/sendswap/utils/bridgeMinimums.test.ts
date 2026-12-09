import { describe, expect, it } from 'vitest';
import {
	bridgeMinimum,
	belowMinimumMessage,
	isBelowMinimum,
	minimumHint,
	minimumText,
	type EvmMinimums
} from './bridgeMinimums';
import { Coin, Network } from './sendOptions';
import {
	BTC_MIN_DEPOSIT_SATS,
	BTC_MIN_UNMAP_SATS,
	EVM_MIN_ETH_DEPOSIT_WEI,
	EVM_MIN_ETH_WITHDRAWAL_WEI
} from '$lib/constants';

/**
 * The figures as the stores hold them once a node has answered. Each is one
 * DIRECTION's pair, which is what `bridgeMinimum` takes: `$evmMinDeposit` or
 * `$evmMinWithdrawal`, never both.
 */
const liveDeposit: EvmMinimums = { eth: EVM_MIN_ETH_DEPOSIT_WEI, usdc: 1_000_000 };
const liveWithdrawal: EvmMinimums = { eth: EVM_MIN_ETH_WITHDRAWAL_WEI, usdc: 10_000_000 };
/** Before the USDC registry entry has been read. */
const unreadDeposit: EvmMinimums = { eth: EVM_MIN_ETH_DEPOSIT_WEI, usdc: null };

describe('bridgeMinimum: which floor applies to a coin on a network', () => {
	/**
	 * A swap paid with Bitcoin carries a SECOND floor, ten times the bridge's
	 * own: a swap that does not complete is refunded on Bitcoin with the miner
	 * fee taken out of it. The field used to advertise the bridge's figure for
	 * a swap too, so an amount between the two was accepted all the way to the
	 * deposit dialog, which refused it after promising an address.
	 */
	it('raises the Bitcoin deposit floor when the deposit pays for a swap', () => {
		const plain = bridgeMinimum(Coin.btc.value, Network.btcMainnet.value, 'deposit');
		const forSwap = bridgeMinimum(Coin.btc.value, Network.btcMainnet.value, 'deposit', undefined, {
			swap: true
		});
		expect(plain).toEqual({ applies: true, amount: 1000 });
		expect(forSwap).toEqual({ applies: true, amount: 10_000 });
	});

	/** Only the deposit side: a swap's OUTPUT leaving on Bitcoin is an unmap,
	 *  which has no refund to pay for. */
	it('leaves the withdrawal floor alone for a swap', () => {
		const forSwap = bridgeMinimum(Coin.btc.value, Network.btcMainnet.value, 'withdraw', undefined, {
			swap: true
		});
		expect(forSwap).toEqual(bridgeMinimum(Coin.btc.value, Network.btcMainnet.value, 'withdraw'));
	});

	it('ETH on Ethereum: 0.001 to deposit, 0.01 to withdraw — the two differ by 10x', () => {
		expect(bridgeMinimum(Coin.eth.value, Network.ethMainnet.value, 'deposit', liveDeposit)).toEqual({
			applies: true,
			amount: EVM_MIN_ETH_DEPOSIT_WEI
		});
		expect(bridgeMinimum(Coin.eth.value, Network.ethMainnet.value, 'withdraw', liveWithdrawal)).toEqual({
			applies: true,
			amount: EVM_MIN_ETH_WITHDRAWAL_WEI
		});
	});

	it('USDC on Ethereum: the registry figures, deposit a tenth of withdrawal', () => {
		expect(bridgeMinimum(Coin.usdc.value, Network.ethMainnet.value, 'deposit', liveDeposit)).toEqual({
			applies: true,
			amount: 1_000_000
		});
		expect(bridgeMinimum(Coin.usdc.value, Network.ethMainnet.value, 'withdraw', liveWithdrawal)).toEqual({
			applies: true,
			amount: 10_000_000
		});
	});

	/**
	 * The distinction the whole module turns on: a token whose registry entry
	 * has not been read has a floor that APPLIES and is UNKNOWN. Reporting
	 * "no minimum" there would let a dust deposit through to be swallowed by
	 * the vault.
	 */
	it('USDC before the registry is read: applies, amount unknown — not absent', () => {
		const min = bridgeMinimum(Coin.usdc.value, Network.ethMainnet.value, 'deposit', unreadDeposit);
		expect(min).toEqual({ applies: true, amount: null });
		expect(min.applies).toBe(true);
	});

	it('BTC on Bitcoin: 1,000 sats to deposit, 546 to unmap', () => {
		expect(bridgeMinimum(Coin.btc.value, Network.btcMainnet.value, 'deposit', liveDeposit)).toEqual({
			applies: true,
			amount: BTC_MIN_DEPOSIT_SATS
		});
		expect(bridgeMinimum(Coin.btc.value, Network.btcMainnet.value, 'withdraw', liveWithdrawal)).toEqual({
			applies: true,
			amount: BTC_MIN_UNMAP_SATS
		});
	});

	it('ETH figures need no node: the defaults carry the contract constants', () => {
		expect(bridgeMinimum(Coin.eth.value, Network.ethMainnet.value, 'withdraw')).toEqual({
			applies: true,
			amount: EVM_MIN_ETH_WITHDRAWAL_WEI
		});
	});

	it('no floor on Magi or Hive L1, in either direction', () => {
		for (const network of [Network.magi.value, Network.hiveMainnet.value]) {
			for (const coin of [Coin.hive.value, Coin.hbd.value, Coin.btc.value, Coin.eth.value]) {
				for (const d of ['deposit', 'withdraw'] as const) {
					expect(bridgeMinimum(coin, network, d).applies).toBe(false);
				}
			}
		}
	});

	it('a coin that does not cross that bridge has no floor', () => {
		// HIVE is not an asset the Bitcoin or Ethereum bridge carries.
		expect(bridgeMinimum(Coin.hive.value, Network.btcMainnet.value, 'deposit', liveDeposit).applies).toBe(
			false
		);
		expect(bridgeMinimum(Coin.hive.value, Network.ethMainnet.value, 'deposit', liveDeposit).applies).toBe(
			false
		);
	});

	it('an unset coin or network is not an error', () => {
		expect(bridgeMinimum(undefined, Network.ethMainnet.value, 'deposit', liveDeposit).applies).toBe(false);
		expect(bridgeMinimum(Coin.eth.value, undefined, 'deposit', liveDeposit).applies).toBe(false);
	});
});

describe('isBelowMinimum: what must be refused', () => {
	const ethWithdraw = bridgeMinimum(Coin.eth.value, Network.ethMainnet.value, 'withdraw', liveWithdrawal);

	/**
	 * Stepped by a gwei, not a wei, and deliberately: 0.01 ETH is 1e16 wei,
	 * past 2^53, where a double's gap is 2 wei — `1e16 - 1` rounds back to
	 * `1e16` and would make this test pass whatever the comparison did. The app
	 * never sees a wei that fine either: `fromChainUnits` floors ETH to a
	 * multiple of 1e9 to keep every figure exact in a Number.
	 */
	it('under the floor is refused, exactly the floor is allowed', () => {
		const gwei = 1_000_000_000;
		expect(isBelowMinimum(EVM_MIN_ETH_WITHDRAWAL_WEI - gwei, ethWithdraw)).toBe(true);
		expect(isBelowMinimum(EVM_MIN_ETH_WITHDRAWAL_WEI, ethWithdraw)).toBe(false);
		expect(isBelowMinimum(EVM_MIN_ETH_WITHDRAWAL_WEI + gwei, ethWithdraw)).toBe(false);
	});

	it('the amounts a user actually types: 0.009 ETH is refused, 0.01 goes', () => {
		expect(isBelowMinimum(9_000_000_000_000_000, ethWithdraw)).toBe(true);
		expect(isBelowMinimum(10_000_000_000_000_000, ethWithdraw)).toBe(false);
	});

	it('no floor refuses nothing, however small', () => {
		const none = bridgeMinimum(Coin.hive.value, Network.magi.value, 'withdraw', liveWithdrawal);
		expect(isBelowMinimum(1, none)).toBe(false);
	});

	/** Unknown refuses everything: guessing low is the expensive mistake. */
	it('an unknown floor refuses every amount', () => {
		const unknown = bridgeMinimum(Coin.usdc.value, Network.ethMainnet.value, 'deposit', unreadDeposit);
		expect(isBelowMinimum(1, unknown)).toBe(true);
		expect(isBelowMinimum(999_999_999, unknown)).toBe(true);
	});
});

describe('the text a field shows', () => {
	it('names the figure with its unit', () => {
		const min = bridgeMinimum(Coin.eth.value, Network.ethMainnet.value, 'deposit', liveDeposit);
		expect(minimumText(min, Coin.eth)).toBe('0.001 ETH');
		expect(minimumHint(min, Coin.eth)).toBe('Minimum 0.001 ETH');
	});

	it('BTC reads in BTC, not sats', () => {
		const dep = bridgeMinimum(Coin.btc.value, Network.btcMainnet.value, 'deposit', liveDeposit);
		const wit = bridgeMinimum(Coin.btc.value, Network.btcMainnet.value, 'withdraw', liveWithdrawal);
		expect(minimumText(dep, Coin.btc)).toBe('0.00001 BTC');
		// 547, because the contract refuses `amount <= 546`.
		expect(minimumText(wit, Coin.btc)).toBe('0.00000547 BTC');
	});

	it('USDC reads from the registry figure', () => {
		const min = bridgeMinimum(Coin.usdc.value, Network.ethMainnet.value, 'withdraw', liveWithdrawal);
		expect(minimumText(min, Coin.usdc)).toBe('10 USDC');
	});

	it('nothing to show when no floor applies, or none is known yet', () => {
		expect(minimumText(bridgeMinimum(Coin.hive.value, Network.magi.value, 'deposit'), Coin.hive)).toBe(
			null
		);
		expect(
			minimumHint(bridgeMinimum(Coin.usdc.value, Network.ethMainnet.value, 'deposit', unreadDeposit), Coin.usdc)
		).toBe(null);
	});

	/**
	 * The two directions do not fail the same way, and the wording says so: a
	 * deposit under the floor is gone to the vault, a withdrawal is merely
	 * refused.
	 */
	it('the violation message names the consequence, per direction', () => {
		const dep = bridgeMinimum(Coin.eth.value, Network.ethMainnet.value, 'deposit', liveDeposit);
		const wit = bridgeMinimum(Coin.eth.value, Network.ethMainnet.value, 'withdraw', liveWithdrawal);
		expect(belowMinimumMessage(dep, Coin.eth, 'deposit')).toBe(
			'Send at least 0.001 ETH: less is not credited and stays in the bridge vault.'
		);
		expect(belowMinimumMessage(wit, Coin.eth, 'withdraw')).toBe(
			'Withdraw at least 0.01 ETH: the bridge refuses less.'
		);
	});

	it('an unknown floor still explains why nothing can be sent', () => {
		const min = bridgeMinimum(Coin.usdc.value, Network.ethMainnet.value, 'deposit', unreadDeposit);
		expect(belowMinimumMessage(min, Coin.usdc, 'deposit')).toContain('not known yet');
	});

	it('no message where no floor applies', () => {
		const none = bridgeMinimum(Coin.hive.value, Network.magi.value, 'withdraw');
		expect(belowMinimumMessage(none, Coin.hive, 'withdraw')).toBe(null);
	});
});
