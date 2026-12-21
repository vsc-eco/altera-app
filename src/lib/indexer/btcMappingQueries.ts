import { BTC_MAPPING_CONTRACT_ID } from '$lib/constants';
import { fetchAllEventRows, hasuraQuery, hasuraQueryRaw } from './query';

// Common indexer fields present on every BTC mapping event row.
interface BtcMappingEventBase {
	indexer_ts: string;
	indexer_contract_id: string;
	indexer_tx_hash: string;
	indexer_block_height: number;
}

// btc_mapping_deposit_events — emitted on `map` (BTC → VSC deposit)
export interface BtcDepositEvent extends BtcMappingEventBase {
	amount: string; // satoshis
	recipient: string; // recipient VSC DID
	sender: string; // sender BTC address
	/** Set by markSwapRoutedDeposits: the deposit was a swap, so this BTC never
	 *  stayed on the recipient's Magi balance. */
	swapRouted?: boolean;
}

// btc_mapping_unmap_events — emitted on `unmap` (VSC → BTC withdrawal)
export interface BtcUnmapEvent extends BtcMappingEventBase {
	deducted: string; // satoshis deducted from the sender's VSC account (total cost)
	sent: string; // satoshis actually sent to the BTC address (deducted minus bridge fee)
	from_addr: string; // sender VSC DID
	to_addr: string | null; // recipient BTC address — null on older unmap rows
	tx_id: string; // Bitcoin transaction ID (once broadcast)
}

// btc_mapping_transfer_events — emitted on `transfer` / `transferFrom` (VSC → VSC).
// NOTE: unlike the deposit table (sender/recipient), this table names its parties
// `from_addr` / `to_addr` (same as the unmap table). Using sender/recipient here made
// every query fail with "field not found", which isSchemaError() swallowed → the lookup
// silently returned null and transfer rows never enriched in the UI.
export interface BtcTransferEvent extends BtcMappingEventBase {
	amount: string; // satoshis
	from_addr: string; // sender VSC DID
	to_addr: string; // recipient VSC DID
}

/**
 * Mark the deposits that were swaps.
 *
 * A Bitcoin deposit with a swap instruction is indexed as a deposit to the swap's
 * recipient: the mapping contract writes the same map log for both kinds
 * (btc-mapping-contract mapping.go, `createMapLog(from, metadata.Recipient, ...)`).
 * The recipient's BTC balance never rises, though. The contract credits ITSELF and
 * the router pulls exactly that amount out of the contract's own balance in the
 * same transaction, so a transfer from the contract's address with the deposit's
 * amount and transaction hash is the tell. Each such transfer marks one deposit.
 *
 * Checked 2026-12-19 on mainnet: with the marked deposits left out, the replayed
 * balance of all 108 accounts that ever held mapped BTC equals the contract's
 * `a-<did>` state key (4 accounts were off before, by the swapped amounts).
 * Every map transaction so far has carried one deposit (61 of 61). If one ever
 * carries two deposits of the same amount for different accounts, one of them a
 * swap, this per-account read cannot tell which one was the swap.
 */
export async function markSwapRoutedDeposits<
	T extends { indexer_tx_hash: string; amount: number | string }
>(deposits: T[]): Promise<(T & { swapRouted: boolean })[]> {
	const hashes = [...new Set(deposits.map((d) => d.indexer_tx_hash).filter(Boolean))];
	const pulled = new Map<string, number[]>();
	for (let i = 0; i < hashes.length; i += 50) {
		const rows = await fetchAllEventRows<{ indexer_tx_hash: string; amount: number | string }>(
			'btc_mapping_transfer_events',
			'indexer_tx_hash amount',
			{
				indexer_contract_id: { _eq: BTC_MAPPING_CONTRACT_ID },
				from_addr: { _eq: `contract:${BTC_MAPPING_CONTRACT_ID}` },
				indexer_tx_hash: { _in: hashes.slice(i, i + 50) }
			}
		);
		for (const r of rows) {
			const list = pulled.get(r.indexer_tx_hash) ?? [];
			list.push(Number(r.amount));
			pulled.set(r.indexer_tx_hash, list);
		}
	}
	return deposits.map((d) => {
		const list = pulled.get(d.indexer_tx_hash);
		const at = list ? list.indexOf(Number(d.amount)) : -1;
		if (at >= 0) list!.splice(at, 1);
		return { ...d, swapRouted: at >= 0 };
	});
}

/**
 * Returns true when Hasura errors indicate a schema-level issue (missing table or column)
 * rather than a runtime failure. These are expected when the indexer build doesn't yet
 * expose a particular table and should not be logged as errors.
 */
