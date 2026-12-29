/**
 * The outbound half: a swap or withdrawal that has left Magi and is waiting
 * for the bridge to spend out of its Ethereum vault. The fixtures are the two
 * mainnet payouts `ethPayout.test.ts` is built on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

vi.mock('$app/environment', async (importOriginal) => ({
	...(await importOriginal<typeof import('$app/environment')>()),
	browser: true
}));
vi.mock('$lib/magiTransactions/eth/crosschainDiscovery', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('$lib/magiTransactions/eth/crosschainDiscovery')>();
	return {
		...actual,
		CROSSCHAIN_STATUS_ENABLED: true,
		fetchVaultSpends: vi.fn(async () => [])
	};
});

const discovery = await import('$lib/magiTransactions/eth/crosschainDiscovery');
const { clearEthPayouts, ethPayoutStore, readPayoutCache, refreshEthPayouts } =
	await import('./ethPayoutStore');
const { PAYOUT_SLOW_MINUTES } = await import('$lib/magiTransactions/eth/ethPayout');
type VaultSpend = import('$lib/magiTransactions/eth/ethPayout').VaultSpend;
type OutboundTarget = import('$lib/magiTransactions/eth/ethPayout').OutboundTarget;

const { payoutKey: key } = await import('$lib/magiTransactions/eth/ethPayout');

const AT = Date.parse('2026-12-28T08:45:09Z');

const WITHDRAW: OutboundTarget = {
	txId: 'fcd7f9d54d1b1beb8833aeaadbfed4f8bf599596',
	opIndex: 0,
	to: '0xb05db4650b90afd4dda1611b317df3972a899e5a',
	asset: 'usdc',
	requested: 37226483n,
	kind: 'withdraw',
	timestampMs: AT
};

const SPEND: VaultSpend = {
	blockNumber: 26727730,
	txIndex: 17,
	txHash: '0xeebec3ab04415e7bab86d9cf9c38d6fdf2934c0f2256f0730eb95b644753e426',
	recipient: WITHDRAW.to,
	asset: 'usdc',
	amount: 36836488n,
	confirmedAtMs: Date.parse('2026-12-28T09:20:51Z')
};

/** The bridge's own top-up, in the same window, to another address. */
const OTHER_SPEND: VaultSpend = {
	...SPEND,
	blockNumber: 26727668,
	txIndex: 27,
	txHash: '0x11cb4ddecdfc6cbc6829d98626036da1b58c8190049141c6448d276037619f8e',
	recipient: '0xe1f10f5530ca2f63310dd9fd3e59bcc9925590e7',
	amount: 29601377n,
	confirmedAtMs: Date.parse('2026-12-28T09:08:21Z')
};

beforeEach(() => {
	clearEthPayouts();
	localStorage.clear();
	vi.mocked(discovery.fetchVaultSpends).mockResolvedValue([]);
});

