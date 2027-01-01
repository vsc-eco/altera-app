import { writable, derived, get, type Writable } from 'svelte/store';
import {
	type GetTransactions$result,
	GetTransactionsStore,
	GetLedgerTxsStore,
	GetTransactionsByIdsStore
} from '$houdini';
import { getLocalTransactions, removeLocalTransaction } from '$lib/stores/localStorageTxs';
import { blockSync } from '../../routes/(authed)/transactions/getDateFromBlockHeight';
import moment from 'moment';
import { authStore } from '$lib/auth/store';
import { clearLastPaidCache } from '$lib/sendswap/utils/sendUtils';
import { type BtcDepositEvent, fetchBtcDepositsByRecipient } from '$lib/indexer/btcMappingQueries';
import { type TokenTransferEvent, fetchTokenTransfersFor } from '$lib/indexer/tokenTransferQueries';
import { type EvmDepositEvent, fetchEvmDepositsByRecipient } from '$lib/indexer/evmMappingQueries';
import { queryOnce } from '$lib/queryOnce';
import { ledgerRecordTxIds } from '$lib/ledgerRecords';
import {
	clearCrosschainRows,
	crosschainStore,
	type CrosschainRow
} from '$lib/stores/crosschainStore';
import { clearEthPayouts } from '$lib/stores/ethPayoutStore';

type MagiTransaction = NonNullable<GetTransactions$result['findTransaction']>[number];

export interface TransactionInter extends MagiTransaction {
	isPending: boolean;
}

export type TransactionOpType = NonNullable<NonNullable<TransactionInter['ops']>[number]>;

// formats the title of an operation by capitalizing the first letters of each word and
// any occurances of the sequence substring, "hbd" by default
export function formatOpType(type: string, sequence: string = 'hbd') {
	// First, capitalize the first letter
	let result = type.charAt(0).toUpperCase() + type.slice(1);

	// Then capitalize all occurrences of the sequence (case-insensitive search)
	const regex = new RegExp(sequence, 'gi');
	result = result.replace(regex, sequence.toUpperCase());

	return result.replace('_', ' ');
}

export function toTransactionInter(txs: MagiTransaction[]): TransactionInter[] {
	return txs.map((tx) => ({ ...tx, isPending: false }));
}

/**
 * Write a list store only when its CONTENT changed.
 *
 * `set` wakes every subscriber whether or not anything moved, and
 * `allTransactionsStore` then hands the table a fresh array of fresh objects.
 * The rows are keyed, so they are not rebuilt, but every row component re-runs
 * on new props and re-reads what it needs. Polled every couple of seconds that
 * reads as a table reloading on its own, with nothing new in it.
 *
 * `signature` must cover everything the page renders FROM the store rather
 * than fetches itself — an id alone would freeze a pending row as pending.
 */
function setIfChanged<T>(store: Writable<T[]>, next: T[], signature: (v: T) => string): void {
	const current = get(store);
	if (
		current.length === next.length &&
		current.every((v, i) => signature(v) === signature(next[i]))
	) {
		return;
	}
	store.set(next);
}

/** Id and status: a confirmation has to reach the table, a re-fetch of the
 *  same confirmed transaction must not. */
const txSignature = (tx: TransactionInter) => `${tx.id}:${tx.status}`;

export type TxListItem =
	| { kind: 'vsc'; tx: TransactionInter }
	| { kind: 'btc-deposit'; event: BtcDepositEvent }
	| { kind: 'evm-deposit'; event: EvmDepositEvent }
	/** A deposit or swap paid from Ethereum, with where it is right now. It is
	 *  its own kind because for most of its life there is no Magi transaction
	 *  to be a row of: that is the half-hour this feature exists to cover. */
	| { kind: 'crosschain'; row: CrosschainRow };

