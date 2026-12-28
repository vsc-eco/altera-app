import { beforeEach, describe, expect, it } from 'vitest';
import {
	clearCreditedDeposits,
	clearPendingDeposit,
	creditedByBalance,
	minutesLeft,
	minutesSince,
	pendingEvmDeposits,
	pendingForWallet,
	PENDING_EVM_DEPOSITS_KEY,
	PENDING_GUARD_MS,
	PENDING_TTL_MS,
	prunePending,
	prunePendingDeposits,
	recordPendingDeposit,
	type PendingEvmDeposit
} from './pendingDeposits';
import { get } from 'svelte/store';

const WALLET = '0xd8da6bf26964af9d7eed9e03e53415d37aa96045';
const NOW = 1_800_000_000_000;

function entry(over: Partial<PendingEvmDeposit> = {}): PendingEvmDeposit {
	return {
		wallet: WALLET,
		txHash: '0xabc',
		asset: 'usdc',
		amount: 15_000_000,
		net: 14_850_000,
		sentAt: NOW,
		kind: 'swap',
		...over
	};
}

describe('minutesSince / minutesLeft', () => {
	it('counts up from when it was sent and down to the ~30 minute mark', () => {
		const e = entry();
		expect(minutesSince(e, NOW + 12 * 60_000)).toBe(12);
		expect(minutesLeft(e, NOW + 12 * 60_000)).toBe(18);
	});
	it('never goes negative: an overdue deposit is 0 left, not -5', () => {
		const e = entry();
		expect(minutesLeft(e, NOW + 35 * 60_000)).toBe(0);
		expect(minutesSince(e, NOW - 60_000)).toBe(0);
	});
});

describe('prunePending', () => {
	it('forgets anything past the 2 hour TTL and keeps the rest newest first', () => {
		const old = entry({ txHash: '0xold', sentAt: NOW - PENDING_TTL_MS - 1 });
		const mid = entry({ txHash: '0xmid', sentAt: NOW - 60 * 60_000 });
		const now = entry({ txHash: '0xnow', sentAt: NOW });
		expect(prunePending([old, mid, now], NOW).map((e) => e.txHash)).toEqual(['0xnow', '0xmid']);
	});
	it('drops entries that are not ours (hand-edited or another app)', () => {
		const junk = [{ nope: true }, null, 'x', entry()] as unknown as PendingEvmDeposit[];
		expect(prunePending(junk, NOW)).toHaveLength(1);
	});
});

describe('pendingForWallet', () => {
	it('warns a wallet about its own deposit inside the 45 minute window', () => {
		const e = entry({ sentAt: NOW - 10 * 60_000 });
		expect(pendingForWallet([e], WALLET, NOW)).toHaveLength(1);
		// Spelling does not matter: entries are stored lower-cased.
		expect(pendingForWallet([e], WALLET.toUpperCase(), NOW)).toHaveLength(1);
	});
	it('stops warning once the window has passed, before the entry is forgotten', () => {
		const e = entry({ sentAt: NOW - PENDING_GUARD_MS - 1 });
		expect(pendingForWallet([e], WALLET, NOW)).toHaveLength(0);
		expect(prunePending([e], NOW)).toHaveLength(1);
	});
	it("never warns about another wallet's deposit, or when the wallet is unknown", () => {
		const e = entry();
		expect(pendingForWallet([e], '0x0000000000000000000000000000000000000001', NOW)).toHaveLength(
			0
		);
		expect(pendingForWallet([e], '', NOW)).toHaveLength(0);
		expect(pendingForWallet([e], null, NOW)).toHaveLength(0);
	});
});

describe('creditedByBalance', () => {
	it('a plain deposit has arrived once the balance covers what it owed', () => {
		const e = entry({ kind: 'deposit', balanceAtSend: 1_000_000, net: 14_850_000 });
		expect(creditedByBalance(e, 15_849_999)).toBe(false);
		expect(creditedByBalance(e, 15_850_000)).toBe(true);
	});
	it('a swap is never credited this way: its input asset is never credited', () => {
		const e = entry({ kind: 'swap', balanceAtSend: 1_000_000 });
		expect(creditedByBalance(e, 999_999_999)).toBe(false);
	});
	it('an entry with no balance recorded ages out instead', () => {
		const e = entry({ kind: 'deposit', balanceAtSend: undefined });
		expect(creditedByBalance(e, 999_999_999)).toBe(false);
	});
});

describe('the stored list', () => {
	beforeEach(() => {
		localStorage.clear();
		pendingEvmDeposits.set([]);
	});

	it('remembers a send and writes it through to localStorage', () => {
		recordPendingDeposit(entry());
		expect(get(pendingEvmDeposits)).toHaveLength(1);
		const raw = JSON.parse(localStorage.getItem(PENDING_EVM_DEPOSITS_KEY) ?? '[]');
		expect(raw[0].txHash).toBe('0xabc');
	});

	it('lower-cases the wallet so the guard matches whatever the wallet reported', () => {
		recordPendingDeposit(entry({ wallet: WALLET.toUpperCase() }));
		expect(get(pendingEvmDeposits)[0].wallet).toBe(WALLET);
	});

	it('replaces rather than doubles an entry with the same hash', () => {
		recordPendingDeposit(entry());
		recordPendingDeposit(entry({ amount: 2 }));
		expect(get(pendingEvmDeposits)).toHaveLength(1);
		expect(get(pendingEvmDeposits)[0].amount).toBe(2);
	});

	it('forgets one by hash', () => {
		recordPendingDeposit(entry());
		recordPendingDeposit(entry({ txHash: '0xdef' }));
		clearPendingDeposit('0xabc');
		expect(get(pendingEvmDeposits).map((e) => e.txHash)).toEqual(['0xdef']);
	});

	it('prunes what has aged out', () => {
		pendingEvmDeposits.set([entry({ sentAt: Date.now() - PENDING_TTL_MS - 1 })]);
		prunePendingDeposits();
		expect(get(pendingEvmDeposits)).toHaveLength(0);
	});

	it('clears a credited plain deposit, leaving a swap and another account alone', () => {
		const deposit = entry({
			txHash: '0xdep',
			kind: 'deposit',
			to: 'hive:alice',
			balanceAtSend: 0,
			net: 1_000
		});
		const other = entry({
			txHash: '0xother',
			kind: 'deposit',
			to: 'hive:bob',
			balanceAtSend: 0,
			net: 1_000
		});
		const swap = entry({ txHash: '0xswap', kind: 'swap', to: 'hive:alice' });
		pendingEvmDeposits.set([deposit, other, swap]);
		clearCreditedDeposits('usdc', 'hive:alice', 5_000);
		expect(
			get(pendingEvmDeposits)
				.map((e) => e.txHash)
				.sort()
		).toEqual(['0xother', '0xswap']);
	});

	it('survives junk in storage', () => {
		localStorage.setItem(PENDING_EVM_DEPOSITS_KEY, '{not json');
		recordPendingDeposit(entry());
		expect(get(pendingEvmDeposits)).toHaveLength(1);
	});
});
