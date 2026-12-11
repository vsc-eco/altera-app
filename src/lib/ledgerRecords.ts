/**
 * Reading `findLedgerTXs` records.
 *
 * Shared by the transactions page (lib/stores/txStores.ts) and the notification
 * feed (lib/Topbar/notificationFeedSources.ts). Both need the same thing from a
 * ledger record — the transaction it belongs to — because neither can ask the
 * node for "transactions that touched my ledger": `findTransaction`'s
 * `byLedgerToFrom` is not defined on mainnet nodes, while
 * `findLedgerTXs.byToFrom` is. It lives in its own module so the feed does not
 * have to import the transactions-page stores.
 */

/** The fields of a ledger record this module reads. */
export type LedgerRecordRef = { id: string; tx_id: string };

/**
 * The transaction that produced a ledger record, or null for a shape we don't
 * know (better than guessing at a prefix).
 *
 * `tx_id` is set on a Hive-anchored record and EMPTY on a contract output's —
 * which is exactly the case this path exists for, since a bridge swap settles
 * inside a contract output. There the record's own id carries it:
 * `<tx id>:<op index>#out` for a credit, `<tx id>#in` for a debit. The op index
 * is absent on op 0, and the transaction id itself is a CID or a Hive tx id,
 * neither of which contains '#'.
 */
export function ledgerRecordTxId(record: LedgerRecordRef | null | undefined): string | null {
	// The schema says `[LedgerRecord!]`, so a node never sends a null element —
	// but Houdini reads results back out of its cache, and a record it holds
	// only part of the selection for comes back as null. One null element used
	// to throw here and lose the whole page.
	if (!record) return null;
	if (record.tx_id) return record.tx_id;
	const match = /^(.+?)(?::\d+)?#(?:in|out)$/.exec(record.id);
	return match ? match[1] : null;
}

/**
 * The transactions behind a page of ledger records, newest first, without
 * duplicates and without any id in `exclude` (the rows the caller already has).
 * Stops at `max` transactions, since one transaction can own several of this
 * account's legs.
 */
export function ledgerRecordTxIds(
	records: readonly (LedgerRecordRef | null | undefined)[],
	max: number,
	exclude: ReadonlySet<string> = new Set()
): string[] {
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const record of records) {
		const id = ledgerRecordTxId(record);
		if (!id || seen.has(id) || exclude.has(id)) continue;
		seen.add(id);
		ids.push(id);
		if (ids.length >= max) break;
	}
	return ids;
}
