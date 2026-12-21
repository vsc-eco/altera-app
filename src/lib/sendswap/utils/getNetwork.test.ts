/**
 * Tests for getIntermediaryNetwork and settlementLabel.
 *
 * getIntermediaryNetwork is about to become load-bearing: Milo's review on the
 * txState refactor wants `rail` to derive from this function rather than be
 * set explicitly. Locking in current behavior now means we can change how
 * rail is wired without silently changing routing.
 *
 * settlementLabel feeds the user-visible ETA in ReviewSwap.
 */

import { describe, it, expect } from 'vitest';
import {
	getIntermediaryNetwork,
	settlementLabel,
	swapSettlementLabel,
	BTC_DEPOSIT_TIME_SENTENCE
} from './getNetwork';
import { Coin, Network, type CoinOnNetwork } from './sendOptions';

const on = (coin: Coin, network: Network): CoinOnNetwork => ({ coin, network });

// ─── getIntermediaryNetwork ──────────────────────────────────────────────────

describe('getIntermediaryNetwork — routing rules', () => {
	it('magi → magi (internal transfer) routes via magi', () => {
		const result = getIntermediaryNetwork(on(Coin.hive, Network.magi), on(Coin.hive, Network.magi));
		expect(result.value).toBe(Network.magi.value);
	});

	it('magi → hiveMainnet (HIVE withdraw) routes via magi', () => {
		const result = getIntermediaryNetwork(
			on(Coin.hive, Network.magi),
			on(Coin.hive, Network.hiveMainnet)
		);
		expect(result.value).toBe(Network.magi.value);
	});

	it('hiveMainnet → magi (HIVE deposit) routes via magi', () => {
		const result = getIntermediaryNetwork(
			on(Coin.hive, Network.hiveMainnet),
			on(Coin.hive, Network.magi)
		);
		expect(result.value).toBe(Network.magi.value);
	});

	it('magi → btcMainnet (BTC withdraw) routes via magi', () => {
		const result = getIntermediaryNetwork(
			on(Coin.btc, Network.magi),
			on(Coin.btc, Network.btcMainnet)
		);
		expect(result.value).toBe(Network.magi.value);
	});

	it('btcMainnet → magi (BTC mainnet deposit) routes via magi', () => {
		const result = getIntermediaryNetwork(
			on(Coin.btc, Network.btcMainnet),
			on(Coin.btc, Network.magi)
		);
		expect(result.value).toBe(Network.magi.value);
	});

	it('hiveMainnet → hiveMainnet, same coin (a Hive transfer) routes via hiveMainnet', () => {
		// The only pair that bypasses magi.
		const result = getIntermediaryNetwork(
			on(Coin.hbd, Network.hiveMainnet),
			on(Coin.hbd, Network.hiveMainnet)
		);
		expect(result.value).toBe(Network.hiveMainnet.value);
	});

	it('hiveMainnet → hiveMainnet, different coins (a swap) routes via magi', () => {
		// HIVE on Hive to HBD on Hive is a deposit + router swap paid out on Hive.
		// On the hive rail send() signed a Hive transfer of the output coin instead.
		for (const [a, b] of [
			[Coin.hive, Coin.hbd],
			[Coin.hbd, Coin.hive]
		]) {
			const result = getIntermediaryNetwork(on(a, Network.hiveMainnet), on(b, Network.hiveMainnet));
			expect(result.value).toBe(Network.magi.value);
		}
	});

	it('lightning on from → routes via lightning (BTC mainnet deposit via LN)', () => {
		const result = getIntermediaryNetwork(
			on(Coin.btc, Network.lightning),
			on(Coin.hive, Network.magi)
		);
		expect(result.value).toBe(Network.lightning.value);
	});

	it('lightning on to → routes via lightning (Keepsats-style withdraw)', () => {
		const result = getIntermediaryNetwork(
			on(Coin.btc, Network.magi),
			on(Coin.btc, Network.lightning)
		);
		expect(result.value).toBe(Network.lightning.value);
	});

	it('lightning takes precedence over hive-direct routing', () => {
		// Both endpoints touch lightning; should not fall through to hive.
		const result = getIntermediaryNetwork(
			on(Coin.btc, Network.lightning),
			on(Coin.btc, Network.lightning)
		);
		expect(result.value).toBe(Network.lightning.value);
	});

	it('unknown network pair falls back to Network.unknown', () => {
		const bogus: Network = {
			value: 'totally_made_up',
			label: 'Made Up',
			icon: '/x.svg',
			settlementSeconds: 0
		};
		const result = getIntermediaryNetwork(on(Coin.hive, bogus), on(Coin.hive, Network.magi));
		expect(result.value).toBe(Network.unknown.value);
	});

	it('the returned IntermediaryNetwork exposes a feeCalculation function', () => {
		// `IntermediaryNetwork = Network & { feeCalculation: ... }` — required
		// non-null at the type level. Sanity-check the runtime contract.
		const result = getIntermediaryNetwork(on(Coin.hive, Network.magi), on(Coin.hive, Network.magi));
		expect(typeof result.feeCalculation).toBe('function');
	});
});

