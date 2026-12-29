/**
 * Tax export — turning Magi history into CSV rows.
 *
 * ## What this is modelled on
 *
 * Hive Keychain's "Export transactions" (Settings → user preferences): pick an
 * account and an optional start/end date, press Download, get one CSV with one
 * row per VALUE MOVEMENT. Its generator
 * (hive-keychain-commons/src/utils/export-transactions.utils.ts) walks the
 * account's L1 history backwards, keeps only the operations that move an asset,
 * and writes
 *
 *     Operation Type,Date,Transaction ID,Block number,From,To,Amount,Currency
 *
 * splitting an operation that moves several assets (claim_reward_balance, a
 * market fill, a conversion) into several rows, because a tax ledger wants one
 * line per asset moved, not one line per transaction.
 *
 * ## Why Magi's version is shaped a little differently
 *
 * Keychain has to filter Hive's history, which is mostly votes and comments.
 * Magi's `findLedgerTXs` is ALREADY the value-movement feed: every record is one
 * asset moving into or out of one account, so nothing has to be filtered out and
 * the "one row per movement" split Keychain does by hand comes for free.
 *
 * Three things the Hive columns cannot express, and what we do about them:
 *
 *  1. Magi's `amount` is SIGNED — negative is the debit leg. Keychain's columns
 *     have no direction, which is fine on Hive because `from`/`to` are always
 *     filled. On a Magi debit record `from` is empty (see `owner` below), so the
 *     sign is the only direction there is. We keep the sign in `Amount` AND spell
 *     it out in a `Direction` column, so neither a human nor a spreadsheet SUM
 *     can read it the wrong way round.
 *  2. A debit record names only its `owner` (us); the counterparty lives on the
 *     transaction, not the record. `enrichRows` fills From/To/Memo/Action from the
 *     hydrated transaction when the caller has it, and leaves them empty when it
 *     does not — never a guess.
 *  3. Magi custom tokens ("Magi tokens") are contract state, not core-ledger
 *     assets, so they never appear in `findLedgerTXs` at all. `tokenRows` reads
 *     them from the indexer's `magi_token_transfer_events` and emits rows in the
 *     same shape, so one CSV is the whole picture.
 *
 * Everything here is pure — no stores, no fetch, no DOM — so the whole thing is
 * unit-testable (taxRows.test.ts). The fetching lives in fetchTaxExport.ts.
 */

// ─── Columns ─────────────────────────────────────────────────────────────────

/** One CSV line: one asset moving into or out of the exported account. */
export type TaxRow = {
	/** `YYYY-MM-DD HH:mm:ss` in UTC — the chain's own clock, unambiguous. */
	dateUtc: string;
	/** The same instant in the browser's timezone, which is the one whose day
	 *  boundaries a tax year is cut on. Keychain exports only this one. */
	dateLocal: string;
	/**
	 * Which ledger the row came from.
	 *
	 * One file covers three, and they are genuinely different chains with
	 * different ids and different assets — a `HIVE` row from L1 and a `HIVE` row
	 * on Magi are not the same balance. Without this column a reader cannot tell
	 * them apart, and the point of one file is that they do not have to keep
	 * three.
	 */
	network: TaxNetwork;
	/** The ledger's own type: transfer, deposit, withdraw, stake, unstake,
	 *  consensus_stake, consensus_unstake, interest, pendulum_distribute… */
	operationType: string;
	/** What the contract call this movement belongs to was doing (`swap`,
	 *  `deposit`, `withdraw`…), when the transaction says. Empty otherwise —
	 *  a bare `transfer` row with no action is a plain wallet-to-wallet send. */
	action: string;
	direction: 'IN' | 'OUT' | '';
	/** Signed, in the asset's own units, full precision, never rounded. */
	amount: string;
	/** HIVE, HBD, sHBD, BTC, or a Magi token's symbol. */
	currency: string;
	/**
	 * The chain's own name for the asset — `hive`, `hbd`, `hbd_savings`,
	 * `hive_consensus`, or a token's symbol.
	 *
	 * Beside the display `currency` because it is the key the two halves of the
	 * export join on (a stake's op says `hbd` while its legs are `hbd` and
	 * `hbd_savings`), and because it is the distinction a tax tool needs in order
	 * NOT to read a move into savings as a disposal.
	 */
	asset: string;
	from: string;
	to: string;
	/** `altera_id` stripped — it is the app's own correlation id, not a memo. */
	memo: string;
	/** The account this file was exported for. */
	account: string;
	transactionId: string;
	blockNumber: string;
	/** The ledger record's own id, so a row can be traced back to the chain. */
	recordId: string;
};

/** The ledgers this export can read. */
export type TaxNetwork = 'Magi' | 'Hive' | 'Hive Engine';

export const CSV_COLUMNS = [
	'Date (UTC)',
	'Date (local)',
	'Network',
	'Operation Type',
	'Action',
	'Direction',
	'Amount',
	'Currency',
	'Asset',
	'From',
	'To',
	'Memo',
	'Account',
	'Transaction ID',
	'Block number',
	'Record ID'
] as const;

// ─── Times ───────────────────────────────────────────────────────────────────

/**
 * Both the Magi node and the Hasura indexer hand back NAIVE timestamps
 * ("2026-12-21T08:24:33"), which `Date` would read as local time. They are UTC,
 * so say so. (Twin of `parseTs` in $lib/indexer/btcBalanceHistory — kept here so
 * this module stays free of the indexer client.)
 */
