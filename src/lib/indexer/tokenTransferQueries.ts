import { hasuraQueryRaw } from './query';

/**
 * A row of `magi_token_transfer_events`: one custom token's own `transfer` or
 * `transferFrom`, as the indexer saw it.
 *
 * Why the transactions page needs this at all: a token transfer writes NO
 * ledger entry — the contract moves its own state — and `findTransaction`
 * matches the transaction's SIGNER. So for the account on the receiving end a
 * transfer appears in neither of the page's two sources, and a reader who was
 * sent a token saw nothing at all. diyhub's 5 3SP (2026-12-18) was the case
 * that found this.
 */
export interface TokenTransferEvent {
	/** The indexer's own row id: unique per EVENT, where the tx hash is not —
	 *  one transaction can carry a whole batch of transfers. */
	indexer_id: number;
	indexer_ts: string;
	indexer_contract_id: string;
	indexer_tx_hash: string;
	indexer_block_height: number;
	/** Smallest units of the token's own decimals. */
	amount: string;
	/** The sender's DID. Empty on a mint, which has nobody to debit. */
	from: string;
	to: string;
}

/**
 * "No upper bound" for the first page.
 *
 * `indexer_id` is a Postgres `int4`, so `Number.MAX_SAFE_INTEGER` is REJECTED
 * by Hasura outright ("lies outside the bounds… integer overflow") and the
 * first page fails — the sentinel the height-paged queries use does not carry
 * over. int4's own maximum is a true upper bound: no row can exceed it.
 */
const NO_CURSOR = 2_147_483_647;

/** The table is not there: an indexer that does not carry the token events.
 *  Not an error to report on every poll. */
function isSchemaError(errors: Array<{ message: string }>): boolean {
	return errors.some(
		(e) =>
			/field ['"]?\w+['"]? not found in type/i.test(e.message) ||
			/no such field/i.test(e.message) ||
			/column .* does not exist/i.test(e.message) ||
			/relation .* does not exist/i.test(e.message)
	);
}

/**
 * The token transfers this DID sent or received, newest first.
 *
 * `beforeId` pages backwards. The cursor is the indexer's row id and not the
 * block height the BTC and EVM deposit queries page on, because a batch puts
 * dozens of transfers in ONE block: a height cursor would either skip the rest
 * of that block or repeat all of it. `indexer_id` rises with block order
 * (verified against mainnet) and is unique, so it pages a batch exactly.
 */
export async function fetchTokenTransfersFor(
	did: string,
	limit: number,
	beforeId?: number
): Promise<TokenTransferEvent[]> {
	const cursor = beforeId ?? NO_CURSOR;
	const query = `
		query TokenTransfersFor($did: String!, $limit: Int!, $beforeId: Int!) {
			magi_token_transfer_events(
				where: {
					_or: [{ to: { _eq: $did } }, { from: { _eq: $did } }]
					indexer_id: { _lt: $beforeId }
				}
				order_by: { indexer_id: desc }
				limit: $limit
			) {
				indexer_id
				indexer_ts
				indexer_contract_id
				indexer_tx_hash
				indexer_block_height
				amount
				from
				to
			}
		}
	`;
	const { data, errors } = await hasuraQueryRaw<{
		magi_token_transfer_events?: TokenTransferEvent[];
	}>(query, { did, limit, beforeId: cursor });
	if (errors) {
		// An indexer without the token tables is not a fault to report on every
		// poll — the account simply has no token history to show there.
		if (!isSchemaError(errors)) console.error('Hasura query error:', errors);
		return [];
	}
	return data?.magi_token_transfer_events ?? [];
}
