/**
 * Reading back what the Magi chain did with a transaction.
 *
 * A Hive broadcast succeeding says only that the L1 op was accepted. The Magi
 * node processes it afterwards and can REFUSE it — `status: FAILED` with a
 * written reason in `error` — and nothing in the app used to look. A refused
 * `consensus_unstake` therefore reported "Transaction broadcasted
 * successfully!", the stake stayed put, and the refusal (which is genuinely
 * actionable: it names what to do and, once armed, the exact release block)
 * was visible nowhere, the block explorer included.
 *
 * `byId` takes the L1 transaction id, which is what aioha hands back.
 */

import { GQL_PROXY_VSC, gqlUpstreamHeaders, currentGqlUrl } from '../../client';

export type L2Status = 'CONFIRMED' | 'FAILED' | 'PENDING' | 'INCLUDED' | 'UNCONFIRMED';

export type L2Result =
	| { state: 'confirmed'; status: string }
	| { state: 'failed'; status: string; error: string }
	/** Still unprocessed when we stopped waiting. Not a failure: Magi anchors
	 *  L1 ops a block or two behind, and a slow node is not a refusal.
	 *  `unseenAt`: the node does not know the transaction at all, and has read
	 *  Hive up to this block. */
	| { state: 'pending'; unseenAt?: number }
	/** The lookup itself did not work. Distinct from `pending` so the UI can
	 *  say "couldn't check" rather than "still waiting". */
	| { state: 'unknown'; reason: string };

const QUERY = `
	query L2TxResult($id: String!) {
		findTransaction(filterOptions: { byId: $id }) {
			id
			status
			error
		}
		localNodeInfo {
			last_processed_block
		}
	}
`;

type Row = { id: string; status: string | null; error: string | null };

async function readOnce(txId: string): Promise<{ row?: Row; block?: number } | 'error'> {
	try {
		const res = await fetch(GQL_PROXY_VSC, {
			method: 'POST',
			headers: gqlUpstreamHeaders(currentGqlUrl),
			body: JSON.stringify({ query: QUERY, variables: { id: txId } })
		});
		if (!res.ok) return 'error';
		const json = await res.json();
		if (json.errors?.length) return 'error';
		const rows = (json.data?.findTransaction ?? []) as Row[];
		// One answer from one node: another can be further on, or behind.
		const block = Number(json.data?.localNodeInfo?.last_processed_block) || undefined;
		return { row: rows[0], block };
	} catch {
		return 'error';
	}
}

/**
 * A status the node will not change its mind about. `INCLUDED` is none: the node
 * writes it when it reads the call from Hive, before carrying it out, and the call
 * can still fail.
 */
function isSettled(status: string | null): boolean {
	const s = (status ?? '').toUpperCase();
	return s === 'CONFIRMED' || s === 'FAILED';
}

/**
 * Poll until `txId` settles, or `timeoutMs` passes.
 *
 * Polling (rather than one read after a fixed sleep) because the delay before
 * a Magi node has processed an L1 op is not fixed: it depends on the anchor
 * cadence and on how far behind the node the user picked happens to be.
 */
export async function awaitL2Result(
	txId: string,
	{
		timeoutMs = 90_000,
		intervalMs = 3_000,
		signal
	}: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {}
): Promise<L2Result> {
	const deadline = Date.now() + timeoutMs;
	let sawError = false;
	for (;;) {
		if (signal?.aborted) return { state: 'pending' };
		const read = await readOnce(txId);
		const { row, block } = read === 'error' ? {} : read;
		if (read === 'error') {
			sawError = true;
		} else if (row && isSettled(row.status)) {
			const status = (row.status ?? '').toUpperCase();
			if (status === 'FAILED') {
				return {
					state: 'failed',
					status,
					// Verbatim. The node's wording is the useful part — it names
					// the remedy and, once the halt is armed, the release block.
					error: row.error?.trim() || 'The Magi chain refused this transaction.'
				};
			}
			return { state: 'confirmed', status };
		}
		if (Date.now() + intervalMs >= deadline) {
			return sawError
				? { state: 'unknown', reason: "Couldn't reach the Magi node to check the result." }
				: { state: 'pending', ...(!row && block && { unseenAt: block }) };
		}
		await new Promise((r) => setTimeout(r, intervalMs));
	}
}