function isSchemaError(errors: Array<{ message: string }>): boolean {
	return errors.some(
		(e) =>
			/field ['"]?\w+['"]? not found in type/i.test(e.message) ||
			/no such field/i.test(e.message) ||
			/column .* does not exist/i.test(e.message) ||
			/relation .* does not exist/i.test(e.message)
	);
}

/** Fetch a deposit (map) event by VSC transaction hash. */
export async function fetchBtcDepositEvent(txHash: string): Promise<BtcDepositEvent | null> {
	const query = `
		query BtcDepositEvent($txHash: String!) {
			btc_mapping_deposit_events(where: { indexer_tx_hash: { _eq: $txHash } }, limit: 1) {
				indexer_ts
				indexer_contract_id
				indexer_tx_hash
				indexer_block_height
				amount
				recipient
				sender
			}
		}
	`;
	const { data, errors } = await hasuraQueryRaw(query, { txHash });
	if (errors && !isSchemaError(errors)) {
		console.error('Hasura query error:', errors);
	}
	const rows = data?.btc_mapping_deposit_events as BtcDepositEvent[] | undefined;
	return rows?.[0] ?? null;
}

/** Fetch an unmap (withdrawal) event by VSC transaction hash. */
export async function fetchBtcUnmapEvent(txHash: string): Promise<BtcUnmapEvent | null> {
	const buildQuery = (includeToAddr: boolean) => `
		query BtcUnmapEvent($txHash: String!) {
			btc_mapping_unmap_events(where: { indexer_tx_hash: { _eq: $txHash } }, limit: 1) {
				indexer_ts
				indexer_contract_id
				indexer_tx_hash
				indexer_block_height
				deducted
				sent
				from_addr
				${includeToAddr ? 'to_addr' : ''}
				tx_id
			}
		}
	`;
	type UnmapResult = { btc_mapping_unmap_events: BtcUnmapEvent[] };

	let result = await hasuraQueryRaw<UnmapResult>(buildQuery(true), { txHash });

	// Some indexer schemas don't expose to_addr — retry without it.
	if (result.errors?.some((e) => /to_addr/.test(e.message))) {
		result = await hasuraQueryRaw<UnmapResult>(buildQuery(false), { txHash });
	}

	// Schema errors (table/column not present in this indexer build) → return null silently.
	// Only log genuinely unexpected errors (non-schema failures).
	if (result.errors && !isSchemaError(result.errors)) {
		console.error('Hasura query error:', result.errors);
	}
	return result.data?.btc_mapping_unmap_events?.[0] ?? null;
}

/** Fetch a transfer event by VSC transaction hash. */
export async function fetchBtcTransferEvent(txHash: string): Promise<BtcTransferEvent | null> {
	const query = `
		query BtcTransferEvent($txHash: String!) {
			btc_mapping_transfer_events(where: { indexer_tx_hash: { _eq: $txHash } }, limit: 1) {
				indexer_ts
				indexer_contract_id
				indexer_tx_hash
				indexer_block_height
				amount
				from_addr
				to_addr
			}
		}
	`;
	const { data, errors } = await hasuraQueryRaw(query, { txHash });
	// Schema errors → indexer doesn't have this table yet; return null silently.
	if (errors && !isSchemaError(errors)) {
		console.error('Hasura query error:', errors);
	}
	const rows = data?.btc_mapping_transfer_events as BtcTransferEvent[] | undefined;
	return rows?.[0] ?? null;
}

export type BtcMappingAction = 'map' | 'unmap' | 'transfer' | 'transferFrom';

export type BtcMappingEventResult =
	| { action: 'map'; event: BtcDepositEvent }
	| { action: 'unmap'; event: BtcUnmapEvent }
	| { action: 'transfer' | 'transferFrom'; event: BtcTransferEvent }
	| null;

/**
 * Fetch deposit events for a recipient, newest first, with cursor-based pagination by block height.
 * Pass `beforeHeight` to fetch events older than a given block height (for scroll-extend).
 * Omit it to fetch the newest `limit` events (for initial load / periodic refresh).
 */
export async function fetchBtcDepositsByRecipient(
	recipient: string,
	limit: number,
	beforeHeight?: number
): Promise<BtcDepositEvent[]> {
	// bigint-safe sentinel for "no upper bound" — block heights won't approach this.
	const heightCursor = beforeHeight ?? Number.MAX_SAFE_INTEGER;
	const query = `
		query BtcDepositsByRecipient($recipient: String!, $limit: Int!, $beforeHeight: bigint!) {
			btc_mapping_deposit_events(
				where: {
					recipient: { _eq: $recipient }
					indexer_block_height: { _lt: $beforeHeight }
				}
				order_by: { indexer_block_height: desc }
				limit: $limit
			) {
				indexer_ts
				indexer_contract_id
				indexer_tx_hash
				indexer_block_height
				amount
				recipient
				sender
			}
		}
	`;
	const data = await hasuraQuery(query, { recipient, limit, beforeHeight: heightCursor });
	const events = (data?.btc_mapping_deposit_events as BtcDepositEvent[] | undefined) ?? [];
	try {
		return await markSwapRoutedDeposits(events);
	} catch (err) {
		// Labelling only: the rows still list, just without the swap label.
		console.error('Failed to check which BTC deposits were swaps', err);
		return events;
	}
}

/**
 * Fetch the indexer event for a BTC mapping contract call.
 * Dispatches to the correct table based on the action type.
 */
export async function fetchBtcMappingEvent(
	txHash: string,
	action: BtcMappingAction
): Promise<BtcMappingEventResult> {
	if (action === 'map') {
		const event = await fetchBtcDepositEvent(txHash);
		return event ? { action: 'map', event } : null;
	} else if (action === 'unmap') {
		const event = await fetchBtcUnmapEvent(txHash);
		return event ? { action: 'unmap', event } : null;
	} else {
		const event = await fetchBtcTransferEvent(txHash);
		return event ? { action, event } : null;
	}
}