// ─── settlementLabel ─────────────────────────────────────────────────────────

describe('settlementLabel — user-visible ETA', () => {
	it('empty list returns empty string', () => {
		expect(settlementLabel([])).toBe('');
	});

	it('all-undefined returns empty string', () => {
		expect(settlementLabel([undefined, undefined])).toBe('');
	});

	it('magi alone (0s) is Instant', () => {
		expect(settlementLabel([Network.magi])).toBe('Instant');
	});

	it('hiveMainnet alone (~3s) is Instant', () => {
		expect(settlementLabel([Network.hiveMainnet])).toBe('Instant');
	});

	it('lightning alone (~60s) is "About a minute"', () => {
		expect(settlementLabel([Network.lightning])).toBe('About a minute');
	});

	it('btcMainnet alone (~600s) is "About 10 minutes"', () => {
		expect(settlementLabel([Network.btcMainnet])).toBe('About 10 minutes');
	});

	it('picks the slowest network when several are passed', () => {
		expect(
			settlementLabel([Network.magi, Network.lightning, Network.btcMainnet, Network.hiveMainnet])
		).toBe('About 10 minutes');
	});

	it('skips undefined entries (e.g. unset rail)', () => {
		expect(settlementLabel([Network.lightning, undefined, Network.magi])).toBe('About a minute');
	});
});

describe('FX-11: a swap paid from Bitcoin waits for its deposit (about 6 blocks)', () => {
	it('BTC on Bitcoin -> HIVE on Hive reads about an hour, not 10 minutes', () => {
		expect(
			swapSettlementLabel({
				rail: Network.lightning,
				from: Network.btcMainnet,
				to: Network.hiveMainnet,
				btcInvolved: true
			})
		).toBe('About an hour');
	});
	it('a swap paid from Ethereum waits for its deposit: about 30 minutes, as the deposit page says', () => {
		expect(
			swapSettlementLabel({ rail: Network.magi, from: Network.ethMainnet, to: Network.hiveMainnet })
		).toBe('About 30 minutes');
	});
	it('a BTC payout keeps the slowest-network label', () => {
		expect(
			swapSettlementLabel({ from: Network.magi, to: Network.btcMainnet, btcInvolved: true })
		).toBe(settlementLabel([Network.btcMainnet]));
	});
	it('a swap with no Bitcoin in it is unchanged', () => {
		expect(swapSettlementLabel({ rail: Network.magi, from: Network.magi, to: Network.magi })).toBe(
			settlementLabel([Network.magi])
		);
	});
	it('the deposit sentence names 6 blocks and an hour', () => {
		expect(BTC_DEPOSIT_TIME_SENTENCE).toContain('6 Bitcoin blocks');
		expect(BTC_DEPOSIT_TIME_SENTENCE).toContain('about an hour');
		expect(BTC_DEPOSIT_TIME_SENTENCE).not.toMatch(/1 confirmation|10 minutes/);
	});
});
