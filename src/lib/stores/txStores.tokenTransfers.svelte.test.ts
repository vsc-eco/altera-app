/**
 * A custom token transfer writes no ledger entry and `findTransaction` matches
 * the SIGNER, so a transfer the account RECEIVED appears in neither of the
 * transactions page's two sources. These pin the third source that fixes that,
 * and the two ways a batch can quietly lose rows on the way in.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';

const at = vi.hoisted(() => ({
	events: [] as Record<string, unknown>[],
	calls: [] as unknown[][]
}));
vi.mock('$lib/indexer/btcMappingQueries', () => ({ fetchBtcDepositsByRecipient: async () => [] }));
vi.mock('$lib/indexer/evmMappingQueries', () => ({ fetchEvmDepositsByRecipient: async () => [] }));
vi.mock('$lib/indexer/tokenTransferQueries', () => ({
	fetchTokenTransfersFor: async (...a: unknown[]) => {
		at.calls.push(a);
		return at.events;
	}
}));

const { fetchTokenTransfers, tokenTransferStore, allTransactionsStore, clearAllStores } =
	await import('./txStores');

const DID = 'hive:diyhub';
const THREE_SP = 'vsc1BjSHFzi1RuZbPSnvRBQDfkUmzAaLdEzaPr';

const event = (o: Record<string, unknown> = {}) => ({
	indexer_id: 5546,
	indexer_ts: '2026-12-18T10:04:00',
	indexer_contract_id: THREE_SP,
	indexer_tx_hash: 'b3f8605b',
	indexer_block_height: 112868700,
	amount: '5',
	from: '',
	to: DID,
	...o
});

/** The synthetic transactions the derived list carries. */
const txs = () =>
	get(allTransactionsStore)
		.filter((i) => i.kind === 'vsc')
		.map((i) => (i as { tx: { id: string; ops?: unknown[] } }).tx);

beforeEach(() => {
	clearAllStores();
	at.events = [];
	at.calls = [];
});

describe('fetchTokenTransfers', () => {
	it('a received transfer becomes a transaction the table can render', async () => {
		at.events = [event()];
		await fetchTokenTransfers(DID, 'set');
		const [tx] = txs();
		expect(tx.id).toBe('b3f8605b');
		expect(tx.ops).toEqual([
			{
				index: 0,
				type: 'call',
				data: {
					contract_id: THREE_SP,
					action: 'transfer',
					payload: JSON.stringify({ to: DID, amount: '5' })
				}
			}
		]);
	});

	it('a batch is ONE transaction with an op per transfer', async () => {
		// Same tx hash, three events. One transaction per event would share an
		// id and `deduplicate` would keep only the first.
		at.events = [
			event({ indexer_id: 3, amount: '1' }),
			event({ indexer_id: 2, amount: '2' }),
			event({ indexer_id: 1, amount: '3' })
		];
		await fetchTokenTransfers(DID, 'set');
		const all = txs();
		expect(all).toHaveLength(1);
		expect(all[0].ops).toHaveLength(3);
	});

	it('merging a later poll keys on the event id, not the transaction', async () => {
		at.events = [event({ indexer_id: 1 })];
		await fetchTokenTransfers(DID, 'set');
		at.events = [event({ indexer_id: 2, amount: '7' }), event({ indexer_id: 1 })];
		await fetchTokenTransfers(DID, 'update');
		expect(
			get(tokenTransferStore)
				.map((e) => e.indexer_id)
				.sort()
		).toEqual([1, 2]);
		expect(txs()[0].ops).toHaveLength(2);
	});

	it('paging asks for the events before the oldest one held', async () => {
		at.events = [event({ indexer_id: 9 }), event({ indexer_id: 4 })];
		await fetchTokenTransfers(DID, 'set');
		at.events = [];
		await fetchTokenTransfers(DID, 'extend', 12);
		expect(at.calls[1]).toEqual([DID, 12, 4]);
	});

	it('nothing held yet: paging does not ask for the newest events again', async () => {
		await fetchTokenTransfers(DID, 'extend', 12);
		expect(at.calls).toHaveLength(0);
	});

	it('an empty account empties the list rather than keeping the last one', async () => {
		at.events = [event()];
		await fetchTokenTransfers(DID, 'set');
		expect(txs()).toHaveLength(1);
		at.events = [];
		await fetchTokenTransfers(DID, 'set');
		expect(txs()).toHaveLength(0);
	});

	it('an identical poll leaves the list alone, a new transfer wakes it', async () => {
		// The table rebuilds its rows from this list. Polled every few seconds,
		// an unconditional write reads as a table reloading on its own with
		// nothing new in it.
		at.events = [event()];
		await fetchTokenTransfers(DID, 'set');
		let wakes = -1; // the subscribe itself delivers once
		const stop = allTransactionsStore.subscribe(() => wakes++);
		await fetchTokenTransfers(DID, 'update');
		await fetchTokenTransfers(DID, 'update');
		expect(wakes).toBe(0);

		at.events = [event({ indexer_id: 9, indexer_tx_hash: 'later' })];
		await fetchTokenTransfers(DID, 'update');
		expect(wakes).toBe(1);
		stop();
	});

	it('no did: no query at all', async () => {
		await fetchTokenTransfers('', 'set');
		expect(at.calls).toHaveLength(0);
	});
});
