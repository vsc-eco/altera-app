import { describe, expect, it } from 'vitest';
import { ledgerRecordTxId, ledgerRecordTxIds } from './ledgerRecords';

/** The shapes seen on mainnet, from findLedgerTXs(byToFrom: "hive:tibfox"). */
const SWAP_CREDIT = {
	// The EVM bridge swap this path was written for: a contract output's record,
	// so tx_id is empty and the owning tx lives in the record id.
	id: 'bafyreiclckgp4ftn5l2q3e5ektfgcgsebhb5nalh2fbkm3h43bpja6l75e:1#out',
	tx_id: ''
};
const HIVE_DEBIT = { id: 'ea78706828009f3e2473858a7613dc78d9f86b95#in', tx_id: '' };
const HIVE_DEBIT_OP2 = { id: 'ea78706828009f3e2473858a7613dc78d9f86b95:2#in', tx_id: '' };
const DEPOSIT = {
	id: '7a5f4c1602615566763d0176837f2ac3612ca18a',
	tx_id: '7a5f4c1602615566763d0176837f2ac3612ca18a'
};

describe('ledgerRecordTxId', () => {
	it('reads the owning tx out of a contract output credit', () => {
		expect(ledgerRecordTxId(SWAP_CREDIT)).toBe(
			'bafyreiclckgp4ftn5l2q3e5ektfgcgsebhb5nalh2fbkm3h43bpja6l75e'
		);
	});

	it('handles a debit with and without an op index', () => {
		expect(ledgerRecordTxId(HIVE_DEBIT)).toBe('ea78706828009f3e2473858a7613dc78d9f86b95');
		expect(ledgerRecordTxId(HIVE_DEBIT_OP2)).toBe('ea78706828009f3e2473858a7613dc78d9f86b95');
	});

	it('prefers tx_id when the record carries one', () => {
		expect(ledgerRecordTxId(DEPOSIT)).toBe('7a5f4c1602615566763d0176837f2ac3612ca18a');
	});

	it('returns null rather than guessing at an unknown shape', () => {
		expect(ledgerRecordTxId({ id: 'something-else', tx_id: '' })).toBeNull();
		expect(ledgerRecordTxId({ id: '', tx_id: '' })).toBeNull();
	});
});

describe('ledgerRecordTxIds', () => {
	it('collapses several legs of one transaction into one id', () => {
		expect(ledgerRecordTxIds([HIVE_DEBIT, HIVE_DEBIT_OP2, SWAP_CREDIT], 10)).toEqual([
			'ea78706828009f3e2473858a7613dc78d9f86b95',
			'bafyreiclckgp4ftn5l2q3e5ektfgcgsebhb5nalh2fbkm3h43bpja6l75e'
		]);
	});

	it('skips transactions the caller already has', () => {
		const known = new Set(['ea78706828009f3e2473858a7613dc78d9f86b95']);
		expect(ledgerRecordTxIds([HIVE_DEBIT, SWAP_CREDIT], 10, known)).toEqual([
			'bafyreiclckgp4ftn5l2q3e5ektfgcgsebhb5nalh2fbkm3h43bpja6l75e'
		]);
	});

	it('stops at max transactions, not max records', () => {
		expect(ledgerRecordTxIds([HIVE_DEBIT, HIVE_DEBIT_OP2, SWAP_CREDIT], 1)).toEqual([
			'ea78706828009f3e2473858a7613dc78d9f86b95'
		]);
	});

	it('drops records whose shape it cannot read', () => {
		expect(ledgerRecordTxIds([{ id: 'nope', tx_id: '' }, SWAP_CREDIT], 10)).toEqual([
			'bafyreiclckgp4ftn5l2q3e5ektfgcgsebhb5nalh2fbkm3h43bpja6l75e'
		]);
	});
});
