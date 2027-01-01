/**
 * One deposit must make ONE row with ONE key.
 *
 * An indexer deposit row is named by `indexer_tx_hash`, and for the BTC bridge
 * that is the `map` call's own Magi transaction id — the very id the ledger
 * query (`fetchLedgerTxs`) hydrates into a `vsc` item. So the merged list held
 * the same deposit twice under the SAME list key, and Svelte aborted the render
 * with `each_key_duplicate`: mainnet's transactions page came up blank, but only
 * after a navigation that had already filled the stores (osaswap.com,
 * 2027-01-01).
 */
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { get } from 'svelte/store';

vi.mock('$lib/indexer/btcMappingQueries', () => ({ fetchBtcDepositsByRecipient: async () => [] }));
vi.mock('$lib/indexer/evmMappingQueries', () => ({ fetchEvmDepositsByRecipient: async () => [] }));
vi.mock('$lib/indexer/tokenTransferQueries', () => ({ fetchTokenTransfersFor: async () => [] }));

const {
	allTransactionsStore,
	btcDepositStore,
	evmDepositStore,
	ledgerTxsStore,
	magiTxsStore,
	clearAllStores,
	txItemKey
} = await import('./txStores');

const DID = 'hive:tibfox';
/** The real mainnet BTC map this was found on. */
const MAP_TX = 'bafyreihuesdusx6krgbggv4cranmxrbsfyn6tu5tzxmp2x5hx4cu2swuda';

const btcDeposit = (o: Record<string, unknown> = {}) => ({
	indexer_id: 77,
	indexer_ts: '2026-12-31T10:54:36',
	indexer_contract_id: 'vsc1BdrQ6EtbQ64rq2PkPd21x4MaLnVRcJj85d',
	indexer_tx_hash: MAP_TX,
	indexer_block_height: 112_370_740,
	amount: '50000',
	to: DID,
	...o
});

/** The same map call, as the ledger query hydrates it. */
const mapTx = (id: string) => ({
	anchr_height: 112_370_740,
	anchr_ts: '2026-12-31T10:54:36',
	first_seen: '2026-12-31T10:54:36',
	id,
	ledger: [{ amount: 50_000, asset: 'btc', from: '', memo: '', to: DID, type: 'deposit' }],
	ops: [{ data: { action: 'map', contract_id: 'vsc1BdrQ6EtbQ64rq2PkPd21x4MaLnVRcJj85d' }, index: 0, type: 'call' }],
	output: [],
	status: 'CONFIRMED',
	type: 'vsc',
	isPending: false
});

const keys = () => get(allTransactionsStore).map(txItemKey);

beforeEach(() => clearAllStores());

describe('the merged transaction list', () => {
	it('keys are unique when a deposit is in BOTH sources', () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		btcDepositStore.set([btcDeposit()] as any);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		ledgerTxsStore.set([mapTx(MAP_TX)] as any);

		expect(keys()).toEqual([...new Set(keys())]);
	});

	it('shows the deposit row, not the bare map transaction', () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		btcDepositStore.set([btcDeposit()] as any);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		ledgerTxsStore.set([mapTx(MAP_TX)] as any);

		const list = get(allTransactionsStore);
		expect(list.map((i) => i.kind)).toEqual(['btc-deposit']);
	});

	it('leaves every other transaction alone', () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		btcDepositStore.set([btcDeposit()] as any);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		magiTxsStore.set([mapTx('some-other-transaction')] as any);

		expect(get(allTransactionsStore).map((i) => i.kind).sort()).toEqual([
			'btc-deposit',
			'vsc'
		]);
	});

	it('namespaces a deposit key so it can never be a transaction id', () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		evmDepositStore.set([btcDeposit({ indexer_tx_hash: 'abc', l1_block: 26_758_075, l1_tx_index: 149 })] as any);

		expect(keys()).toEqual(['evm-deposit:abc:26758075:149']);
	});
});
