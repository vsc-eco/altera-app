/**
 * A Bitcoin wallet login (Reown, did:pkh:bip122) reads the wallet's on-chain
 * balance from mempool.space every poll. A failed read is not a balance of 0:
 * the swap card then said "Not enough BTC for amount + 2000 sats fee" over a
 * wallet that holds coins (seen on the site and the
 * widget, while mempool.space reads were failing). The card treats a balance
 * that is not a number as unknown; the store has to leave it so.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';

vi.mock('$lib/magiTransactions/dhive', () => ({
	DHive: { database: { getAccounts: async () => [] } }
}));

const { accountBalance, startAccountPolling, stopAccountPolling } =
	await import('./currentBalance');

type AuthLike = Parameters<typeof startAccountPolling>[0];
const ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const wallet = {
	status: 'authenticated',
	value: {
		address: ADDRESS,
		did: `did:pkh:bip122:000000000019d6689c085ae165831e93:${ADDRESS}`,
		provider: 'reown',
		logout: async () => {},
		openSettings: () => {}
	}
} as unknown as AuthLike;

/** What mempool.space answers for the address: a status, or a thrown error. */
let mempool: { status: number } | 'throw' = { status: 200 };
const STATS = {
	chain_stats: { funded_txo_sum: 3_970_000, spent_txo_sum: 0 },
	mempool_stats: { spent_txo_sum: 0 }
};

beforeEach(() => {
	vi.useFakeTimers();
	mempool = { status: 200 };
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: unknown) => {
			const url = String(input);
			if (url.includes(`/api/address/${ADDRESS}`)) {
				if (mempool === 'throw') throw new TypeError('Failed to fetch');
				return mempool.status === 200
					? new Response(JSON.stringify(STATS), { status: 200 })
					: new Response('Too Many Requests', { status: mempool.status });
			}
			if (url.includes('/fees/recommended')) {
				return new Response(JSON.stringify({ halfHourFee: 2 }), { status: 200 });
			}
			return new Response(
				JSON.stringify({
					data: {
						getAccountBalance: { hbd: 0, hive: 0 },
						getAccountRC: { amount: 0, block_height: 1 },
						getStateByKeys: {}
					}
				}),
				{ status: 200 }
			);
		})
	);
	accountBalance.update((b) => ({ ...b, connectedBal: undefined }));
});

afterEach(() => {
	stopAccountPolling();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const btc = () =>
	(get(accountBalance).connectedBal as Record<string, number | undefined> | undefined)?.btc;

describe('Bitcoin wallet balance', () => {
	it('reads the on-chain balance', async () => {
		startAccountPolling(wallet);
		await vi.advanceTimersByTimeAsync(50);
		expect(btc()).toBe(3_970_000);
	});

	it.each([
		['an error status', { status: 429 }],
		['a failed request', 'throw']
	] as const)('%s on the first read leaves the balance unknown, not 0', async (_, answer) => {
		mempool = answer;
		startAccountPolling(wallet);
		await vi.advanceTimersByTimeAsync(50);
		expect(btc()).toBeUndefined();
	});

	it('a failed read after a good one keeps the good one', async () => {
		startAccountPolling(wallet);
		await vi.advanceTimersByTimeAsync(50);
		expect(btc()).toBe(3_970_000);
		mempool = { status: 503 };
		await vi.advanceTimersByTimeAsync(5000);
		expect(btc()).toBe(3_970_000);
		mempool = { status: 200 };
		await vi.advanceTimersByTimeAsync(5000);
		expect(btc()).toBe(3_970_000);
	});
});