/**
 * The list key for any item, whatever kind it is.
 *
 * Every kind is NAMESPACED, deposits included. A BTC deposit row is named by
 * `indexer_tx_hash`, and that is the map call's own Magi transaction id — so
 * the bare key was the same string as the `vsc` row for that very transaction,
 * which the ledger query now finds (fetchLedgerTxs). Two items, one key, and
 * Svelte aborts the render with `each_key_duplicate`: the transactions page
 * came up blank on mainnet the moment a BTC deposit landed in both sources
 * (osaswap.com, 2027-01-01). `allTransactionsStore` drops the duplicate row
 * below; the prefix is what keeps any future overlap from taking the page down
 * with it.
 */
export function txItemKey(item: TxListItem): string {
	if (item.kind === 'vsc') return item.tx.id;
	if (item.kind === 'crosschain') return `cc:${item.row.key}`;
	return `${item.kind}:${depositRowKey(item.event)}`;
}

/** A list key for an indexer deposit row: one Magi map call credits one L1
 *  deposit, named by its Ethereum block and tx index on the EVM side. */
export function depositRowKey(event: {
	indexer_tx_hash: string;
	l1_block?: number;
	l1_tx_index?: number;
}): string {
	return event.l1_block != null
		? `${event.indexer_tx_hash}:${event.l1_block}:${event.l1_tx_index ?? 0}`
		: event.indexer_tx_hash;
}

/** When an item happened, whatever kind it is — the one sort key the merged
 *  list has. */
export function itemTimestampMs(item: TxListItem): number {
	if (item.kind === 'vsc') return new Date(getTimestamp(item.tx)).getTime();
	if (item.kind === 'crosschain') return item.row.timestampMs;
	const ts = item.event.indexer_ts;
	return new Date(ts.endsWith('Z') ? ts : ts + 'Z').getTime();
}

export const magiTxsStore = writable<TransactionInter[]>([]);
/**
 * Transactions this account did not sign but was credited (or debited) by, found
 * through their ledger entry: an EVM/BTC bridge swap settled by the bridge
 * operator, or any contract that pays the user. `magiTxsStore` cannot hold them
 * — it is the `byAccount` (signer) page, and its length is the server offset for
 * "load more", so mixing other rows into it would make paging skip signer txs.
 * Kept separate for the same reason btcDepositStore is, and merged in
 * `allTransactionsStore`, which deduplicates by transaction id.
 */
export const ledgerTxsStore = writable<TransactionInter[]>([]);
export const localTxsStore = writable<TransactionInter[]>([]);
export const btcDepositStore = writable<BtcDepositEvent[]>([]);

/**
 * The custom token transfers this account sent or received.
 *
 * Kept beside the other indexer stores for the same reason, and turned into
 * ordinary transactions in `allTransactionsStore` rather than into a kind of
 * their own: a token transfer IS a contract call, so if it is shaped like the
 * call the node reports, the table renders it and the filter matches it with
 * no special case anywhere.
 */
export const tokenTransferStore = writable<TokenTransferEvent[]>([]);

/**
 * Token transfer events as the transactions they were, one per transaction.
 *
 * Grouped by transaction and NOT one transaction per event: mainnet carries
 * batch transfers — a single tx hash with 88 transfer events on 2026-12-27 —
 * and the table renders a row per op, so a batch belongs in one transaction as
 * many ops. One synthetic transaction per event would share an id with its
 * siblings and `deduplicate` would keep only the first, losing the rest.
 *
 * Each op is built in the exact shape `findTransaction` returns for a token
 * transfer — `call` / `contract_id` / `action` / JSON `payload` — so
 * `customTokenOpAsTransfer` turns it into a transfer row and `filters.ts`
 * matches it by contract, both unchanged. `required_auths[0]` is what those
 * read as the sender; a mint has none, and shows no sender, which is what a
 * mint is. One transaction has one signer, so the group's first `from` speaks
 * for all of its ops.
 */
