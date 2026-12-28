/**
 * Which rows of the transaction list still owe money on Ethereum.
 *
 * Read off the transactions the page already has, so finding them costs no
 * query: a swap that settles on Ethereum and a withdrawal through the bridge
 * are both ops of the account's own Magi transactions
 * ([[altera-crosschain-status]], outbound half).
 */
import { outboundTargetOf, type OutboundTarget } from '$lib/magiTransactions/eth/ethPayout';
import { getTimestamp, type TxListItem } from '$lib/stores/txStores';

/** Every outbound Ethereum payout among these rows. */
export function outboundTargetsFrom(items: readonly TxListItem[]): OutboundTarget[] {
	const out: OutboundTarget[] = [];
	for (const item of items) {
		if (item.kind !== 'vsc') continue;
		const tx = item.tx;
		const at = Date.parse(getTimestamp(tx));
		if (!Number.isFinite(at)) continue;
		for (const op of tx.ops ?? []) {
			if (!op) continue;
			const target = outboundTargetOf(tx, op, at);
			if (target) out.push(target);
		}
	}
	return out;
}
