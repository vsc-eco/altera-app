import { describe, expect, it } from 'vitest';
import {
	CSV_COLUMNS,
	btcRows,
	cleanMemo,
	directionOf,
	enrichRows,
	formatBaseUnits,
	formatDay,
	formatLocal,
	formatUtc,
	ledgerAssetDecimals,
	ledgerAssetLabel,
	ledgerRows,
	parseTs,
	recordTxId,
	sameAccount,
	sortRowsNewestFirst,
	taxFileName,
	toCsv,
	tokenRows,
	txContext,
	withinRange,
	type HydratedTx,
	type LedgerExportRecord,
	type TaxRow,
	type TokenTransferEvent
} from './taxRows';

const DID = 'hive:tibfox';

function record(over: Partial<LedgerExportRecord> = {}): LedgerExportRecord {
	return {
		id: 'abc123#in',
		amount: -501370,
		asset: 'hive',
		block_height: 112712890,
		from: '',
		owner: DID,
		timestamp: '2026-12-21T08:24:42',
		type: 'transfer',
		tx_id: '',
		...over
	};
}

describe('timestamps', () => {
	it('reads the node and indexer naive timestamps as UTC, not local', () => {
		// Both the Magi node and Hasura send "2026-12-21T08:24:42" with no zone.
		expect(parseTs('2026-12-21T08:24:42').toISOString()).toBe('2026-12-21T08:24:42.000Z');
		expect(parseTs('2026-12-21T08:24:42Z').toISOString()).toBe('2026-12-21T08:24:42.000Z');
	});

	it('keeps an explicit offset that is already there', () => {
		expect(parseTs('2026-12-21T08:24:42+02:00').toISOString()).toBe('2026-12-21T06:24:42.000Z');
	});

	it('formats UTC in Keychain\u2019s shape', () => {
		expect(formatUtc(parseTs('2026-01-02T03:04:05'))).toBe('2026-01-02 03:04:05');
	});

	it('formats the local column as the same instant', () => {
		const when = parseTs('2026-06-15T12:00:00');
		expect(formatLocal(when)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
		// Same instant, read in the two zones: the local string parsed back as
		// local time has to be the instant we started from.
		const [d, t] = formatLocal(when).split(' ');
		const [y, mo, da] = d.split('-').map(Number);
		const [h, mi, s] = t.split(':').map(Number);
		expect(new Date(y, mo - 1, da, h, mi, s).getTime()).toBe(when.getTime());
	});

	it('gives empty strings for an unparseable date rather than "Invalid Date"', () => {
		expect(formatUtc(new Date('nope'))).toBe('');
		expect(formatLocal(new Date('nope'))).toBe('');
		expect(formatDay(new Date('nope'))).toBe('');
	});
});

describe('amounts', () => {
	it('scales base units exactly, with no float error', () => {
		// 501370 / 1000 in floating point is 501.37000000000006 on some paths.
		expect(formatBaseUnits(501370, 3)).toBe('501.370');
		expect(formatBaseUnits(-15713, 3)).toBe('-15.713');
		expect(formatBaseUnits(1, 8)).toBe('0.00000001');
		expect(formatBaseUnits(0, 3)).toBe('0.000');
	});

	it('keeps trailing zeros, so a column adds up by eye', () => {
		expect(formatBaseUnits(1000, 3)).toBe('1.000');
	});

	it('handles a value past 2^53 that arrived as a string', () => {
		expect(formatBaseUnits('913241980800000000000', 18)).toBe('913.241980800000000000');
	});

	it('passes integers through unscaled at zero places', () => {
		expect(formatBaseUnits(42, 0)).toBe('42');
		expect(formatBaseUnits(-42, 0)).toBe('-42');
	});

	it('refuses to invent a figure it cannot read', () => {
		// A float here would already have lost precision; an empty cell is the
		// honest answer in a tax file.
		expect(formatBaseUnits('1.5', 3)).toBe('');
		expect(formatBaseUnits('abc', 3)).toBe('');
		expect(formatBaseUnits(null, 3)).toBe('');
		expect(formatBaseUnits(undefined, 3)).toBe('');
	});

	it('reads direction off the sign, and nothing off zero', () => {
		expect(directionOf(5)).toBe('IN');
		expect(directionOf(-5)).toBe('OUT');
		expect(directionOf(0)).toBe('');
		expect(directionOf('not a number')).toBe('');
	});
});

describe('assets', () => {
	it('knows the core ledger assets, including the bookkeeping ones', () => {
		expect(ledgerAssetDecimals('hive')).toBe(3);
		expect(ledgerAssetDecimals('hbd_savings')).toBe(3);
		expect(ledgerAssetDecimals('hive_consensus')).toBe(3);
		// A consensus stake is written against `delegation`, in HIVE.
		expect(ledgerAssetDecimals('delegation')).toBe(3);
		expect(ledgerAssetDecimals('btc')).toBe(8);
	});

	it('says it does not know an asset rather than guessing a scale', () => {
		expect(ledgerAssetDecimals('starpro')).toBeNull();
	});

	it('labels savings and consensus distinctly from plain HIVE/HBD', () => {
		expect(ledgerAssetLabel('hbd')).toBe('HBD');
		expect(ledgerAssetLabel('hbd_savings')).toBe('sHBD');
		expect(ledgerAssetLabel('hive_consensus')).toBe('HIVE (consensus)');
	});
});

describe('memos', () => {
	it('strips the app\u2019s own correlation id', () => {
		expect(cleanMemo('altera_id=abc-123')).toBe('');
	});

	it('keeps what the user actually wrote beside it', () => {
		expect(cleanMemo('memo=thanks&altera_id=abc-123')).toBe('memo=thanks');
	});

	it('leaves a plain memo alone', () => {
		expect(cleanMemo('invoice 42, paid in full')).toBe('invoice 42, paid in full');
		expect(cleanMemo('')).toBe('');
		expect(cleanMemo(null)).toBe('');
	});
});

describe('recordTxId', () => {
	it('prefers the record\u2019s own tx_id', () => {
		expect(recordTxId({ id: 'whatever#in', tx_id: 'deadbeef' })).toBe('deadbeef');
	});

	it('reads it out of the id when the record has none (a contract output)', () => {
		expect(recordTxId({ id: 'abc123#in', tx_id: '' })).toBe('abc123');
		expect(recordTxId({ id: 'abc123:2#out', tx_id: '' })).toBe('abc123');
	});

	it('gives nothing for a shape it does not know, rather than a guessed prefix', () => {
		expect(recordTxId({ id: 'pendulum:settlement:2417#hive:x#distribute_credit', tx_id: '' })).toBe(
			''
		);
	});
});

describe('ledgerRows', () => {
	it('maps a debit to OUT with the owner as payer and no counterparty yet', () => {
		const [row] = ledgerRows([record()], DID);
		expect(row.direction).toBe('OUT');
		expect(row.amount).toBe('-501.370');
		expect(row.currency).toBe('HIVE');
		expect(row.asset).toBe('hive');
		expect(row.from).toBe(DID);
		// Unknown until the transaction is hydrated — never guessed.
		expect(row.to).toBe('');
		expect(row.transactionId).toBe('abc123');
		expect(row.blockNumber).toBe('112712890');
		expect(row.dateUtc).toBe('2026-12-21 08:24:42');
		expect(row.account).toBe(DID);
	});

	it('maps a credit to IN, keeping the sender a deposit record carries', () => {
		const [row] = ledgerRows(
			[record({ id: 'dep1', amount: 501385, from: DID, type: 'deposit', tx_id: 'dep1' })],
			DID
		);
		expect(row.direction).toBe('IN');
		expect(row.amount).toBe('501.385');
		expect(row.from).toBe(DID);
		expect(row.to).toBe(DID);
		expect(row.operationType).toBe('deposit');
	});

	it('keeps another account\u2019s record out of this account\u2019s file', () => {
		expect(ledgerRows([record({ owner: 'hive:someoneelse', from: '' })], DID)).toEqual([]);
	});

	it('deduplicates by record id, so an overlapping page cannot double a figure', () => {
		expect(ledgerRows([record(), record()], DID)).toHaveLength(1);
	});

	it('skips nulls Houdini hands back for a partially cached record', () => {
		expect(ledgerRows([null, undefined, record()], DID)).toHaveLength(1);
	});

	it('shows an unknown asset in base units and says so, rather than misscaling it', () => {
		const [row] = ledgerRows([record({ asset: 'mystery', amount: 12345 })], DID);
		expect(row.currency).toBe('MYSTERY (base units)');
		expect(row.amount).toBe('12345');
	});

	it('keeps an interest credit, which is the taxable one', () => {
		const [row] = ledgerRows(
			[
				record({
					id: 'hbd_interest_112474723_0#hive:tibfox',
					amount: 15256,
					asset: 'hbd_savings',
					type: 'interest',
					from: ''
				})
			],
			DID
		);
		expect(row.operationType).toBe('interest');
		expect(row.direction).toBe('IN');
		expect(row.currency).toBe('sHBD');
		// The display label says sHBD; the chain's own name rides beside it, which
		// is the distinction a tax tool needs to not read savings as a disposal.
		expect(row.asset).toBe('hbd_savings');
		expect(row.amount).toBe('15.256');
	});
});

describe('txContext', () => {
	it('reads from/to/memo straight off a transfer op', () => {
		const tx: HydratedTx = {
			id: 't1',
			ops: [
				{
					index: 0,
					type: 'transfer',
					data: { from: DID, to: 'hive:bob', asset: 'hive', amount: 1000, memo: 'altera_id=x&m=hi' }
				}
			]
		};
		const ctx = txContext(tx);
		expect(ctx.transfers).toEqual([{ from: DID, to: 'hive:bob', asset: 'hive', memo: 'm=hi' }]);
	});

	it('names the contract and the action a swap payload declares', () => {
		const tx: HydratedTx = {
			id: 't2',
			ops: [
				{
					index: 0,
					type: 'call',
					data: {
						action: 'execute',
						contract_id: 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45',
						payload: '{"type":"swap","version":"1.0.0"}'
					}
				}
			]
		};
		const ctx = txContext(tx);
		expect(ctx.contract).toBe('contract:vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45');
		// The payload's own word wins over the generic `action: "execute"`.
		expect(ctx.action).toBe('swap');
	});

	it('survives a payload it cannot parse', () => {
		const ctx = txContext({
			id: 't3',
			ops: [{ index: 0, type: 'call', data: { payload: '{oops' } }]
		});
		expect(ctx.action).toBe('');
	});

	it('survives a transaction with no ops at all', () => {
		expect(txContext({ id: 't4' })).toEqual({ transfers: [], contract: '', action: '' });
	});

	it('reads any op that names both sides, not a list of op types', () => {
		// The chain spells the savings ops `stake_hbd` / `unstake_hbd`; a list of
		// known type names missed them, and would miss the next one too.
		const ctx = txContext({
			id: 't5',
			ops: [
				{
					index: 0,
					type: 'stake_hbd',
					data: { amount: '3.905', asset: 'hbd', from: DID, to: DID }
				}
			]
		});
		expect(ctx.transfers).toEqual([{ from: DID, to: DID, asset: 'hbd', memo: '' }]);
	});

	it('ignores a call op that names no counterparty', () => {
		const ctx = txContext({
			id: 't6',
			ops: [{ index: 0, type: 'call', data: { contract_id: 'vsc1X', action: 'execute' } }]
		});
		expect(ctx.transfers).toEqual([]);
		expect(ctx.contract).toBe('contract:vsc1X');
	});
});

describe('enrichRows', () => {
	const rows = ledgerRows([record()], DID);

	it('fills both sides and the memo from a matching transfer op', () => {
		const ctx = new Map([
			[
				'abc123',
				{
					transfers: [{ from: DID, to: 'hive:bob', asset: 'hive', memo: 'rent' }],
					contract: '',
					action: ''
				}
			]
		]);
		const [row] = enrichRows(rows, ctx);
		expect(row.from).toBe(DID);
		expect(row.to).toBe('hive:bob');
		expect(row.memo).toBe('rent');
	});

	it('names the contract as the counterparty when there is no transfer op', () => {
		const ctx = new Map([
			['abc123', { transfers: [], contract: 'contract:vsc1Brvi', action: 'swap' }]
		]);
		const [row] = enrichRows(rows, ctx);
		expect(row.to).toBe('contract:vsc1Brvi');
		expect(row.action).toBe('swap');
	});

	it('attaches a stake op to its savings leg as well as its liquid one', () => {
		// stake_hbd says `hbd`; the transaction writes an `hbd` leg and an
		// `hbd_savings` leg, both owned by this account.
		const savings = ledgerRows(
			[record({ id: 'stk#out', amount: 3905, asset: 'hbd_savings', type: 'stake' })],
			DID
		);
		const ctx = new Map([
			[
				'stk',
				{ transfers: [{ from: DID, to: DID, asset: 'hbd', memo: '' }], contract: '', action: '' }
			]
		]);
		expect(enrichRows(savings, ctx)[0].to).toBe(DID);
	});

	it('does not attach a transfer of a different asset', () => {
		const ctx = new Map([
			[
				'abc123',
				{
					transfers: [{ from: DID, to: 'hive:bob', asset: 'hbd', memo: 'rent' }],
					contract: '',
					action: ''
				}
			]
		]);
		// The row is HIVE; an HBD leg of the same transaction is not its counterparty.
		expect(enrichRows(rows, ctx)[0].to).toBe('');
	});

	it('leaves a row alone when its transaction was never hydrated', () => {
		expect(enrichRows(rows, new Map())).toEqual(rows);
	});

	it('does not mutate the rows it was given', () => {
		const before = JSON.parse(JSON.stringify(rows));
		enrichRows(
			rows,
			new Map([['abc123', { transfers: [], contract: 'contract:x', action: 'swap' }]])
		);
		expect(rows).toEqual(before);
	});
});

describe('tokenRows', () => {
	const event: TokenTransferEvent = {
		amount: 170320714,
		from: 'contract:vsc1Be4TT',
		to: DID,
		indexer_contract_id: 'vsc1BUDsVccMPGycTmpc98WsQYSKyTBsZqFq4h',
		indexer_ts: '2026-12-24T10:05:15',
		indexer_tx_hash: '1510e93c',
		indexer_block_height: 112801073
	};
	const meta = () => ({ label: 'STARPRO', decimals: 8 });

	it('emits the receiving side as IN, scaled by the registry', () => {
		const [row] = tokenRows([event], DID, meta);
		expect(row.direction).toBe('IN');
		expect(row.amount).toBe('1.70320714');
		expect(row.currency).toBe('STARPRO');
		expect(row.asset).toBe('starpro');
		expect(row.operationType).toBe('token_transfer');
		expect(row.transactionId).toBe('1510e93c');
	});

	it('signs the sending side negative', () => {
		const [row] = tokenRows([{ ...event, from: DID, to: 'hive:bob' }], DID, meta);
		expect(row.direction).toBe('OUT');
		expect(row.amount).toBe('-1.70320714');
	});

	it('gives a self-transfer both legs, as the core ledger does', () => {
		const rows = tokenRows([{ ...event, from: DID, to: DID }], DID, meta);
		expect(rows.map((r) => r.direction)).toEqual(['IN', 'OUT']);
		expect(new Set(rows.map((r) => r.recordId)).size).toBe(2);
	});

	it('types a mint and a burn by their empty side', () => {
		expect(tokenRows([{ ...event, from: '' }], DID, meta)[0].operationType).toBe('token_mint');
		expect(tokenRows([{ ...event, from: DID, to: '' }], DID, meta)[0].operationType).toBe(
			'token_burn'
		);
	});

	it('ignores an event that does not name this account', () => {
		expect(tokenRows([{ ...event, to: 'hive:bob' }], DID, meta)).toEqual([]);
	});

	it('shows base units under the contract id when the registry has no entry', () => {
		const [row] = tokenRows([event], DID, () => null);
		expect(row.currency).toBe('vsc1BUDsVccMPGycTmpc98WsQYSKyTBsZqFq4h (base units)');
		expect(row.amount).toBe('170320714');
	});
});

describe('sameAccount', () => {
	it('ignores case, because one Ethereum DID is written two ways', () => {
		// EIP-55 checksum casing in one place, lower case in another; the same
		// account under both is how a balance gets split in two.
		expect(sameAccount('did:pkh:eip155:1:0xAbC123', 'did:pkh:eip155:1:0xabc123')).toBe(true);
		expect(sameAccount('hive:tibfox', 'HIVE:TIBFOX')).toBe(true);
	});

	it('is false for two different accounts, and for nothing at all', () => {
		expect(sameAccount('hive:tibfox', 'hive:bob')).toBe(false);
		expect(sameAccount('', 'hive:bob')).toBe(false);
		expect(sameAccount('hive:bob', null)).toBe(false);
	});
});

describe('btcRows', () => {
	const ts = '2026-12-23T21:25:39';

	it('credits a deposit, naming the paying Bitcoin address', () => {
		const [row] = btcRows(
			{
				deposits: [
					{
						amount: 212667,
						sender: 'bc1q40aumwl79cy5r3ddnygrpw97mms30d4l7cz9xz',
						recipient: DID,
						indexer_ts: ts,
						indexer_tx_hash: 'bafyreiaix',
						indexer_block_height: 112785920
					}
				]
			},
			DID
		);
		expect(row.direction).toBe('IN');
		expect(row.amount).toBe('0.00212667');
		expect(row.currency).toBe('BTC');
		expect(row.asset).toBe('btc');
		expect(row.operationType).toBe('btc_deposit');
		expect(row.from).toBe('bc1q40aumwl79cy5r3ddnygrpw97mms30d4l7cz9xz');
		expect(row.to).toBe(DID);
	});

	it('keeps the bridge\u2019s own word for a multi-input deposit', () => {
		const [row] = btcRows(
			{
				deposits: [
					{
						amount: 121156,
						sender: 'many',
						recipient: DID,
						indexer_ts: ts,
						indexer_tx_hash: 'bafy2',
						indexer_block_height: 1
					}
				]
			},
			DID
		);
		expect(row.from).toBe('many');
	});

	it('signs a transfer by which side this account is on', () => {
		const transfer = {
			amount: 106040,
			from_addr: DID,
			to_addr: 'contract:vsc1BVb95',
			indexer_ts: ts,
			indexer_tx_hash: 'b179b89',
			indexer_block_height: 112786167
		};
		const [out] = btcRows({ transfers: [transfer] }, DID);
		expect(out.direction).toBe('OUT');
		expect(out.amount).toBe('-0.00106040');
		const [inn] = btcRows(
			{ transfers: [{ ...transfer, from_addr: 'hive:bob', to_addr: DID }] },
			DID
		);
		expect(inn.direction).toBe('IN');
		expect(inn.amount).toBe('0.00106040');
	});

	it('gives a self-transfer both legs with distinct record ids', () => {
		const rows = btcRows(
			{
				transfers: [
					{
						amount: 1000,
						from_addr: DID,
						to_addr: DID,
						indexer_ts: ts,
						indexer_tx_hash: 'self1',
						indexer_block_height: 1
					}
				]
			},
			DID
		);
		expect(rows.map((r) => r.direction)).toEqual(['IN', 'OUT']);
		expect(new Set(rows.map((r) => r.recordId)).size).toBe(2);
	});

	it('debits an unmap by what LEFT the balance, with the fee in the memo', () => {
		// `deducted` is the balance change; `sent` is what reached Bitcoin. The
		// difference is the miner fee, which is not reconstructable from the file.
		const [row] = btcRows(
			{
				unmaps: [
					{
						deducted: 7886,
						sent: 7554,
						from_addr: DID,
						to_addr: 'bc1q70h2a37fzkhmf5lktws002v3twmway6wjyu7jf',
						tx_id: '256c32c2',
						indexer_ts: ts,
						indexer_tx_hash: 'ef47054',
						indexer_block_height: 112782908
					}
				]
			},
			DID
		);
		expect(row.direction).toBe('OUT');
		expect(row.amount).toBe('-0.00007886');
		expect(row.action).toBe('unmap');
		expect(row.to).toBe('bc1q70h2a37fzkhmf5lktws002v3twmway6wjyu7jf');
		expect(row.memo).toContain('0.00007554');
		expect(row.memo).toContain('0.00000332');
		expect(row.memo).toContain('256c32c2');
	});

	it('ignores events that do not name this account', () => {
		expect(
			btcRows(
				{
					deposits: [
						{
							amount: 1,
							sender: 'bc1x',
							recipient: 'hive:bob',
							indexer_ts: ts,
							indexer_tx_hash: 'x',
							indexer_block_height: 1
						}
					],
					unmaps: [
						{
							deducted: 1,
							sent: 1,
							from_addr: 'hive:bob',
							to_addr: 'bc1x',
							tx_id: 't',
							indexer_ts: ts,
							indexer_tx_hash: 'y',
							indexer_block_height: 1
						}
					]
				},
				DID
			)
		).toEqual([]);
	});

	it('is empty when the tables are', () => {
		expect(btcRows({}, DID)).toEqual([]);
	});
});

describe('ordering and range', () => {
	const mk = (dateUtc: string, recordId = dateUtc): TaxRow =>
		({ dateUtc, recordId }) as unknown as TaxRow;

	it('sorts newest first', () => {
		const rows = sortRowsNewestFirst([
			mk('2026-01-01 00:00:00'),
			mk('2026-12-01 00:00:00'),
			mk('2026-06-01 00:00:00')
		]);
		expect(rows.map((r) => r.dateUtc)).toEqual([
			'2026-12-01 00:00:00',
			'2026-06-01 00:00:00',
			'2026-01-01 00:00:00'
		]);
	});

	it('breaks a tie on the record id, so the order is stable between runs', () => {
		const rows = sortRowsNewestFirst([
			mk('2026-01-01 00:00:00', 'b'),
			mk('2026-01-01 00:00:00', 'a')
		]);
		expect(rows.map((r) => r.recordId)).toEqual(['a', 'b']);
	});

	it('keeps only the rows inside the range, both bounds inclusive', () => {
		const rows = [mk('2025-12-31 23:59:59'), mk('2026-01-01 00:00:00'), mk('2026-12-31 23:59:59')];
		const kept = withinRange(
			rows,
			new Date('2026-01-01T00:00:00Z'),
			new Date('2026-12-31T23:59:59Z')
		);
		expect(kept.map((r) => r.dateUtc)).toEqual(['2026-01-01 00:00:00', '2026-12-31 23:59:59']);
	});

	it('is a pass-through with no bounds', () => {
		const rows = [mk('2020-01-01 00:00:00')];
		expect(withinRange(rows, null, null)).toEqual(rows);
	});
});

describe('toCsv', () => {
	const row = (over: Partial<TaxRow> = {}): TaxRow => ({
		dateUtc: '2026-12-21 08:24:42',
		dateLocal: '2026-12-21 09:24:42',
		operationType: 'transfer',
		action: '',
		direction: 'OUT',
		amount: '-501.370',
		currency: 'HIVE',
		asset: 'hive',
		from: DID,
		to: 'hive:bob',
		memo: '',
		account: DID,
		transactionId: 'abc123',
		blockNumber: '112712890',
		recordId: 'abc123#in',
		...over
	});

	it('writes the header even with no rows, so an empty range is still a file', () => {
		expect(toCsv([])).toBe(CSV_COLUMNS.join(',') + '\r\n');
	});

	it('ends every line with CRLF, as RFC 4180 has it', () => {
		const csv = toCsv([row()]);
		expect(csv.split('\r\n').filter(Boolean)).toHaveLength(2);
		expect(csv.endsWith('\r\n')).toBe(true);
	});

	it('quotes a memo containing a comma instead of mangling it', () => {
		// Keychain replaces commas with spaces; a quoted field keeps the memo.
		const csv = toCsv([row({ memo: 'invoice 42, paid in full' })]);
		expect(csv).toContain('"invoice 42, paid in full"');
	});

	it('doubles an embedded quote and quotes a newline', () => {
		expect(toCsv([row({ memo: 'he said "hi"' })])).toContain('"he said ""hi"""');
		expect(toCsv([row({ memo: 'line1\nline2' })])).toContain('"line1\nline2"');
	});

	it('defuses a formula in a TEXT field', () => {
		const csv = toCsv([row({ memo: '=1+1' })]);
		expect(csv).toContain("'=1+1");
	});

	it('never touches the amount, whose rows legitimately start with a minus', () => {
		const csv = toCsv([row({ amount: '-501.370' })]);
		expect(csv).toContain(',-501.370,');
		expect(csv).not.toContain("'-501.370");
	});

	it('writes the columns in the declared order', () => {
		const [, line] = toCsv([row({ action: 'swap' })]).split('\r\n');
		expect(line.split(',')).toEqual([
			'2026-12-21 08:24:42',
			'2026-12-21 09:24:42',
			'transfer',
			'swap',
			'OUT',
			'-501.370',
			'HIVE',
			'hive',
			'hive:tibfox',
			'hive:bob',
			'',
			'hive:tibfox',
			'abc123',
			'112712890',
			'abc123#in'
		]);
	});

	it('keeps Keychain\u2019s eight columns, by those names', () => {
		for (const name of [
			'Operation Type',
			'Transaction ID',
			'Block number',
			'From',
			'To',
			'Amount',
			'Currency'
		]) {
			expect(CSV_COLUMNS).toContain(name);
		}
		// Keychain's single "Date" is split in two, both of them named.
		expect(CSV_COLUMNS).toContain('Date (UTC)');
		expect(CSV_COLUMNS).toContain('Date (local)');
		// And one Keychain has no equivalent for: the chain's own asset name.
		expect(CSV_COLUMNS).toContain('Asset');
	});
});

describe('taxFileName', () => {
	it('names the account and the range, after Keychain\u2019s filename', () => {
		expect(taxFileName('tibfox', new Date(2026, 0, 1), new Date(2026, 11, 31))).toBe(
			'tibfox-magi-transactions-2026-01-01-2026-12-31.csv'
		);
	});

	it('calls an open start "start", as Keychain does', () => {
		expect(taxFileName('tibfox', null, new Date(2026, 11, 31))).toBe(
			'tibfox-magi-transactions-start-2026-12-31.csv'
		);
	});

	it('strips what a filesystem would choke on out of an address', () => {
		const name = taxFileName('did:pkh:eip155:1:0xAbC', new Date(2026, 0, 1), new Date(2026, 0, 2));
		expect(name).toBe('did-pkh-eip155-1-0xAbC-magi-transactions-2026-01-01-2026-01-02.csv');
	});
});