function tokenTransfersAsTxs(events: TokenTransferEvent[]): TransactionInter[] {
	const byTx = new Map<string, TokenTransferEvent[]>();
	for (const event of events) {
		const group = byTx.get(event.indexer_tx_hash);
		if (group) group.push(event);
		else byTx.set(event.indexer_tx_hash, [event]);
	}
	return Array.from(byTx.entries()).map(([txHash, group]) => {
		const first = group[0];
		return {
			id: txHash,
			anchr_height: first.indexer_block_height,
			anchr_ts: first.indexer_ts,
			first_seen: first.indexer_ts,
			status: 'CONFIRMED',
			isPending: false,
			type: 'call',
			required_auths: first.from ? [first.from] : [],
			ledger: [],
			ops: group.map((event, index) => ({
				index,
				type: 'call',
				data: {
					contract_id: event.indexer_contract_id,
					action: 'transfer',
					payload: JSON.stringify({ to: event.to, amount: event.amount })
				}
			}))
		} as unknown as TransactionInter;
	});
}
/** ETH/USDC deposits the EVM bridge credited to this account (indexer). */
export const evmDepositStore = writable<EvmDepositEvent[]>([]);

/**
 * The account whose rows the shared stores above currently hold.
 *
 * The stores are app-wide: the dashboard embed, the transactions page and the
 * Transfer page's recent-contacts lookup all read them, and each assumes they
 * hold the signed-in account. The transactions page can now show ANY account,
 * so every writer first points the stores at its own account
 * (`useStoresFor`), and a response that lands after the stores moved on is
 * dropped rather than merged into another account's list.
 */
let storesDid: string | null = null;

/** Point the shared stores at `did`, emptying them if they hold another account. */
export function useStoresFor(did: string) {
	if (storesDid === did) return;
	clearAllStores();
	storesDid = did;
}

function getAlteraID(tx: TransactionInter) {
	if (tx.isPending) return tx.id;
	if (!tx.ops) return null;
	let altera_id = null;
	for (const op of tx.ops) {
		if (!op) continue;
		if (op.data.memo) {
			const params: URLSearchParams = new URLSearchParams(op.data.memo);
			altera_id = params.get('altera_id');
			if (altera_id) {
				return altera_id;
			}
		}
	}
	return null;
}

export function getTimestamp(tx: TransactionInter): string {
	const timestamp = tx.anchr_ts ?? tx.first_seen;
	if (timestamp.endsWith('Z')) {
		return timestamp;
	}
	return timestamp + 'Z';
}

// This depends on magi txs occuring earlier in the array
// because its [...$magiTxsStore, ...$localTxsStore]
function deduplicate(txs: TransactionInter[]) {
	const noAlteraID: TransactionInter[] = [];
	const byAlteraID: Record<string, TransactionInter> = {};

	// console.log("deduplicate, txs=", txs);
	let removedAnyPending = false;
	const acc = new Map<string, TransactionInter>();
	txs.forEach((tx) => {
		if (acc.has(tx.id)) {
			if (tx.isPending) {
				removeLocalTransaction(tx.id);
				removedAnyPending = true;
			}
		} else {
			acc.set(tx.id, tx);
		}
	});

	if (removedAnyPending) {
		const did = storesDid ?? get(authStore).value?.did;
		if (did) updateTxsFromLocalStorage(did);
	}
	return [...acc.values()];

	// for (const tx of txs) {
	// 	// all pending transactions will have an altera ID
	// 	const alteraId = getAlteraID(tx);
	// 	if (!alteraId) {
	// 		noAlteraID.push(tx);
	// 		continue;
	// 	}
	// 	// removes pending transactions more than a day old
	// 	if (
	// 		tx.isPending &&
	// 		new Date().getTime() - new Date(getTimestamp(tx)).getTime() > 24 * 60 * 60 * 1000
	// 	) {
	// 		removeLocalTransaction(alteraId);
	// 		continue;
	// 	}
	// 	// removes if there is a tx with the same altera id, or deduplicates based on regular id
	// 	if (
	// 		byAlteraID[alteraId] ||
	// 		(tx.isPending && noAlteraID.some((tempTx) => tempTx.id === tx.id))
	// 	) {
	// 		removeLocalTransaction(alteraId);
	// 		localTxsStore.update((currentLocalTxs) => {
	// 			return currentLocalTxs.filter((tx) => tx.id !== alteraId);
	// 		});
	// 		if (tx.isPending) {
	// 			continue;
	// 		}
	// 	}
	// 	byAlteraID[alteraId] = tx;
	// }

	// // console.log("deduplicate, return val=", [...Object.values(byAlteraID), ...Object.values(noAlteraID)]);

	// return [...Object.values(byAlteraID), ...Object.values(noAlteraID)];
}

