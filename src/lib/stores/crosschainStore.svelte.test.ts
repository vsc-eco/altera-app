/**
 * The rows that cover the half-hour an Ethereum-paid deposit is invisible.
 * The fixture is the same mainnet deposit the status module is tested on:
 * 4 USDC → 96.360 HIVE for `hive:hivefourfold`, Ethereum block 26729290.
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
		fetchHeadBlock: vi.fn(async () => 26729690),
		fetchFinalizedBlock: vi.fn(async () => 26729600),
		fetchEthSide: vi.fn(async (txHash: string) => ({
			side: {
				txHash,
				blockNumber: 26729290,
				txIndex: 105,
				status: 'success' as const
			},
			receipt: null
		})),
		fetchBlockTimeMs: vi.fn(async () => Date.parse('2026-12-28T14:02:59Z')),
		scanDepositLogs: vi.fn(async () => []),
		sightingFromLog: vi.fn(() => null),
		completeSighting: vi.fn(async (s: unknown) => s),
		findMapForDeposit: vi.fn(async () => null),
		fetchBridgeLogs: vi.fn(async () => [])
	};
});

const discovery = await import('$lib/magiTransactions/eth/crosschainDiscovery');
const {
	clearCrosschainRows,
	crosschainStore,
	mergeRows,
	refreshCrosschainRows,
	refreshRow,
	rowBelongsTo,
	rowFromPending,
	rowFromSighting,
	rowKey,
	readFinalCache,
	scanForDeposits
} = await import('./crosschainStore');
const { pendingEvmDeposits } = await import('$lib/magiTransactions/eth/pendingDeposits');
const { parseRecipient } = await import('$lib/magiTransactions/eth/crosschainStatus');

const SIGHTING = {
	txHash: '0xe580b0dd5c71c4b939df4fa00485b5e8287bae66e7feaf2d9904716c14d11be2',
	blockNumber: 26729290,
	txIndex: 105,
	logPos: 1,
	sender: '0x65a8c56ecd09b3e6edfce3e15b8f1e23e373f182',
	asset: 'usdc',
	amount: 4000000n,
	instruction: parseRecipient(
		'swap_to=hive:hivefourfold&asset_out=hive&min_amount_out=93928&destination_chain=HIVE'
	),
	timestamp: Date.parse('2026-12-28T14:02:59Z')
};

const MAP = {
	id: 'bafyreidzloiuu5zdjio3guyfhl4aia3xds5nqncxnluv6lvgewa5sng7ou',
	status: 'CONFIRMED',
	anchr_ts: '2026-12-28T14:39:54',
	ops: [
		{
			data: {
				action: 'map',
				payload: JSON.stringify({
					tx_data: { block_height: 26729290, tx_index: 105, log_index: 1 }
				})
			}
		}
	],
	ledger_actions: [
		{
			id: 'x:6',
			status: 'complete',
			type: 'withdraw',
			asset: 'hive',
			amount: 96360,
			to: 'hive:hivefourfold'
		}
	],
	output: [{ id: 'bafyOutput', index: 0 }]
};

beforeEach(() => {
	clearCrosschainRows();
	pendingEvmDeposits.set([]);
	localStorage.clear();
	vi.mocked(discovery.findMapForDeposit).mockResolvedValue(null);
	vi.mocked(discovery.fetchBridgeLogs).mockResolvedValue([]);
	vi.mocked(discovery.fetchBlockTimeMs).mockResolvedValue(Date.parse('2026-12-28T14:02:59Z'));
	vi.mocked(discovery.scanDepositLogs).mockResolvedValue([]);
	vi.mocked(discovery.sightingFromLog).mockReturnValue(null);
});

describe('rows and keys', () => {
	it('keys a deposit by where it sits on Ethereum, not by its hash', () => {
		// Two different deposits can share a transaction; one transaction can be
		// re-broadcast. Block, index and log position are the identity.
		expect(rowKey(SIGHTING)).toBe('26729290:105:1');
		expect(rowKey({ txHash: '0xAbC' })).toBe('local:0xabc');
	});

	it('turns what this browser sent into a row at once', () => {
		const row = rowFromPending({
			wallet: '0x65a8',
			txHash: '0xe580',
			asset: 'usdc',
			amount: 4000000,
			net: 3990000,
			sentAt: 1_700_000,
			kind: 'swap',
			to: 'hive:hivefourfold'
		});
		// The NET is what the bridge works with: the proving fee is already off.
		expect(row.amount).toBe(3990000n);
		expect(row.state).toBe('sent');
		expect(row.kind).toBe('swap');
	});

	it('reads the instruction into the row', () => {
		const row = rowFromSighting(SIGHTING);
		expect(row).toMatchObject({
			receiver: 'hive:hivefourfold',
			kind: 'swap',
			assetOut: 'hive',
			minOut: 93928n,
			destChain: 'HIVE',
			asset: 'usdc'
		});
	});
});

describe('mergeRows', () => {
	it('drops the local ghost once the deposit is on chain', () => {
		const local = rowFromPending({
			wallet: '0x65a8',
			txHash: SIGHTING.txHash,
			asset: 'usdc',
			amount: 4000000,
			net: 4000000,
			sentAt: 1,
			kind: 'swap'
		});
		const onChain = rowFromSighting(SIGHTING);
		const merged = mergeRows([local], [onChain]);
		expect(merged).toHaveLength(1);
		expect(merged[0].blockNumber).toBe(26729290);
	});

	it('keeps a local row that has no chain row yet, newest first', () => {
		const a = rowFromPending({
			wallet: '0x1',
			txHash: '0xa',
			asset: 'eth',
			amount: 1,
			net: 1,
			sentAt: 10,
			kind: 'deposit'
		});
		const b = rowFromPending({
			wallet: '0x1',
			txHash: '0xb',
			asset: 'eth',
			amount: 1,
			net: 1,
			sentAt: 20,
			kind: 'deposit'
		});
		expect(mergeRows([a], [b]).map((r) => r.txHash)).toEqual(['0xb', '0xa']);
	});

	it('never drags a finished row back to Processing', async () => {
		// The Ethereum log scan rebuilds a row from the Ethereum side alone,
		// where everything looks like "Processing on Magi". It ran over the top
		// of settled rows every five minutes (seen live, 2026-12-28): the swap
		// showed "Processing" beside the 96.360 HIVE it had already paid out.
		const settled = {
			...rowFromSighting(SIGHTING),
			state: 'finished' as const,
			mapTxId: MAP.id,
			payout: MAP.ledger_actions[0]
		};
		const fromScan = rowFromSighting(SIGHTING);
		const merged = mergeRows([settled], [fromScan]);
		expect(merged[0].state).toBe('finished');
		expect(merged[0].mapTxId).toBe(MAP.id);
		expect(merged[0].payout).toMatchObject({ amount: 96360 });
	});

	it('lets an exit overtake the happy path', () => {
		const processing = rowFromSighting(SIGHTING);
		const refunding = { ...processing, state: 'refunding' as const, reason: 'slippage' };
		expect(mergeRows([refunding], [processing])[0].state).toBe('refunding');
		expect(mergeRows([processing], [refunding])[0].reason).toBe('slippage');
	});

	it('merges what two sources know about one deposit', () => {
		const partial = { ...rowFromSighting(SIGHTING), receiver: '' };
		const full = rowFromSighting(SIGHTING);
		expect(mergeRows([partial], [full])[0].receiver).toBe('hive:hivefourfold');
	});
});

describe('rowBelongsTo', () => {
	const row = rowFromSighting(SIGHTING);
	it('matches the receiving account or the sending wallet', () => {
		expect(rowBelongsTo(row, 'hive:hivefourfold', null)).toBe(true);
		// Checksum casing must not split it (the EIP-55 trap).
		expect(rowBelongsTo(row, 'hive:nobody', '0x65A8C56ECD09B3E6EDFCE3E15B8F1E23E373F182')).toBe(
			true
		);
		expect(rowBelongsTo(row, 'hive:nobody', '0xdead')).toBe(false);
		expect(rowBelongsTo(row, '', '')).toBe(false);
	});
});

describe('refreshRow', () => {
	it('walks a deposit to Finished and keeps the payout', async () => {
		vi.mocked(discovery.findMapForDeposit).mockResolvedValue(MAP);
		const row = rowFromSighting(SIGHTING);
		const out = await refreshRow(row, { finalizedBlock: 26729600, now: Date.now() });
		expect(out.state).toBe('finished');
		expect(out.mapTxId).toBe(MAP.id);
		expect(out.payout).toMatchObject({ amount: 96360, to: 'hive:hivefourfold' });
	});

	it('says Waiting for Ethereum finality before the block is final', async () => {
		const out = await refreshRow(rowFromSighting(SIGHTING), {
			finalizedBlock: 26729000,
			now: Date.now()
		});
		expect(out.state).toBe('awaiting-finality');
		// Nothing was asked of the node: the map cannot exist yet.
		expect(discovery.findMapForDeposit).toHaveBeenCalled();
	});

	it('says Processing on Magi once it is final and no map is there', async () => {
		const out = await refreshRow(rowFromSighting(SIGHTING), {
			finalizedBlock: 26729600,
			now: Date.now()
		});
		expect(out.state).toBe('processing');
	});

	it('refuses to re-fetch the same row twice inside the refresh window', async () => {
		const row = rowFromSighting(SIGHTING);
		const now = Date.now();
		await refreshRow(row, { finalizedBlock: 26729600, now });
		const calls = vi.mocked(discovery.findMapForDeposit).mock.calls.length;
		const again = await refreshRow(row, { finalizedBlock: 26729600, now: now + 1000 });
		expect(vi.mocked(discovery.findMapForDeposit).mock.calls.length).toBe(calls);
		expect(again).toBe(row);
	});

	it('reads a refund out of the bridge logs', async () => {
		vi.mocked(discovery.findMapForDeposit).mockResolvedValue(MAP);
		vi.mocked(discovery.fetchBridgeLogs).mockResolvedValue([
			'swapfail|t=hive:x|r=reverted: slippage tolerance exceeded',
			'maprefund|bn=26729290|ti=105|r=instr'
		]);
		const out = await refreshRow(
			{ ...rowFromSighting(SIGHTING), key: 'refund-test' },
			{ finalizedBlock: 26729600, now: Date.now() }
		);
		expect(out.state).toBe('refunding');
		expect(out.reason).toContain('slippage');
	});
});

describe('when a row is dated', () => {
	const LOG = {
		address: '0x1fe57160edd735ac8c8255db70ebf6af3a5b88af',
		blockNumber: '0x197db4a',
		transactionIndex: '0x69',
		transactionHash: SIGHTING.txHash,
		topics: [
			'0xef519b7eb82aaf6ac376a6df2d793843ebfd593de5f1a0601d3cc6ab49ebb395',
			'0x00000000000000000000000065a8c56ecd09b3e6edfce3e15b8f1e23e373f182',
			'0x000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
		],
		data: ''
	};

	beforeEach(() => {
		vi.mocked(discovery.sightingFromLog).mockReturnValue({
			...SIGHTING,
			timestamp: undefined
		} as ReturnType<typeof discovery.sightingFromLog>);
		vi.mocked(discovery.scanDepositLogs).mockResolvedValue([
			LOG as Awaited<ReturnType<typeof discovery.scanDepositLogs>>[number]
		]);
	});

	it('dates a scanned deposit by its Ethereum block, not by the scan', async () => {
		const now = Date.parse('2026-12-28T19:00:00Z');
		const rows = await scanForDeposits('hive:hivefourfold', null, { force: true, now });
		expect(rows).toHaveLength(1);
		expect(rows[0].timestampMs).toBe(Date.parse('2026-12-28T14:02:59Z'));
		expect(rows[0].timestampMs).toBeLessThan(now);
	});

	it('estimates from the head when no endpoint gives the block time', async () => {
		vi.mocked(discovery.fetchBlockTimeMs).mockResolvedValue(null);
		const now = Date.parse('2026-12-28T19:00:00Z');
		const rows = await scanForDeposits('hive:hivefourfold', null, { force: true, now });
		// 400 blocks behind the head at 12 s: 80 minutes ago, not "now".
		expect(rows[0].timestampMs).toBe(now - 400 * 12_000);
	});

	it('re-dates a locally sent deposit once Ethereum has mined it', async () => {
		vi.mocked(discovery.fetchBlockTimeMs).mockResolvedValue(Date.parse('2026-12-28T14:02:59Z'));
		const sentAt = Date.parse('2026-12-28T14:02:00Z');
		const local = rowFromPending({
			txHash: SIGHTING.txHash,
			wallet: SIGHTING.sender,
			asset: 'usdc',
			amount: 4000000,
			net: 4000000,
			to: 'hive:hivefourfold',
			kind: 'swap',
			sentAt
		} as Parameters<typeof rowFromPending>[0]);
		expect(local.timestampMs).toBe(sentAt);
		const out = await refreshRow(local, { finalizedBlock: 26729600, now: Date.now() });
		expect(out.timestampMs).toBe(Date.parse('2026-12-28T14:02:59Z'));
	});
});

describe('refreshCrosschainRows', () => {
	it('shows what this browser sent, right away, and keeps it for the account', async () => {
		pendingEvmDeposits.set([
			{
				wallet: '0x65a8c56ecd09b3e6edfce3e15b8f1e23e373f182',
				txHash: '0xe580b0dd5c71c4b939df4fa00485b5e8287bae66e7feaf2d9904716c14d11be2',
				asset: 'usdc',
				amount: 4000000,
				net: 4000000,
				sentAt: Date.now(),
				kind: 'swap',
				to: 'hive:hivefourfold'
			}
		]);
		const rows = await refreshCrosschainRows('hive:hivefourfold', null);
		expect(rows).toHaveLength(1);
		expect(get(crosschainStore)).toHaveLength(1);
		// fetchEthSide found it mined, so it has moved off "Sent on Ethereum".
		expect(rows[0].blockNumber).toBe(26729290);
		expect(rows[0].state).toBe('processing');
	});

	it('leaves another account\u2019s deposits out', async () => {
		pendingEvmDeposits.set([
			{
				wallet: '0xsomeoneelse',
				txHash: '0xff',
				asset: 'eth',
				amount: 1,
				net: 1,
				sentAt: Date.now(),
				kind: 'deposit',
				to: 'hive:someoneelse'
			}
		]);
		expect(await refreshCrosschainRows('hive:tibfox', null)).toHaveLength(0);
	});

	it('caches a finished row so the history never rescans it', async () => {
		vi.mocked(discovery.findMapForDeposit).mockResolvedValue(MAP);
		pendingEvmDeposits.set([
			{
				wallet: '0x65a8c56ecd09b3e6edfce3e15b8f1e23e373f182',
				txHash: SIGHTING.txHash,
				asset: 'usdc',
				amount: 4000000,
				net: 4000000,
				sentAt: Date.now(),
				kind: 'swap',
				to: 'hive:hivefourfold'
			}
		]);
		const rows = await refreshCrosschainRows('hive:hivefourfold', null);
		expect(rows[0].state).toBe('finished');
		const cached = readFinalCache();
		expect(cached).toHaveLength(1);
		// BigInt does not survive JSON: the cache stores it as text.
		expect(cached[0].amount).toBe(4000000n);
	});
});