export function parseTs(raw: string): Date {
	const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(raw);
	return new Date(hasZone ? raw : `${raw}Z`);
}

function pad(n: number): string {
	return String(n).padStart(2, '0');
}

/** `YYYY-MM-DD HH:mm:ss` in UTC. Keychain's format, Keychain's separator. */
export function formatUtc(date: Date): string {
	if (Number.isNaN(date.getTime())) return '';
	return (
		`${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
		` ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
	);
}

/** The same instant in the browser's timezone. */
export function formatLocal(date: Date): string {
	if (Number.isNaN(date.getTime())) return '';
	return (
		`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
		` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
	);
}

/** `YYYY-MM-DD` in the browser's timezone — for the date inputs and filename. */
export function formatDay(date: Date): string {
	if (Number.isNaN(date.getTime())) return '';
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// ─── Amounts ─────────────────────────────────────────────────────────────────

/**
 * Decimal places for the core-ledger assets, by the asset string the ledger
 * actually uses — not by `Coin`, whose keys are display coins.
 *
 * `delegation` / `delegation_total` are the consensus-stake bookkeeping assets
 * (an edge's weight, and an account's total), both denominated in HIVE, so they
 * carry HIVE's three places. They are not balance movements and a tax ledger
 * will ignore them, but dropping them would silently hide that a stake happened.
 */
export const LEDGER_ASSET_DECIMALS: Record<string, number> = {
	hive: 3,
	hbd: 3,
	hbd_savings: 3,
	hive_consensus: 3,
	delegation: 3,
	delegation_total: 3,
	btc: 8,
	sats: 0,
	eth: 18,
	usdc: 6
};

/** Display symbol per ledger asset; anything else is shown as given. */
const LEDGER_ASSET_LABELS: Record<string, string> = {
	hive: 'HIVE',
	hbd: 'HBD',
	hbd_savings: 'sHBD',
	hive_consensus: 'HIVE (consensus)',
	delegation: 'HIVE (delegated)',
	delegation_total: 'HIVE (delegated total)',
	btc: 'BTC',
	sats: 'SATS',
	eth: 'ETH',
	usdc: 'USDC'
};

export function ledgerAssetLabel(asset: string): string {
	const key = String(asset ?? '').toLowerCase();
	return LEDGER_ASSET_LABELS[key] ?? asset.toUpperCase();
}

export function ledgerAssetDecimals(asset: string): number | null {
	const key = String(asset ?? '').toLowerCase();
	return LEDGER_ASSET_DECIMALS[key] ?? null;
}

/** Base units as a BigInt, or null for anything that is not an integer count. */
function toBaseUnits(raw: number | string | bigint | null | undefined): bigint | null {
	if (raw === null || raw === undefined || raw === '') return null;
	if (typeof raw === 'bigint') return raw;
	const s = String(raw).trim();
	if (!/^[+-]?\d+$/.test(s)) {
		// Not an integer count. A float would already have lost precision, so
		// the honest thing is to say we could not read it.
		return null;
	}
	return BigInt(s);
}

/**
 * Base units → a signed decimal string with EXACTLY `decimals` places and no
 * float error: 501370 at 3 places is "501.370", not "501.3699999999999".
 *
 * Trailing zeros are kept on purpose. A tax ledger is read column-wise, and a
 * column where every HIVE figure has three places adds up by eye; one where
 * "1.000" became "1" does not.
 */
export function formatBaseUnits(
	raw: number | string | bigint | null | undefined,
	decimals: number
): string {
	const v = toBaseUnits(raw);
	if (v === null) return '';
	const negative = v < 0n;
	const abs = (negative ? -v : v).toString();
	const dp = Math.max(0, Math.trunc(decimals));
	const sign = negative ? '-' : '';
	if (dp === 0) return sign + abs;
	const padded = abs.padStart(dp + 1, '0');
	return `${sign}${padded.slice(0, -dp)}.${padded.slice(-dp)}`;
}

/** IN above zero, OUT below, empty at exactly zero (a cursor/no-op record). */
export function directionOf(
	amount: number | string | bigint | null | undefined
): 'IN' | 'OUT' | '' {
	const v = toBaseUnits(amount);
	if (v === null || v === 0n) return '';
	return v > 0n ? 'IN' : 'OUT';
}

// ─── Memos ───────────────────────────────────────────────────────────────────

/**
 * The memo as the user wrote it: `altera_id` removed.
 *
 * The app tags its own transfers with `altera_id=<uuid>` so a pending row can be
 * matched to the confirmed one (see txStores `getAlteraID`). That is plumbing,
 * not something a tax ledger should carry, and the transactions page strips it
 * the same way (`memoNoId` in Table/tr/Tr.svelte).
 */
export function cleanMemo(memo: string | null | undefined): string {
	const raw = String(memo ?? '');
	if (!raw) return '';
	if (!raw.includes('altera_id')) return raw;
	const params = new URLSearchParams(raw);
	if (!params.has('altera_id')) return raw;
	params.delete('altera_id');
	const rest = params.toString();
	// A memo that was ONLY the correlation id leaves nothing behind.
	return rest ? decodeURIComponent(rest) : '';
}

// ─── Core-ledger records ─────────────────────────────────────────────────────

/** A `findLedgerTXs` record, as this module reads it. */
export type LedgerExportRecord = {
	id: string;
	amount: number | string;
	asset: string;
	block_height: number;
	from: string;
	owner: string;
	timestamp: string;
	type: string;
	tx_id: string;
};

/**
 * The transaction that produced a record.
 *
 * `tx_id` is set on a Hive-anchored record and EMPTY on a contract output's, where
 * the record's own id carries it (`<tx id>:<op index>#out`, `<tx id>#in`). Same
 * rule as `$lib/ledgerRecords`, repeated rather than imported so this module
 * keeps its own shape of record; the regex is deliberately identical.
 */
export function recordTxId(record: { id: string; tx_id: string }): string {
	if (record.tx_id) return record.tx_id;
	const match = /^(.+?)(?::\d+)?#(?:in|out)$/.exec(record.id);
	return match ? match[1] : '';
}

/**
 * Ledger records → rows, newest first, deduplicated by record id.
 *
 * Only records that touch `did` are kept: `byToFrom` should return nothing else,
 * but a filter that is the caller's contract and not ours is a filter that will
 * one day let another account's row into somebody's tax file.
 */
export function ledgerRows(
	records: readonly (LedgerExportRecord | null | undefined)[],
	did: string,
	decimalsOf: (asset: string) => number | null = ledgerAssetDecimals
): TaxRow[] {
	const seen = new Set<string>();
	const rows: TaxRow[] = [];
	for (const record of records) {
		if (!record) continue;
		if (!sameAccount(record.owner, did) && !sameAccount(record.from, did)) continue;
		if (seen.has(record.id)) continue;
		seen.add(record.id);

		const when = parseTs(record.timestamp);
		const direction = directionOf(record.amount);
		const dp = decimalsOf(record.asset);
		// An asset we have no decimals for is still a movement that happened:
		// show it in base units and say so in the currency, rather than scale it
		// by a guess or drop the row.
		const currency =
			dp === null
				? `${ledgerAssetLabel(record.asset)} (base units)`
				: ledgerAssetLabel(record.asset);

		rows.push({
			dateUtc: formatUtc(when),
			dateLocal: formatLocal(when),
			network: 'Magi',
			operationType: record.type,
			action: '',
			direction,
			amount: formatBaseUnits(record.amount, dp ?? 0),
			currency,
			asset: String(record.asset ?? '').toLowerCase(),
			// On a debit the owner IS the payer and the counterparty is unknown
			// until the transaction is hydrated; on a credit `from` carries the
			// payer for a deposit and is empty for a contract settlement.
			from: direction === 'OUT' ? record.owner : record.from,
			to: direction === 'OUT' ? '' : record.owner,
			memo: '',
			account: did,
			transactionId: recordTxId(record),
			blockNumber: String(record.block_height ?? ''),
			recordId: record.id
		});
	}
	return rows;
}

// ─── Filling in the counterparty ─────────────────────────────────────────────

/** A hydrated transaction, as `findTransaction(byIds:)` returns it. */
export type HydratedTx = {
	id: string;
	ledger?:
		| readonly (
				| {
						amount: number;
						asset: string;
						from: string;
						to: string;
						/** Null on a leg the node has no memo for — not every leg has one. */
						memo: string | null;
						type: string;
				  }
				| null
				| undefined
		  )[]
		| null;
	ops?:
		| readonly (
				| {
						index: number;
						type: string | null;
						// eslint-disable-next-line @typescript-eslint/no-explicit-any
						data: any;
				  }
				| null
				| undefined
		  )[]
		| null;
};

/** What a transaction can tell a row that its ledger record could not. */
export type TxContext = {
	/** The explicit transfers the transaction declares, from its op payloads. */
	transfers: { from: string; to: string; asset: string; memo: string }[];
	/** `contract:<id>` of the contract this transaction called, if any. */
	contract: string;
	/** The call's own word for what it was doing: `swap`, `deposit`, … */
	action: string;
};

/**
 * Whether an op's asset and a ledger leg's asset are the same thing.
 *
 * Compared on the part before the underscore, because one op moves value
 * between an asset and its own variants: `stake_hbd` says `hbd` and produces an
 * `hbd` leg AND an `hbd_savings` leg, both on the same account. There is no case
 * where `hbd` and `hbd_savings` legs of one transaction have different
 * counterparties, so the looser match cannot attach the wrong one.
 */
/**
 * Whether two account strings name the same account, case ignored.
 *
 * Case matters here: an Ethereum DID is written with EIP-55 checksum casing in
 * one place and lower case in another, and the same account has been seen under
 * both — which is exactly how a balance gets split in two (see the
 * magi-account-did-casing memory). For Hive names case is not meaningful at all,
 * and no two distinct accounts differ only by it, so ignoring case can never
 * merge two real accounts.
 */
export function sameAccount(a: string | null | undefined, b: string | null | undefined): boolean {
	if (!a || !b) return false;
	return String(a).toLowerCase() === String(b).toLowerCase();
}

function sameAsset(a: string, b: string): boolean {
	const key = (v: string) =>
		String(v ?? '')
			.toLowerCase()
			.split('_')[0];
	return key(a) === key(b) && key(a) !== '';
}

function payloadAction(data: Record<string, unknown> | null | undefined): string {
	if (!data) return '';
	const payload = data.payload;
	if (typeof payload === 'string' && payload.trim().startsWith('{')) {
		try {
			const parsed = JSON.parse(payload) as { type?: unknown };
			if (typeof parsed.type === 'string') return parsed.type;
		} catch {
			// A payload we cannot read is not worth failing an export over.
		}
	}
	if (typeof data.action === 'string') return data.action;
	return '';
}

/** Read a transaction for the facts its ledger records lack. */
export function txContext(tx: HydratedTx): TxContext {
	const transfers: TxContext['transfers'] = [];
	let contract = '';
	let action = '';
	for (const op of tx.ops ?? []) {
		if (!op) continue;
		const data = (op.data ?? {}) as Record<string, unknown>;
		// Any op that names BOTH sides declares a counterparty, whatever it is
		// called. Listing the op types instead (transfer, withdraw, stake…) missed
		// `stake_hbd` and `unstake_hbd`, which is how the chain actually spells
		// the savings ops — and would miss the next op added the same way.
		if (typeof data.from === 'string' && data.from && typeof data.to === 'string' && data.to) {
			transfers.push({
				from: data.from,
				to: data.to,
				asset: String(data.asset ?? '').toLowerCase(),
				memo: cleanMemo(typeof data.memo === 'string' ? data.memo : '')
			});
		}
		if (!contract && typeof data.contract_id === 'string' && data.contract_id) {
			contract = `contract:${data.contract_id}`;
		}
		if (!action) action = payloadAction(data);
	}
	return { transfers, contract, action };
}

/**
 * Fill From/To/Memo/Action on rows whose transaction we have.
 *
 * Rules, in order, and never a guess:
 *  - a transfer op of the same asset that names us on one side gives both sides
 *    and the memo outright;
 *  - otherwise, if the transaction called a contract, the counterparty IS that
 *    contract (a swap's other side is the router), and the call's action is
 *    recorded as such;
 *  - otherwise the field is left as the record had it.
 *
 * Returns new rows; the input is not mutated.
 */
export function enrichRows(
	rows: readonly TaxRow[],
	byTxId: ReadonlyMap<string, TxContext>
): TaxRow[] {
	return rows.map((row) => {
		const ctx = byTxId.get(row.transactionId);
		if (!ctx) return row;
		const match = ctx.transfers.find(
			(t) =>
				(sameAccount(t.from, row.account) || sameAccount(t.to, row.account)) &&
				sameAsset(t.asset, row.asset)
		);
		if (match) {
			return {
				...row,
				from: match.from || row.from,
				to: match.to || row.to,
				memo: match.memo || row.memo,
				action: ctx.action || row.action
			};
		}
		if (ctx.contract) {
			return {
				...row,
				from: row.direction === 'OUT' ? row.from || row.account : row.from || ctx.contract,
				to: row.direction === 'OUT' ? row.to || ctx.contract : row.to || row.account,
				action: ctx.action || row.action
			};
		}
		return { ...row, action: ctx.action || row.action };
	});
}

// ─── Magi tokens ─────────────────────────────────────────────────────────────

/** A `magi_token_transfer_events` row from the Hasura indexer. */
export type TokenTransferEvent = {
	amount: number | string;
	from: string;
	to: string;
	indexer_contract_id: string;
	indexer_ts: string;
	indexer_tx_hash: string;
	indexer_block_height: number;
};

/** What the token registry tells us about a token contract. */
export type TokenMeta = { label: string; decimals: number };

/**
 * Magi token movements → rows.
 *
 * A token transfer is one event, not a pair of ledger legs, so the OUT and the
 * IN side are the same row seen from two accounts. An account that is both
 * sides (a transfer to itself) gets both rows, which is what the core ledger
 * does for a self-transfer too.
 *
 * An empty `from` is a mint and an empty `to` is a burn: the contract's own
 * words, and both matter to a tax ledger, so they are typed as such.
 */
export function tokenRows(
	events: readonly (TokenTransferEvent | null | undefined)[],
	did: string,
	metaOf: (contractId: string) => TokenMeta | null
): TaxRow[] {
	const rows: TaxRow[] = [];
	for (const event of events) {
		if (!event) continue;
		const meta = metaOf(event.indexer_contract_id);
		const when = parseTs(event.indexer_ts);
		const sides: ('IN' | 'OUT')[] = [];
		if (sameAccount(event.to, did)) sides.push('IN');
		if (sameAccount(event.from, did)) sides.push('OUT');
		if (sides.length === 0) continue;

		for (const direction of sides) {
			const signed =
				direction === 'OUT'
					? `-${String(event.amount).replace(/^[+-]/, '')}`
					: String(event.amount);
			rows.push({
				dateUtc: formatUtc(when),
				dateLocal: formatLocal(when),
				network: 'Magi',
				operationType: !event.from ? 'token_mint' : !event.to ? 'token_burn' : 'token_transfer',
				action: '',
				direction,
				// Without the registry we do not know the token's scale. Emitting
				// base units under the contract id is wrong-looking, which is the
				// point: a silently misscaled figure in a tax file is far worse.
				amount: formatBaseUnits(signed, meta?.decimals ?? 0),
				currency: meta?.label ?? `${event.indexer_contract_id} (base units)`,
				asset: meta?.label.toLowerCase() ?? event.indexer_contract_id,
				from: event.from,
				to: event.to,
				memo: '',
				account: did,
				transactionId: event.indexer_tx_hash,
				blockNumber: String(event.indexer_block_height ?? ''),
				// The indexer has no record id; its tx hash plus the side is the
				// closest unique thing, and it is what makes the row traceable.
				recordId: `${event.indexer_tx_hash}#${direction.toLowerCase()}`
			});
		}
	}
	return rows;
}

// ─── The BTC bridge ──────────────────────────────────────────────────────────
//
// BTC on Magi is held by the btc-mapping CONTRACT, not the core ledger, so it
// never appears in `findLedgerTXs` — the same reason Magi tokens do not. The
// indexer records all three of its movements, which is the whole picture:
// deposits in, transfers between Magi accounts, and unmaps back to Bitcoin.
//
// (ETH and USDC are deliberately absent. The indexer has
// `evm_mapping_deposit_events` and nothing else, so including them would put
// inflows in the file with no matching outflows — a tax ledger that is wrong in
// the one direction that matters. See the dialog, which says so.)

const BTC_DECIMALS = 8;

/** `btc_mapping_deposit_events`: Bitcoin in, credited to a Magi account. */
export type BtcDepositEventRow = {
	amount: number | string;
	/** The paying Bitcoin address, or `many` for a multi-input deposit. */
	sender: string;
	recipient: string;
	indexer_ts: string;
	indexer_tx_hash: string;
	indexer_block_height: number;
};

/** `btc_mapping_transfer_events`: BTC moving between Magi accounts. */
export type BtcTransferEventRow = {
	amount: number | string;
	from_addr: string;
	to_addr: string;
	indexer_ts: string;
	indexer_tx_hash: string;
	indexer_block_height: number;
};

/** `btc_mapping_unmap_events`: BTC leaving Magi for a Bitcoin address. */
export type BtcUnmapEventRow = {
	/** Taken off the Magi balance — the figure a tax ledger needs. */
	deducted: number | string;
	/** What reached the Bitcoin address; the difference is the miner fee. */
	sent: number | string;
	from_addr: string;
	/** A Bitcoin address, not a Magi account. */
	to_addr: string;
	/** The Bitcoin transaction id. */
	tx_id: string;
	indexer_ts: string;
	indexer_tx_hash: string;
	indexer_block_height: number;
};

function btcRow(
	did: string,
	direction: 'IN' | 'OUT',
	parts: {
		type: string;
		action: string;
		amount: number | string;
		from: string;
		to: string;
		memo?: string;
		ts: string;
		txHash: string;
		block: number;
		suffix: string;
	}
): TaxRow {
	const when = parseTs(parts.ts);
	const magnitude = String(parts.amount).replace(/^[+-]/, '');
	return {
		dateUtc: formatUtc(when),
		dateLocal: formatLocal(when),
		// BTC on Magi is a Magi balance; the Bitcoin side of an unmap is in the memo.
		network: 'Magi',
		operationType: parts.type,
		action: parts.action,
		direction,
		amount: formatBaseUnits(direction === 'OUT' ? `-${magnitude}` : magnitude, BTC_DECIMALS),
		currency: 'BTC',
		asset: 'btc',
		from: parts.from,
		to: parts.to,
		memo: parts.memo ?? '',
		account: did,
		transactionId: parts.txHash,
		blockNumber: String(parts.block ?? ''),
		recordId: `${parts.txHash}#${parts.suffix}`
	};
}

/**
 * The BTC bridge's three event tables → rows.
 *
 * An unmap is ONE row of `-deducted`, which is what left the balance. The miner
 * fee inside it (`deducted - sent`) and the Bitcoin transaction it paid for are
 * put in the memo, because neither can be reconstructed from the file and both
 * are wanted when the fee is claimed as a cost.
 */
export function btcRows(
	events: {
		deposits?: readonly (BtcDepositEventRow | null | undefined)[];
		transfers?: readonly (BtcTransferEventRow | null | undefined)[];
		unmaps?: readonly (BtcUnmapEventRow | null | undefined)[];
	},
	did: string
): TaxRow[] {
	const rows: TaxRow[] = [];

	for (const e of events.deposits ?? []) {
		if (!e || !sameAccount(e.recipient, did)) continue;
		rows.push(
			btcRow(did, 'IN', {
				type: 'btc_deposit',
				action: 'map',
				amount: e.amount,
				from: e.sender,
				to: e.recipient,
				ts: e.indexer_ts,
				txHash: e.indexer_tx_hash,
				block: e.indexer_block_height,
				suffix: 'btc-deposit'
			})
		);
	}

	for (const e of events.transfers ?? []) {
		if (!e) continue;
		// A transfer to oneself gets both legs, as the core ledger does.
		if (sameAccount(e.to_addr, did)) {
			rows.push(
				btcRow(did, 'IN', {
					type: 'btc_transfer',
					action: '',
					amount: e.amount,
					from: e.from_addr,
					to: e.to_addr,
					ts: e.indexer_ts,
					txHash: e.indexer_tx_hash,
					block: e.indexer_block_height,
					suffix: 'btc-in'
				})
			);
		}
		if (sameAccount(e.from_addr, did)) {
			rows.push(
				btcRow(did, 'OUT', {
					type: 'btc_transfer',
					action: '',
					amount: e.amount,
					from: e.from_addr,
					to: e.to_addr,
					ts: e.indexer_ts,
					txHash: e.indexer_tx_hash,
					block: e.indexer_block_height,
					suffix: 'btc-out'
				})
			);
		}
	}

	for (const e of events.unmaps ?? []) {
		if (!e || !sameAccount(e.from_addr, did)) continue;
		// `deducted` itself is the Amount column; these two are for the memo.
		const sent = formatBaseUnits(e.sent, BTC_DECIMALS);
		const fee = formatBaseUnits(Number(e.deducted) - Number(e.sent), BTC_DECIMALS);
		const memo =
			sent && fee
				? `sent ${sent} BTC on Bitcoin, network fee ${fee} BTC, bitcoin tx ${e.tx_id}`
				: `bitcoin tx ${e.tx_id}`;
		rows.push(
			btcRow(did, 'OUT', {
				type: 'btc_unmap',
				action: 'unmap',
				// Raw sats; btcRow does the scaling.
				amount: e.deducted,
				from: e.from_addr,
				to: e.to_addr,
				memo,
				ts: e.indexer_ts,
				txHash: e.indexer_tx_hash,
				block: e.indexer_block_height,
				suffix: 'btc-unmap'
			})
		);
	}

	return rows;
}

// ─── Hive L1 ─────────────────────────────────────────────────────────────────
//
// This is Keychain's own export, ported. Its operation set and its per-operation
// mapping are copied from hive-keychain-commons
// (src/utils/export-transactions.utils.ts) so that the Hive half of this file
// says exactly what Keychain's file would — the point being that nobody has to
// run both.
//
// One deliberate improvement: Keychain writes an unsigned amount and leaves
// direction to be inferred from `from`/`to`, which does not work for the
// operations where both sides are the account (a conversion, a power-up). Every
// movement here carries its own direction, so `Amount` can be summed.

/** `@@…` asset identifiers, for nodes that answer in the nai form. */
const NAI_ASSETS: Record<string, { symbol: string; precision: number }> = {
	'@@000000021': { symbol: 'HIVE', precision: 3 },
	'@@000000013': { symbol: 'HBD', precision: 3 },
	'@@000000037': { symbol: 'VESTS', precision: 6 }
};

/** An amount as a Hive API gives it: `"5.453 HIVE"`, or the nai object. */
export type HiveAssetValue =
	| string
	| { amount: string | number; precision: number; nai: string }
	| null
	| undefined;

/**
 * A Hive asset → its figure and its symbol, both verbatim.
 *
 * The legacy string already carries the chain's own precision ("5.453"), so it
 * is kept as written rather than parsed into a number and printed again — that
 * round trip is where a 3-decimal figure turns into 5.452999999999999.
 */
export function parseHiveAsset(value: HiveAssetValue): { amount: string; symbol: string } | null {
	if (value === null || value === undefined) return null;
	if (typeof value === 'string') {
		const m = /^(-?\d+(?:\.\d+)?)\s+([A-Z0-9.]+)$/.exec(value.trim());
		return m ? { amount: m[1], symbol: m[2] } : null;
	}
	if (typeof value === 'object' && 'nai' in value) {
		const meta = NAI_ASSETS[value.nai];
		const precision = meta?.precision ?? (Number(value.precision) || 0);
		const amount = formatBaseUnits(value.amount, precision);
		if (!amount) return null;
		return { amount, symbol: meta?.symbol ?? value.nai };
	}
	return null;
}

/** A decimal figure, signed by direction. Anything unreadable gives ''. */
export function signedDecimal(amount: string, direction: 'IN' | 'OUT' | ''): string {
	const raw = String(amount ?? '').trim();
	if (!/^-?\d+(\.\d+)?$/.test(raw)) return '';
	const magnitude = raw.replace(/^-/, '');
	return direction === 'OUT' ? `-${magnitude}` : magnitude;
}

/** One entry of `condenser_api.get_account_history`. */
export type HiveHistoryEntry = [
	number,
	{
		trx_id: string;
		block: number;
		timestamp: string;
		op: [string, Record<string, unknown>];
	}
];

/** One asset moving, as a Hive operation declares it. */
type HiveMovement = {
	value: HiveAssetValue;
	from: string;
	to: string;
	direction: 'IN' | 'OUT' | '';
	/** Overrides the operation name when one op means two things. */
	label?: string;
};

function dir(account: string, from: string, to: string): 'IN' | 'OUT' | '' {
	if (sameAccount(to, account) && !sameAccount(from, account)) return 'IN';
	if (sameAccount(from, account) && !sameAccount(to, account)) return 'OUT';
	return '';
}

/**
 * The asset movements a Hive operation performs for this account.
 *
 * Returns [] for an operation that moves nothing of ours — the history filter
 * is a bitmask over operation TYPES, so a page still contains operations where
 * we are a bystander.
 */
export function hiveMovements(
	type: string,
	op: Record<string, unknown>,
	account: string
): HiveMovement[] {
	const str = (v: unknown) => (typeof v === 'string' ? v : '');
	const asset = (v: unknown) => v as HiveAssetValue;
	switch (type) {
		case 'transfer':
		case 'fill_recurrent_transfer': {
			const from = str(op.from);
			const to = str(op.to);
			const d = dir(account, from, to);
			// A transfer to oneself is two movements that cancel, as everywhere
			// else in this file.
			if (d === '' && sameAccount(from, account)) {
				return [
					{ value: asset(op.amount), from, to, direction: 'OUT' },
					{ value: asset(op.amount), from, to, direction: 'IN' }
				];
			}
			return [{ value: asset(op.amount), from, to, direction: d }];
		}
		case 'interest':
			return [{ value: asset(op.interest), from: '', to: str(op.owner), direction: 'IN' }];
		case 'transfer_to_vesting': {
			// HIVE leaving the liquid balance to become VESTS. `to` is empty when
			// powering up one's own account.
			const from = str(op.from);
			const to = str(op.to) || from;
			return [{ value: asset(op.amount), from, to, direction: dir(account, from, to) || 'OUT' }];
		}
		case 'fill_vesting_withdraw':
			return [
				{
					value: asset(op.deposited),
					from: str(op.from_account),
					to: str(op.to_account),
					direction: dir(account, str(op.from_account), str(op.to_account)) || 'IN'
				}
			];
		case 'fill_convert_request':
			return [
				{ value: asset(op.amount_in), from: str(op.owner), to: '', direction: 'OUT' },
				{ value: asset(op.amount_out), from: '', to: str(op.owner), direction: 'IN' }
			];
		case 'fill_collateralized_convert_request':
			return [
				{ value: asset(op.amount_in), from: str(op.owner), to: '', direction: 'OUT' },
				{ value: asset(op.amount_out), from: '', to: str(op.owner), direction: 'IN' },
				{
					value: asset(op.excess_collateral),
					from: '',
					to: str(op.owner),
					direction: 'IN',
					label: 'fill_collateralized_convert_request_excess'
				}
			];
		case 'producer_reward':
			return [
				{
					value: asset(op.vesting_shares ?? op.producer_reward),
					from: '',
					to: str(op.producer),
					direction: 'IN'
				}
			];
		case 'claim_reward_balance':
			return [
				{ value: asset(op.reward_hive), from: '', to: str(op.account), direction: 'IN' },
				{ value: asset(op.reward_hbd), from: '', to: str(op.account), direction: 'IN' },
				{ value: asset(op.reward_vests), from: '', to: str(op.account), direction: 'IN' }
			];
		case 'escrow_release':
			return [
				{
					value: asset(op.hbd_amount),
					from: str(op.from),
					to: str(op.to),
					direction: dir(account, str(op.from), str(op.to))
				},
				{
					value: asset(op.hive_amount),
					from: str(op.from),
					to: str(op.to),
					direction: dir(account, str(op.from), str(op.to))
				}
			];
		case 'account_create':
		case 'account_create_with_delegation':
			return [{ value: asset(op.fee), from: str(op.creator), to: '', direction: 'OUT' }];
		case 'proposal_pay':
			return [
				{
					value: asset(op.payment),
					from: str(op.payer),
					to: str(op.receiver),
					direction: dir(account, str(op.payer), str(op.receiver))
				}
			];
		case 'proposal_fee':
			return [
				{
					value: asset(op.fee),
					from: str(op.creator),
					to: str(op.treasury),
					direction: dir(account, str(op.creator), str(op.treasury))
				}
			];
		case 'fill_order':
			return [
				{
					value: asset(op.current_pays),
					from: str(op.current_owner),
					to: str(op.open_owner),
					direction: dir(account, str(op.current_owner), str(op.open_owner))
				},
				{
					value: asset(op.open_pays),
					from: str(op.open_owner),
					to: str(op.current_owner),
					direction: dir(account, str(op.open_owner), str(op.current_owner))
				}
			];
		default:
			return [];
	}
}

/**
 * Hive L1 history entries → rows, one per asset moved.
 *
 * A movement of zero is dropped (a reward claim names all three assets whether
 * or not each is there), and so is one that does not touch this account.
 */
export function hiveRows(
	entries: readonly (HiveHistoryEntry | null | undefined)[],
	account: string
): TaxRow[] {
	const rows: TaxRow[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		if (!entry || !Array.isArray(entry)) continue;
		const [index, info] = entry;
		if (!info?.op) continue;
		const [type, payload] = info.op;
		const when = parseTs(String(info.timestamp ?? ''));
		let leg = 0;
		for (const movement of hiveMovements(type, payload ?? {}, account)) {
			const parsed = parseHiveAsset(movement.value);
			leg += 1;
			if (!parsed) continue;
			if (!movement.direction) continue;
			const amount = signedDecimal(parsed.amount, movement.direction);
			// "0.000" is how the chain writes an asset that is not part of this
			// operation; it is not a movement.
			if (!amount || /^-?0(\.0+)?$/.test(amount)) continue;
			// One history index can produce several rows; the leg makes each unique.
			const recordId = `hive:${index}:${leg}`;
			if (seen.has(recordId)) continue;
			seen.add(recordId);
			rows.push({
				dateUtc: formatUtc(when),
				dateLocal: formatLocal(when),
				network: 'Hive',
				operationType: movement.label ?? type,
				action: '',
				direction: movement.direction,
				amount,
				currency: parsed.symbol,
				asset: parsed.symbol.toLowerCase(),
				from: movement.from,
				to: movement.to,
				memo: cleanMemo(typeof payload?.memo === 'string' ? payload.memo : ''),
				account,
				transactionId: String(info.trx_id ?? ''),
				blockNumber: String(info.block ?? ''),
				recordId
			});
		}
	}
	return rows;
}

// ─── Hive Engine ─────────────────────────────────────────────────────────────

/** One row of Hive Engine's `accountHistory`. */
export type HiveEngineEvent = {
	_id?: string;
	blockNumber: number;
	transactionId: string;
	/** Unix SECONDS, not milliseconds. */
	timestamp: number;
	operation: string;
	from?: string | null;
	to?: string | null;
	symbol: string;
	/** Already a decimal figure at the token's own precision. */
	quantity: string | number;
	memo?: string | null;
	account?: string;
	authorperm?: string | null;
};

/**
 * Hive Engine history → rows.
 *
 * Every row is exported as the side chain records it, operation name and all
 * (`tokens_transfer`, `comments_curationReward`, `market_buy`…). Hive Engine
 * splits some events in two — a curation reward paid partly liquid and partly
 * staked is two rows with two amounts — and both are real credits, so both are
 * kept rather than one being guessed at as a duplicate of the other.
 *
 * Direction is read off which side the account is on; a `contract_*`
 * counterparty is Hive Engine's own name for a contract and is kept as written.
 */
export function hiveEngineRows(
	events: readonly (HiveEngineEvent | null | undefined)[],
	account: string
): TaxRow[] {
	const rows: TaxRow[] = [];
	// The history service pages by offset and hands the same event out twice at
	// some page boundaries (seen live: 8 repeats in a 41k-row year), so the id
	// decides what is already in the file.
	const seen = new Set<string>();
	for (const event of events) {
		if (!event) continue;
		const from = String(event.from ?? '');
		const to = String(event.to ?? '');
		const sides: ('IN' | 'OUT')[] = [];
		if (sameAccount(to, account)) sides.push('IN');
		if (sameAccount(from, account)) sides.push('OUT');
		if (sides.length === 0) continue;
		const seconds = Number(event.timestamp);
		const when = new Date((Number.isFinite(seconds) ? seconds : 0) * 1000);
		for (const direction of sides) {
			const amount = signedDecimal(String(event.quantity ?? ''), direction);
			if (!amount) continue;
			const recordId = `he:${event._id ?? event.transactionId}:${direction.toLowerCase()}`;
			if (seen.has(recordId)) continue;
			seen.add(recordId);
			rows.push({
				dateUtc: formatUtc(when),
				dateLocal: formatLocal(when),
				network: 'Hive Engine',
				operationType: String(event.operation ?? ''),
				// The post a comment reward was paid for: the only context these
				// rows have, and worth keeping when they run to thousands.
				action: String(event.authorperm ?? ''),
				direction,
				amount,
				currency: String(event.symbol ?? '').toUpperCase(),
				asset: String(event.symbol ?? '').toLowerCase(),
				from,
				to,
				memo: cleanMemo(event.memo ?? ''),
				account,
				transactionId: String(event.transactionId ?? ''),
				blockNumber: String(event.blockNumber ?? ''),
				recordId
			});
		}
	}
	return rows;
}

// ─── Assembly ────────────────────────────────────────────────────────────────

/** Newest first — the order the transactions page shows, and Keychain's. */
export function sortRowsNewestFirst(rows: readonly TaxRow[]): TaxRow[] {
	return [...rows].sort((a, b) => {
		if (a.dateUtc === b.dateUtc) return a.recordId.localeCompare(b.recordId);
		return a.dateUtc < b.dateUtc ? 1 : -1;
	});
}

/** Keep only rows inside [start, end]; either bound may be absent. */
export function withinRange(
	rows: readonly TaxRow[],
	start: Date | null,
	end: Date | null
): TaxRow[] {
	if (!start && !end) return [...rows];
	const startMs = start ? start.getTime() : -Infinity;
	const endMs = end ? end.getTime() : Infinity;
	return rows.filter((row) => {
		// `dateUtc` is "YYYY-MM-DD HH:mm:ss" UTC; make it parseable again.
		const ms = Date.parse(`${row.dateUtc.replace(' ', 'T')}Z`);
		if (Number.isNaN(ms)) return true;
		return ms >= startMs && ms <= endMs;
	});
}

// ─── CSV ─────────────────────────────────────────────────────────────────────

/**
 * Characters that make a spreadsheet treat a cell as a formula.
 *
 * Keychain sidesteps this by replacing `,` and `"` with a space, which also
 * mangles every memo that contains one. We quote properly (RFC 4180) and defuse
 * the formula triggers on TEXT fields only — never on `Amount`, whose rows
 * legitimately start with `-`.
 */
const FORMULA_TRIGGERS = /^[=+\-@\t\r]/;

function csvCell(value: string, guard: boolean): string {
	let v = value ?? '';
	if (guard && FORMULA_TRIGGERS.test(v)) v = `'${v}`;
	return /[",\r\n]|^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * Rows → a CSV document, CRLF-terminated as RFC 4180 (and Keychain) has it,
 * header always present so an empty range still produces a readable file.
 */
export function toCsv(rows: readonly TaxRow[]): string {
	const lines = [CSV_COLUMNS.join(',')];
	for (const row of rows) {
		lines.push(
			[
				csvCell(row.dateUtc, false),
				csvCell(row.dateLocal, false),
				csvCell(row.network, false),
				csvCell(row.operationType, true),
				csvCell(row.action, true),
				csvCell(row.direction, false),
				// Never guarded: a negative amount must stay a number.
				csvCell(row.amount, false),
				csvCell(row.currency, true),
				csvCell(row.asset, true),
				csvCell(row.from, true),
				csvCell(row.to, true),
				csvCell(row.memo, true),
				csvCell(row.account, true),
				csvCell(row.transactionId, true),
				csvCell(row.blockNumber, false),
				csvCell(row.recordId, true)
			].join(',')
		);
	}
	return lines.join('\r\n') + '\r\n';
}

/**
 * `<account>-transactions-<start>-<end>.csv`, the same shape as Keychain's
 * `<username>-transactions-<start>-<end>.csv`. The file can hold Magi, Hive and
 * Hive Engine rows, so the name says none of them. An absent start is "start",
 * meaning the beginning of the account's history.
 */
export function taxFileName(account: string, start: Date | null, end: Date | null): string {
	const safe = account.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'account';
	const from = start ? formatDay(start) : 'start';
	const to = end ? formatDay(end) : formatDay(new Date());
	return `${safe}-transactions-${from}-${to}.csv`;
}
