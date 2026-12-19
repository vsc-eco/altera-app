import { beforeEach, describe, expect, it, vi } from 'vitest';

// A swap paid in Bitcoin is indexed as a deposit to the swap's recipient, but the
// BTC goes to the router: the mapping contract credits itself and the router pulls
// the same amount out of the contract's own balance in the same transaction.
const MAPPING = 'vsc1BdrQ6EtbQ64rq2PkPd21x4MaLnVRcJj85d';
const SELF = `contract:${MAPPING}`;

const rows = vi.fn();
const hasura = vi.fn();
vi.mock('./query', () => ({
	fetchAllEventRows: (...a: unknown[]) => rows(...a),
	hasuraQuery: (...a: unknown[]) => hasura(...a),
	hasuraQueryRaw: vi.fn()
}));
const { markSwapRoutedDeposits, fetchBtcDepositsByRecipient } = await import('./btcMappingQueries');
const { fetchBtcBalanceDeltas } = await import('./btcBalanceHistory');

const dep = (tx: string, amount: string, ts = '2026-11-16T16:24:45') => ({
	indexer_tx_hash: tx,
	indexer_ts: ts,
	amount,
	indexer_contract_id: MAPPING,
	indexer_block_height: 1,
	recipient: 'hive:lordbutterfly',
	sender: 'bc1qsender'
});

beforeEach(() => {
	rows.mockReset();
	hasura.mockReset();
});

describe('markSwapRoutedDeposits', () => {
	it('marks a deposit whose transaction moves the same amount out of the contract', async () => {
		rows.mockResolvedValue([{ indexer_tx_hash: 'tx-swap', amount: 320000 }]);
		const out = await markSwapRoutedDeposits([dep('tx-swap', '320000'), dep('tx-plain', '22000')]);
		expect(out.map((d) => d.swapRouted)).toEqual([true, false]);
		const where = rows.mock.calls[0][2];
		expect(where).toMatchObject({
			indexer_contract_id: { _eq: MAPPING },
			from_addr: { _eq: SELF },
			indexer_tx_hash: { _in: ['tx-swap', 'tx-plain'] }
		});
	});

	it('a plain deposit in the same transaction as someone else’s swap stays a deposit', async () => {
		rows.mockResolvedValue([{ indexer_tx_hash: 'tx-both', amount: '5000' }]);
		const out = await markSwapRoutedDeposits([dep('tx-both', '7000'), dep('tx-both', '5000')]);
		expect(out.map((d) => d.swapRouted)).toEqual([false, true]);
	});

	it('each pull out of the contract marks one deposit, not every deposit of that amount', async () => {
		rows.mockResolvedValue([{ indexer_tx_hash: 'tx', amount: '1000' }]);
		const out = await markSwapRoutedDeposits([dep('tx', '1000'), dep('tx', '1000')]);
		expect(out.filter((d) => d.swapRouted)).toHaveLength(1);
	});

	it('asks in chunks of 50 transactions', async () => {
		rows.mockResolvedValue([]);
		await markSwapRoutedDeposits(Array.from({ length: 120 }, (_, i) => dep(`tx${i}`, '1')));
		expect(rows).toHaveBeenCalledTimes(3);
		expect(rows.mock.calls.map((c) => c[2].indexer_tx_hash._in.length)).toEqual([50, 50, 20]);
	});

	it('no deposits: no query', async () => {
		expect(await markSwapRoutedDeposits([])).toEqual([]);
		expect(rows).not.toHaveBeenCalled();
	});
});

describe('fetchBtcBalanceDeltas', () => {
	it('leaves swap-routed deposits out of the balance (the 16.11 Bitcoin to HIVE swaps)', async () => {
		rows.mockImplementation(async (table: string, _f: string, where: Record<string, unknown>) => {
			if (table === 'btc_mapping_deposit_events')
				return [dep('tx-swap', '320000'), dep('tx-plain', '10000', '2026-11-17T10:00:00')];
			if (
				table === 'btc_mapping_transfer_events' &&
				(where.from_addr as { _eq: string })?._eq === SELF
			)
				return [{ indexer_tx_hash: 'tx-swap', amount: '320000' }];
			if (table === 'btc_mapping_transfer_events' && 'from_addr' in where)
				return [{ indexer_ts: '2026-11-18T10:00:00', amount: '2056' }];
			return [];
		});
		const deltas = await fetchBtcBalanceDeltas('hive:lordbutterfly');
		expect(deltas.map((d) => d.sats)).toEqual([10000, -2056]);
		expect(deltas.reduce((s, d) => s + d.sats, 0)).toBe(7944);
	});

	it('a failed swap lookup fails the replay rather than drawing a wrong balance', async () => {
		rows.mockImplementation(async (table: string, _f: string, where: Record<string, unknown>) => {
			if (table === 'btc_mapping_deposit_events') return [dep('tx-swap', '320000')];
			if ((where.from_addr as { _eq: string })?._eq === SELF) throw new Error('indexer down');
			return [];
		});
		await expect(fetchBtcBalanceDeltas('hive:lordbutterfly')).rejects.toThrow('indexer down');
	});
});

describe('fetchBtcDepositsByRecipient', () => {
	it('labels swap-routed deposits for the Transactions page', async () => {
		hasura.mockResolvedValue({
			btc_mapping_deposit_events: [dep('tx-swap', '320000'), dep('tx-plain', '22000')]
		});
		rows.mockResolvedValue([{ indexer_tx_hash: 'tx-swap', amount: '320000' }]);
		const out = await fetchBtcDepositsByRecipient('hive:lordbutterfly', 20);
		expect(out.map((d) => d.swapRouted)).toEqual([true, false]);
	});

	it('the swap lookup failing still lists the deposits, unlabelled', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		hasura.mockResolvedValue({ btc_mapping_deposit_events: [dep('tx-swap', '320000')] });
		rows.mockRejectedValue(new Error('indexer down'));
		const out = await fetchBtcDepositsByRecipient('hive:lordbutterfly', 20);
		expect(out).toHaveLength(1);
		expect(out[0].swapRouted).toBeUndefined();
		err.mockRestore();
	});
});