// Create a derived store that combines and sorts transactions
export const allTransactionsStore = derived(
	[
		magiTxsStore,
		ledgerTxsStore,
		localTxsStore,
		btcDepositStore,
		evmDepositStore,
		tokenTransferStore,
		crosschainStore
	],
	([
		$magiTxsStore,
		$ledgerTxsStore,
		$localTxsStore,
		$btcDepositStore,
		$evmDepositStore,
		$tokenTransferStore,
		$crosschainStore
	]) => {
		// Signer rows first, so a transaction this account BOTH signed and was
		// credited by keeps the copy the paginated query returned (deduplicate
		// keeps the first of each id) and the ledger copy is dropped.
		// Token transfers go in LAST: `deduplicate` keeps the first of each id,
		// so a transfer this account signed keeps the node's own copy and only
		// the ones it could not see — the transfers it RECEIVED — come from the
		// indexer.
		const vscTxs = deduplicate([
			...$magiTxsStore,
			...$ledgerTxsStore,
			...$localTxsStore,
			...tokenTransfersAsTxs($tokenTransferStore)
		]);
		// One deposit, one row. An indexer deposit row is named by
		// `indexer_tx_hash`, which IS the bridge's `map` transaction — so the
		// ledger query finds that same deposit a second time and hydrates it as
		// a `vsc` item. The indexer row is the one that knows the L1 side (the
		// amount in BTC/ETH, the L1 block); the node's copy of a BTC map is a
		// bare contract call with no amount on it at all. So the deposit row
		// stays and the transaction steps aside, as a finished crosschain row
		// steps aside for the transaction below.
		//
		// A swap-routed EVM deposit is untouched by this: it has no indexer row
		// (fetchEvmDepositsByRecipient drops `swapped` rows), so its bridge-swap
		// transaction is the only row it ever had.
		const depositTxIds = new Set([
			...$btcDepositStore.map((e) => e.indexer_tx_hash),
			...$evmDepositStore.map((e) => e.indexer_tx_hash)
		]);
		const vscItems: TxListItem[] = vscTxs
			.filter((tx) => !depositTxIds.has(tx.id))
			.map((tx) => ({
				kind: 'vsc',
				tx
			}));
		const btcItems: TxListItem[] = $btcDepositStore.map((event) => ({
			kind: 'btc-deposit',
			event
		}));
		const evmItems: TxListItem[] = $evmDepositStore.map((event) => ({
			kind: 'evm-deposit',
			event
		}));
		// A finished cross-chain deposit whose Magi transaction is ALREADY in
		// the list is the same event twice. The node's own row knows more (every
		// leg, every ledger entry), so it wins and the status row steps aside —
		// it has done its job, which was to cover the time before that row
		// existed.
		// Deposit rows count as known too: the transaction they stand for is in
		// the list in one form or the other, so a status row for it has done
		// its job either way.
		const knownTxIds = new Set([...vscTxs.map((tx) => tx.id), ...depositTxIds]);
		const crosschainItems: TxListItem[] = $crosschainStore
			.filter((row) => !(row.mapTxId && knownTxIds.has(row.mapTxId)))
			.map((row) => ({ kind: 'crosschain', row }));

		return [...vscItems, ...btcItems, ...evmItems, ...crosschainItems].sort((a, b) => {
			return itemTimestampMs(b) - itemTimestampMs(a);
		});
	}
);

