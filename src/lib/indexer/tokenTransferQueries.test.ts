import { beforeEach, describe, expect, it, vi } from 'vitest';

const raw = vi.fn();
vi.mock('./query', () => ({ hasuraQueryRaw: (...a: unknown[]) => raw(...a) }));
const { fetchTokenTransfersFor } = await import('./tokenTransferQueries');

const row = (o: Record<string, unknown> = {}) => ({
	indexer_id: 5546,
	indexer_ts: '2026-12-18T10:04:00',
	indexer_contract_id: 'vsc1BjSHFzi1RuZbPSnvRBQDfkUmzAaLdEzaPr',
	indexer_tx_hash: 'b3f8605bf644e984a4c192df0531ca1b31eac592',
	indexer_block_height: 112868700,
	amount: '5',
	from: '',
	to: 'hive:diyhub',
	...o
});

beforeEach(() => raw.mockReset());

describe('fetchTokenTransfersFor', () => {
	it('asks for the transfers on both sides of the account', async () => {
		raw.mockResolvedValue({ data: { magi_token_transfer_events: [row()] }, errors: null });
		const rows = await fetchTokenTransfersFor('hive:diyhub', 20);
		expect(rows).toHaveLength(1);
		expect(raw.mock.calls[0][1]).toMatchObject({ did: 'hive:diyhub', limit: 20 });
		const query = raw.mock.calls[0][0] as string;
		expect(query).toContain('to: { _eq: $did }');
		expect(query).toContain('from: { _eq: $did }');
	});

	it('pages on the event id, so a batch in one block is not skipped', async () => {
		// Mainnet carries a single transaction with 88 transfer events. A block
		// height cursor would skip the rest of that block or repeat all of it.
		raw.mockResolvedValue({ data: { magi_token_transfer_events: [] }, errors: null });
		await fetchTokenTransfersFor('hive:diyhub', 12, 5500);
		expect(raw.mock.calls[0][1]).toMatchObject({ beforeId: 5500 });
		const query = raw.mock.calls[0][0] as string;
		expect(query).toContain('indexer_id: { _lt: $beforeId }');
		expect(query).toContain('order_by: { indexer_id: desc }');
	});

	it('the first page bounds itself inside int4, which is what Hasura accepts', async () => {
		// `indexer_id` is an int4: Hasura REJECTS Number.MAX_SAFE_INTEGER with
		// "integer overflow" and the first page fails outright. Verified
		// against the live indexer on 2026-12-27.
		raw.mockResolvedValue({ data: { magi_token_transfer_events: [] }, errors: null });
		await fetchTokenTransfersFor('hive:diyhub', 20);
		const { beforeId } = raw.mock.calls[0][1] as { beforeId: number };
		expect(beforeId).toBe(2_147_483_647);
		expect(beforeId).toBeLessThanOrEqual(2 ** 31 - 1);
	});

	it('an indexer without the table: no rows and no error logged', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		raw.mockResolvedValue({
			data: null,
			errors: [{ message: "field 'magi_token_transfer_events' not found in type: 'query_root'" }]
		});
		expect(await fetchTokenTransfersFor('hive:a', 20)).toEqual([]);
		expect(err).not.toHaveBeenCalled();
		err.mockRestore();
	});

	it('any other error IS reported', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		raw.mockResolvedValue({ data: null, errors: [{ message: 'permission denied' }] });
		expect(await fetchTokenTransfersFor('hive:a', 20)).toEqual([]);
		expect(err).toHaveBeenCalled();
		err.mockRestore();
	});

	it('no rows at all reads as an empty history, not a failure', async () => {
		raw.mockResolvedValue({ data: {}, errors: null });
		expect(await fetchTokenTransfersFor('hive:a', 20)).toEqual([]);
	});
});
