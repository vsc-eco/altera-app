import type { UnkCoinAmount } from '$lib/currency/CoinAmount';
import {
	updateTxsFromLocalStorage,
	type TransactionInter
} from './txStores';

export type PendingTx = {
	ops: {
		data: {
			amount: string;
			asset: string;
			from: string;
			to: string;
			type: string;
			memo?: string;
		};
		type: string;
		index: number;
	}[];
	id: string;
	timestamp: Date;
	type: string;
};

// APP-12: localStorage contents are user-controlled and may be corrupted;
// never let a raw JSON.parse throw and break the transactions UI.
function safeParseTxs(raw: string | null): TransactionInter[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		console.warn('Failed to parse local transactions; treating as empty');
		return [];
	}
}

function toPendingTransactionInter(ptx: PendingTx): TransactionInter {
	``;
	return {
		...ptx,
		isPending: true,
		anchr_height: 0,
		anchr_ts: ptx.timestamp.toISOString().slice(0, 19),
		status: 'PENDING',
		first_seen: ptx.timestamp.toISOString().slice(0, 19),
		ledger: null,
		ops: ptx.ops.map((tx) => ({ ...tx, index: 0 }))
	};
}

/**
 * Every caller saves here AFTER the wallet broadcast (sendUtils, QuickSwap,
 * StepsMachine, staking). A full storage (QuotaExceededError) or a blocked one
 * (SecurityError) must not turn a sent transaction into an error the user
 * retries, a second swap: the pending row is then only missing until the
 * indexer has the transaction.
 */
export function addLocalTransaction(tx: PendingTx) {
	try {
		const txList: TransactionInter[] = safeParseTxs(localStorage.getItem('transactions'));
		txList.push(toPendingTransactionInter(tx));
		localStorage.setItem('transactions', JSON.stringify(txList));
	} catch (e) {
		console.warn('The pending transaction could not be saved locally:', e);
		return;
	}
	updateTxsFromLocalStorage(tx.ops[0].data.from);
}

export function getLocalTransactions(): TransactionInter[] {
	const txString = localStorage.getItem('transactions');
	const jsonTxs: TransactionInter[] = safeParseTxs(txString);
	for (const tx of jsonTxs) {
		if (new Date().getTime() - new Date(tx.first_seen).getTime() > 24 * 60 * 60 * 1000) {
			removeLocalTransaction(tx.id);
		}
	}
	return jsonTxs;
}

export function removeLocalTransaction(id: string) {
	const txString = localStorage.getItem('transactions');
	if (!txString) {
		return Error('No items in local storage.');
	}
	const txList: TransactionInter[] = safeParseTxs(txString);
	const newTxList = txList.filter((element, _) => element.id !== id);
	try {
		localStorage.setItem('transactions', JSON.stringify(newTxList));
	} catch (e) {
		// Runs on every read (expired entries) and right after a save: never throw.
		console.warn('Local transactions could not be pruned:', e);
	}
}

/**
 * Wipe persisted pending transactions on logout, so a different account
 * signing in afterwards doesn't inherit the previous user's pending txs.
 * The in-memory store is reset separately by clearAllStores(); this clears
 * the global `transactions` key (account-activity data, same ownership class
 * as notifications — see cleanUpLogout).
 */
export function clearLocalTransactions() {
	localStorage.removeItem('transactions');
}