/**
 * Fetch BTC deposit events for the given DID within a VSC block height range and merge them
 * into btcDepositStore (deduplicating by indexer_tx_hash).
 */
export async function fetchBtcDeposits(
	did: string,
	type: 'set' | 'update' | 'extend',
	limit = 20
): Promise<void> {
	if (!did) return;
	useStoresFor(did);
	try {
		let beforeHeight: number | undefined;
		if (type === 'extend') {
			const current = get(btcDepositStore);
			if (current.length === 0) return;
			beforeHeight = Math.min(...current.map((e) => e.indexer_block_height));
		}
		const events = await fetchBtcDepositsByRecipient(did, limit, beforeHeight);
		if (storesDid !== did) return; // the stores moved to another account meanwhile
		const key = (e: BtcDepositEvent) => e.indexer_tx_hash;
		if (type === 'set') {
			setIfChanged(btcDepositStore, events, key);
			return;
		}
		if (events.length === 0) return;
		const byHash = new Map(get(btcDepositStore).map((e) => [e.indexer_tx_hash, e]));
		for (const e of events) byHash.set(e.indexer_tx_hash, e);
		setIfChanged(btcDepositStore, Array.from(byHash.values()), key);
	} catch (e) {
		console.error('Failed to fetch BTC deposits', e);
	}
}

/**
 * Fetch the ETH/USDC deposits the EVM bridge credited to this DID and merge
 * them into evmDepositStore, as fetchBtcDeposits does for BTC. Nothing until
 * the indexer has the EVM bridge's mapping (the query then returns []).
 */
/**
 * The token transfers for this DID, into `tokenTransferStore`. Mirrors
 * `fetchBtcDeposits`, including its guard against a reply arriving after the
 * stores have moved to another account.
 */
export async function fetchTokenTransfers(
	did: string,
	type: 'set' | 'update' | 'extend',
	limit = 20
): Promise<void> {
	if (!did) return;
	useStoresFor(did);
	try {
		let beforeId: number | undefined;
		if (type === 'extend') {
			const current = get(tokenTransferStore);
			if (current.length === 0) return;
			beforeId = Math.min(...current.map((e) => e.indexer_id));
		}
		const events = await fetchTokenTransfersFor(did, limit, beforeId);
		if (storesDid !== did) return;
		// Keyed on the EVENT id, not the transaction's: one transaction can
		// carry many transfers, and keeping one per transaction would drop the
		// rest of a batch.
		const key = (e: TokenTransferEvent) => String(e.indexer_id);
		if (type === 'set') {
			setIfChanged(tokenTransferStore, events, key);
			return;
		}
		if (events.length === 0) return;
		const byId = new Map(get(tokenTransferStore).map((e) => [e.indexer_id, e]));
		for (const e of events) byId.set(e.indexer_id, e);
		setIfChanged(tokenTransferStore, Array.from(byId.values()), key);
	} catch (e) {
		console.error('Failed to fetch token transfers', e);
	}
}

export async function fetchEvmDeposits(
	did: string,
	type: 'set' | 'update' | 'extend',
	limit = 20
): Promise<void> {
	if (!did) return;
	useStoresFor(did);
	try {
		let beforeHeight: number | undefined;
		if (type === 'extend') {
			const current = get(evmDepositStore);
			if (current.length === 0) return;
			beforeHeight = Math.min(...current.map((e) => e.indexer_block_height));
		}
		const events = await fetchEvmDepositsByRecipient(did, limit, beforeHeight);
		if (storesDid !== did) return;
		if (type === 'set') {
			setIfChanged(evmDepositStore, events, depositRowKey);
			return;
		}
		if (events.length === 0) return;
		const byKey = new Map(get(evmDepositStore).map((e) => [depositRowKey(e), e]));
		for (const e of events) byKey.set(depositRowKey(e), e);
		setIfChanged(evmDepositStore, Array.from(byKey.values()), depositRowKey);
	} catch (e) {
		console.error('Failed to fetch EVM deposits', e);
	}
}

