/**
 * A transaction this account did not sign but was credited by must reach the
 * list. The case that found this: a mainnet EVM bridge deposit carrying a swap
 * instruction. The bridge's `map` is signed by the bridge operator's DID and
 * the DEX router credits the user, so `findTransaction(byAccount:)` — the only
 * signer filter mainnet nodes serve — never returns it, and the settled swap
 * was missing from the page. `fetchLedgerTxs` finds it through its ledger entry
 * instead. See lib/ledgerRecords.ts and GetLedgerTxs.gql.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';

vi.mock('$lib/indexer/btcMappingQueries', () => ({
	fetchBtcDepositsByRecipient: async () => []
}));
vi.mock('$lib/indexer/evmMappingQueries', () => ({
	fetchEvmDepositsByRecipient: async () => [],
	recipientForms: (did: string) => [did]
}));

const { fetchLedgerTxs, fetchTxs, ledgerTxsStore, magiTxsStore, clearAllStores } =
	await import('./txStores');

const DID = 'hive:tibfox';
/** The real mainnet map transaction, signed by the bridge operator. */
const MAP_TX = 'bafyreiclckgp4ftn5l2q3e5ektfgcgsebhb5nalh2fbkm3h43bpja6l75e';
const OPERATOR = 'did:pkh:eip155:1:0x44bf852a08011FDC8a9e9e5F11DBF524198dD977';

const mkSignerTx = (id: string, height: number) => ({
	anchr_height: height,
	anchr_ts: '2026-12-09T10:00:00Z',
	first_seen: '2026-12-09T10:00:00Z',
	id,
	ledger: [{ amount: 1, asset: 'hbd', from: DID, memo: '', to: 'hive:b', type: 'transfer' }],
	required_auths: [DID],
	ops: [{ data: {}, index: 0, type: 'transfer' }],
	output: [{ id: `out-${id}`, index: 0 }],
	status: 'CONFIRMED',
	type: 'transfer'
});

/** The hydrated swap: +2.073 HBD to the user, from a tx the operator signed. */
const swapTx = (height = 112370740) => ({
	anchr_height: height,
	anchr_ts: '2026-12-09T10:32:18Z',
	first_seen: '2026-12-09T10:31:46Z',
	id: MAP_TX,
	ledger: [{ amount: 2073, asset: 'hbd', from: '', memo: '', to: DID, type: 'transfer' }],
	required_auths: [OPERATOR],
	ops: [{ data: { action: 'map' }, index: 0, type: 'call_contract' }],
	output: [{ id: `out-${MAP_TX}`, index: 0 }],
	status: 'CONFIRMED',
	type: 'vsc'
});

/** A full LedgerRecord: the query selects every one of these, and Houdini
 *  hands back null for a record it holds only part of the selection for. */
const mkRecord = (id: string, block_height: number, amount = 2073) => ({
	id,
	tx_id: '',
	amount,
	asset: 'hbd',
	block_height,
	from: '',
	owner: DID,
	timestamp: '2026-12-09T10:32:18',
	type: 'transfer'
});

let ledgerRecords: ReturnType<typeof mkRecord>[] = [];
let byIdsResult: ReturnType<typeof swapTx>[] = [];
let signerFeed: ReturnType<typeof mkSignerTx>[] = [];
/** Every request body the code sent, so the test can assert what it asked for. */
let bodies: string[] = [];

beforeEach(() => {
	clearAllStores();
	ledgerRecords = [mkRecord(`${MAP_TX}:1#out`, 112370740)];
	byIdsResult = [swapTx()];
	signerFeed = [mkSignerTx('tx-signed', 112341740)];
	bodies = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (_url: string, init?: { body?: string }) => {
			const body = init?.body ?? '';
			bodies.push(body);
			const data = body.includes('findLedgerTXs')
				? { findLedgerTXs: ledgerRecords }
				: body.includes('GetTransactionsByIds')
					? { findTransaction: byIdsResult }
					: { findTransaction: signerFeed };
			return new Response(JSON.stringify({ data }), { status: 200 });
		})
	);
});

describe('fetchLedgerTxs', () => {
	it('loads a swap the account did not sign', async () => {
		await fetchLedgerTxs(DID, 'set');
		expect(get(ledgerTxsStore).map((tx) => tx.id)).toEqual([MAP_TX]);
		// It asked for exactly the transaction the ledger record named.
		expect(bodies.some((b) => b.includes(MAP_TX))).toBe(true);
	});

	it('keeps the signer page untouched, so "load more" paging stays correct', async () => {
		await fetchTxs(DID, 'set');
		await fetchLedgerTxs(DID, 'set');
		expect(get(magiTxsStore).map((tx) => tx.id)).toEqual(['tx-signed']);
		expect(get(ledgerTxsStore).map((tx) => tx.id)).toEqual([MAP_TX]);
	});

	it('does not re-fetch a transaction the signer page already has', async () => {
		signerFeed = [swapTx()];
		await fetchTxs(DID, 'set');
		bodies = [];
		await fetchLedgerTxs(DID, 'set');
		// The ledger record resolves to a tx already loaded, so no hydrate ran.
		expect(bodies.some((b) => b.includes('GetTransactionsByIds'))).toBe(false);
		expect(get(ledgerTxsStore)).toEqual([]);
	});

	it('makes no hydrate request when the account has no ledger records', async () => {
		ledgerRecords = [];
		await fetchLedgerTxs(DID, 'set');
		expect(bodies.some((b) => b.includes('GetTransactionsByIds'))).toBe(false);
		expect(get(ledgerTxsStore)).toEqual([]);
	});

	it('collapses several legs of one transaction into a single row', async () => {
		ledgerRecords = [
			mkRecord(`${MAP_TX}:1#out`, 112370740),
			mkRecord(`${MAP_TX}:3#out`, 112370740, 18)
		];
		await fetchLedgerTxs(DID, 'set');
		expect(get(ledgerTxsStore).map((tx) => tx.id)).toEqual([MAP_TX]);
	});

	it('an empty result on a later poll does not drop what is loaded', async () => {
		await fetchLedgerTxs(DID, 'set');
		ledgerRecords = [];
		await fetchLedgerTxs(DID, 'update');
		expect(get(ledgerTxsStore).map((tx) => tx.id)).toEqual([MAP_TX]);
	});

	it('extends below the oldest row it holds', async () => {
		await fetchLedgerTxs(DID, 'set');
		bodies = [];
		const older = { ...swapTx(112300000), id: 'older-tx' };
		byIdsResult = [older];
		ledgerRecords = [mkRecord('older-tx:1#out', 112300000)];
		await fetchLedgerTxs(DID, 'extend');
		// toBlock is the oldest loaded height minus one, so the window moves back.
		expect(bodies.some((b) => b.includes('112370739'))).toBe(true);
		expect(
			get(ledgerTxsStore)
				.map((tx) => tx.id)
				.sort()
		).toEqual([MAP_TX, 'older-tx'].sort());
	});

	it('extends nothing when it holds nothing', async () => {
		await fetchLedgerTxs(DID, 'extend');
		expect(bodies).toEqual([]);
	});
});