describe('refreshEthPayouts', () => {
	it('says Sending to Ethereum while the vault has not spent', async () => {
		const out = await refreshEthPayouts([WITHDRAW], { now: AT + 60_000, force: true });
		expect(out[key(WITHDRAW)]).toMatchObject({ state: 'queued', slow: false, asset: 'usdc' });
		expect(out[key(WITHDRAW)].ethTxHash).toBeUndefined();
	});

	it('marks it slow once it has waited far longer than the bridge takes', async () => {
		const late = AT + (PAYOUT_SLOW_MINUTES + 5) * 60_000;
		const out = await refreshEthPayouts([WITHDRAW], { now: late, force: true });
		expect(out[key(WITHDRAW)]).toMatchObject({ state: 'queued', slow: true });
	});

	it('finds the payout and reports what actually arrived', async () => {
		vi.mocked(discovery.fetchVaultSpends).mockResolvedValue([OTHER_SPEND, SPEND]);
		const out = await refreshEthPayouts([WITHDRAW], { now: AT + 3_600_000, force: true });
		expect(out[key(WITHDRAW)]).toMatchObject({
			state: 'sent',
			slow: false,
			// The bridge's gas is already off: 37.226483 asked, 36.836488 paid.
			amount: '36836488',
			ethTxHash: SPEND.txHash
		});
	});

	it('never gives one payout to two withdrawals to the same address', async () => {
		const second: OutboundTarget = { ...WITHDRAW, txId: 'second', timestampMs: AT + 1_000 };
		vi.mocked(discovery.fetchVaultSpends).mockResolvedValue([SPEND]);
		const out = await refreshEthPayouts([second, WITHDRAW], { now: AT + 3_600_000, force: true });
		// The older one takes it; the newer one is still waiting.
		expect(out[key(WITHDRAW)].state).toBe('sent');
		expect(out['second:0'].state).toBe('queued');
	});

	it('leaves rows alone that owe nothing on Ethereum', async () => {
		const out = await refreshEthPayouts([], { now: AT, force: true });
		expect(out).toEqual({});
		expect(discovery.fetchVaultSpends).not.toHaveBeenCalled();
	});

	it('does not ask again once every payout has landed', async () => {
		vi.mocked(discovery.fetchVaultSpends).mockResolvedValue([SPEND]);
		await refreshEthPayouts([WITHDRAW], { now: AT + 3_600_000, force: true });
		expect(discovery.fetchVaultSpends).toHaveBeenCalledTimes(1);
		await refreshEthPayouts([WITHDRAW], { now: AT + 7_200_000, force: true });
		expect(discovery.fetchVaultSpends).toHaveBeenCalledTimes(1);
		expect(get(ethPayoutStore)[key(WITHDRAW)].state).toBe('sent');
	});

	it('keeps a landed payout across a reload, and nothing else', async () => {
		vi.mocked(discovery.fetchVaultSpends).mockResolvedValue([SPEND]);
		await refreshEthPayouts([WITHDRAW], { now: AT + 3_600_000, force: true });
		const waiting: OutboundTarget = { ...WITHDRAW, txId: 'waiting' };
		await refreshEthPayouts([waiting], { now: AT + 3_600_001, force: true });
		const cached = readPayoutCache();
		expect(cached[key(WITHDRAW)]?.state).toBe('sent');
		expect(cached['waiting:0']).toBeUndefined();
	});

	it('throttles itself between ticks', async () => {
		await refreshEthPayouts([WITHDRAW], { now: AT + 60_000, force: true });
		expect(discovery.fetchVaultSpends).toHaveBeenCalledTimes(1);
		await refreshEthPayouts([WITHDRAW], { now: AT + 61_000 });
		expect(discovery.fetchVaultSpends).toHaveBeenCalledTimes(1);
		await refreshEthPayouts([WITHDRAW], { now: AT + 200_000 });
		expect(discovery.fetchVaultSpends).toHaveBeenCalledTimes(2);
	});

	it('keeps what it had when the node or the chain does not answer', async () => {
		vi.mocked(discovery.fetchVaultSpends).mockResolvedValue([SPEND]);
		await refreshEthPayouts([WITHDRAW], { now: AT + 3_600_000, force: true });
		vi.mocked(discovery.fetchVaultSpends).mockRejectedValue(new Error('no endpoint answered'));
		const out = await refreshEthPayouts([{ ...WITHDRAW, txId: 'other' }], {
			now: AT + 7_200_000,
			force: true
		});
		expect(out[key(WITHDRAW)].state).toBe('sent');
	});
});

describe('a payout older than the vault is read back', () => {
	const DAY = 24 * 3_600_000;
	const now = AT + 3 * DAY;
	// The real reader stops at `since`.
	const paid = (...spends: VaultSpend[]) =>
		vi
			.mocked(discovery.fetchVaultSpends)
			.mockImplementation(async (since) => spends.filter((s) => s.confirmedAtMs >= since));

	it('is not called waiting: this browser cannot know', async () => {
		paid(SPEND);
		expect(await refreshEthPayouts([WITHDRAW], { now, force: true })).toEqual({});
		expect(discovery.fetchVaultSpends).not.toHaveBeenCalled();
	});

	it('does not take the payout of a newer one to the same address', async () => {
		const newer: OutboundTarget = { ...WITHDRAW, txId: 'newer', timestampMs: now - 3_600_000 };
		paid(SPEND, { ...SPEND, blockNumber: SPEND.blockNumber + 1, confirmedAtMs: now - 1_000 });
		const out = await refreshEthPayouts([newer, WITHDRAW], { now, force: true });
		expect(out[key(WITHDRAW)]).toBeUndefined();
		expect(out['newer:0'].state).toBe('sent');
	});

	it('still shows what was seen to land', async () => {
		paid(SPEND);
		await refreshEthPayouts([WITHDRAW], { now: AT + 3_600_000, force: true });
		ethPayoutStore.set({});
		const out = await refreshEthPayouts([WITHDRAW], { now, force: true });
		expect(out[key(WITHDRAW)].state).toBe('sent');
	});
});

describe('clearEthPayouts', () => {
	it('empties the store when the page moves to another account', async () => {
		await refreshEthPayouts([WITHDRAW], { now: AT + 60_000, force: true });
		expect(Object.keys(get(ethPayoutStore))).toHaveLength(1);
		clearEthPayouts();
		expect(get(ethPayoutStore)).toEqual({});
	});
});

describe('two ops in one transaction', () => {
	it('gives the chip to the op that owes the money, not to its neighbour', async () => {
		// A Hive-funded swap carries the L1 deposit as op 0 and the router call
		// as op 1, and those render as two rows.
		const swapOp: OutboundTarget = { ...WITHDRAW, opIndex: 1, kind: 'swap', requested: 0n };
		const out = await refreshEthPayouts([swapOp], { now: AT + 60_000, force: true });
		expect(out[key(swapOp)]).toBeDefined();
		expect(out[key({ txId: swapOp.txId, opIndex: 0 })]).toBeUndefined();
	});
});