/**
 * Fetch the transactions that credited or debited this account's ledger without
 * it signing them, and merge them into `ledgerTxsStore`.
 *
 * Two steps, because no single mainnet-served filter does it (GetLedgerTxs.gql
 * has the why): find the ledger records, then hydrate the transactions they
 * belong to. Transactions already in the signer page are skipped, so the second
 * query only asks for rows the list does not have.
 *
 * `limit` is the number of TRANSACTIONS wanted; the ledger query asks for more
 * records than that, since one transaction can own several of this account's
 * legs (a Hive-funded swap debits HIVE and credits HBD in one).
 */
export async function fetchLedgerTxs(
	did: string,
	type: 'set' | 'update' | 'extend',
	limit = 12
): Promise<void> {
	if (!did) return;
	useStoresFor(did);
	try {
		let toBlock: number | undefined;
		if (type === 'extend') {
			const current = get(ledgerTxsStore);
			if (current.length === 0) return;
			toBlock = Math.min(...current.map((tx) => tx.anchr_height)) - 1;
			if (toBlock < 0) return;
		}
		const records = await queryOnce(new GetLedgerTxsStore(), {
			variables: { did, limit: limit * 4, toBlock },
			policy: 'NetworkOnly'
		});
		if (storesDid !== did) return; // the stores moved to another account meanwhile
		const ids = ledgerRecordTxIds(
			records.data?.findLedgerTXs ?? [],
			limit,
			new Set(get(magiTxsStore).map((tx) => tx.id))
		);
		if (ids.length === 0) {
			if (type === 'set') setIfChanged(ledgerTxsStore, [], txSignature);
			return;
		}
		// A poll that turns up no id we do not already hold has nothing to
		// hydrate, and hydrating is this page's second round trip per tick.
		// Row status does not depend on it: an unconfirmed row watches itself
		// (checkOpStatus).
		if (type === 'update') {
			const held = new Set(get(ledgerTxsStore).map((tx) => tx.id));
			if (ids.every((id) => held.has(id))) return;
		}
		const hydrated = await queryOnce(new GetTransactionsByIdsStore(), {
			variables: { ids },
			policy: 'NetworkOnly'
		});
		if (storesDid !== did) return;
		const txs = toTransactionInter(hydrated.data?.findTransaction ?? []);
		if (type === 'set') {
			setIfChanged(ledgerTxsStore, txs, txSignature);
			return;
		}
		if (txs.length === 0) return;
		const byId = new Map(get(ledgerTxsStore).map((tx) => [tx.id, tx]));
		for (const tx of txs) byId.set(tx.id, tx);
		setIfChanged(ledgerTxsStore, Array.from(byId.values()), txSignature);
	} catch (e) {
		if ((e as Error)?.name !== 'AbortError') {
			console.error('Failed to fetch ledger-credited transactions', e);
		}
	}
}

export function updateTxsFromLocalStorage(did: string) {
	const txs = getLocalTransactions();
	let hasThisAcc = [];
	for (const tx of txs) {
		if (!tx.ops) continue;
		let approved = false;
		for (const op of tx.ops) {
			if (op?.data.from === did) {
				approved = true;
			}
		}
		if (approved) {
			hasThisAcc.push(tx);
		}
	}
	// don't update store unless different
	if (hasThisAcc.length > 0) {
		let identical = true;
		const currentIds = new Set(get(localTxsStore).map((tx) => tx.id));
		hasThisAcc.forEach((entry) => {
			if (!currentIds.has(entry.id)) identical = false;
		});
		if (!identical) localTxsStore.set(hasThisAcc);
	} else if (get(localTxsStore).length > 0) {
		localTxsStore.set([]);
	}
}

export function clearAllStores() {
	magiTxsStore.set([]);
	ledgerTxsStore.set([]);
	localTxsStore.set([]);
	btcDepositStore.set([]);
	tokenTransferStore.set([]);
	evmDepositStore.set([]);
	clearCrosschainRows();
	clearEthPayouts();
	storesDid = null;
}

/**
 * Optional server-side filter variables threaded into GetTransactions.
 * Used by the transactions page's filter bar so paginated fetches return
 * mostly-matching rows; display filtering is still client-side (see
 * routes/(authed)/transactions/filters.ts for the rationale).
 */
export type TxServerFilters = {
	byType?: string[];
	byLedgerToFrom?: string;
};

// load txs from store
// set: sets the store to the txs loaded
// update: loads new txs, adds any that aren't in local store to the front
// extend: loads older txs than last in store, adds to the back
export async function fetchTxs(
	did: string,
	type: 'set' | 'update' | 'extend',
	setLoading?: (val: boolean) => void,
	limit = 12,
	serverFilters?: TxServerFilters
) {
	useStoresFor(did);
	if (type !== 'update') {
		if (setLoading) setLoading(true);
	}
	const success = await queryOnce(new GetTransactionsStore(), {
		variables: {
			limit: limit,
			did,
			offset: type === 'extend' ? get(magiTxsStore).length : undefined,
			byType: serverFilters?.byType
			// byLedgerToFrom omitted: mainnet nodes don't define it yet (see GetTransactions.gql)
		},
		policy: 'NetworkOnly'
	})
		.then((post) => {
			// The stores moved to another account while this was in flight
			// (e.g. a poll from the account the page just switched away from).
			if (storesDid !== did) {
				if (setLoading) setLoading(false);
				return false;
			}
			if (!post.data?.findTransaction) {
				if (type === 'set') {
					magiTxsStore.set([]);
				}
				if (setLoading) setLoading(false);
				return true;
			}
			const fetchedTxs = toTransactionInter(post.data.findTransaction);
			if (fetchedTxs.length > 0) clearLastPaidCache();
			switch (type) {
				case 'set':
					setIfChanged(magiTxsStore, fetchedTxs, txSignature);
					break;
				case 'extend':
					magiTxsStore.update((currentTxs) => currentTxs.concat(fetchedTxs));
					break;
				default: {
					// also case for update, since this is most robust
					const currentTxs = get(magiTxsStore);
					const prevUpdate = fetchedTxs.findIndex((v) => v.id === currentTxs[0]?.id);
					// A transaction still inside the fetched window may have
					// CHANGED — pending to confirmed — so the fetched copy
					// replaces the held one rather than the other way round.
					const fresh = new Map(fetchedTxs.map((tx) => [tx.id, tx]));
					const next =
						// More new transactions than one page: take the page.
						prevUpdate === -1
							? fetchedTxs
							: [
									...fetchedTxs.slice(0, prevUpdate),
									...currentTxs.map((tx) => fresh.get(tx.id) ?? tx)
								];
					// `setIfChanged` is what keeps the table still: this runs
					// every poll and almost always finds the same list.
					setIfChanged(magiTxsStore, next, txSignature);
				}
			}
			if (fetchedTxs.length > 0) {
				blockSync.set({
					height: fetchedTxs[0].anchr_height,
					time: moment(getTimestamp(fetchedTxs[0]))
				});
			}
			if (setLoading) setLoading(false);
			return true;
		})
		.catch((e) => {
			if (e.name !== 'AbortError') {
				console.error(e);
			}
			return false;
		});
	if (storesDid === did) updateTxsFromLocalStorage(did);
	return success;
}

export async function waitForExtend(
	did: string,
	limit = 12,
	serverFilters?: TxServerFilters
): Promise<boolean> {
	await fetchTxs(did, 'extend', undefined, limit, serverFilters);
	return true;
}
