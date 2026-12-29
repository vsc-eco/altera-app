/**
 * A read that decides where funds go is taken from nodes of two operators.
 *
 * ALTERA-SINGLE-NODE-DEPOSIT-DEST-1: a deposit address read from one node let a
 * lying or hijacked node name its own. readAgreed asks every configured VSC
 * node and the built-in list through the proxy (as the witness page reads
 * pending updates, contractUpdates/loader.ts) and returns a value only when
 * nodes of at least two operators that are current all give the same one.
 * Otherwise it returns null; a disagreement is first retried, as a rotation
 * lands on nodes a few blocks apart.
 *
 * "Current" is bounded by the Hive head, never by a node's own claim: a
 * Magi node's height is the Hive block it processed, so a node above the Hive
 * head reports a wrong height, or the Hive nodes are behind. Such a height no
 * longer sets "freshest". Below the head a lag every node shares
 * still counts (agreedValue). With no Hive head readable, every answer counts.
 */
import { GQL_PROXY_VSC, gqlUpstreamHeaders } from '../../client';
import { ALLOWED_ROOT_DOMAINS } from './allowlist';
import { FALLBACK_VSC_API_NODES, FALLBACK_VSC_API_NODES_TESTNET, nodesFor } from './env';
import { FRESHNESS_TOLERANCE } from './probes';
import { currentNetwork } from './select';

/** How far a node's height may be above the Hive head read (Hive nodes and the
 *  moment of the two reads a block or two apart). */
export const HIVE_HEAD_MARGIN = 3;

/** Retries (about 8 s in all) and the per-node timeout; tests shorten them. */
export const agreedReadTiming = { attempts: 3, gapMs: 4000, timeoutMs: 8000 };

/** One node's answer: its height and the value it gives (null: it has none). */
export type NodeAnswer = { node: string; block: number; value: string | null };

/** The operator behind a node URL: the allowlisted root domain it is under
 *  (api.okinoko.io and api-testnet.okinoko.io are one operator). The proxy
 *  forwards only to those (allowlist.ts). */
export function operatorOf(node: string): string {
	const host = new URL(node).hostname.toLowerCase();
	return ALLOWED_ROOT_DOMAINS.find((root) => host === root || host.endsWith('.' + root)) ?? host;
}

const TOO_FEW = 'fewer than two operators answered';
type Agreement = { value: string } | { error: string; disagree?: true };

/** Nodes of at least two operators, all giving the same value. */
function agreement(current: NodeAnswer[]): Agreement {
	if (new Set(current.map((a) => operatorOf(a.node))).size < 2) return { error: TOO_FEW };
	const given = new Set(current.map((a) => a.value));
	if (given.size > 1) return { error: `nodes disagree: ${[...given].join(' / ')}`, disagree: true };
	const [value] = given;
	return value === null ? { error: 'the nodes have none' } : { value };
}

/**
 * The value the current answers agree on: nodes of at least two operators, all
 * giving the same value. Current = no more than FRESHNESS_TOLERANCE.vsc below
 * the Hive head or below the freshest answer at or under it, whichever is
 * lower. No height a node reports can raise that floor, so a
 * current node always counts.
 * - A lag every Magi node shares does not refuse: on mainnet 25.12 all three
 *   stood 10 blocks behind the Hive head at once, and measured against the
 *   head alone a shared stall of 21 blocks refused every BTC address and ETH
 *   vault, where main's rule (against the freshest node) still answered.
 * - An answer more than HIVE_HEAD_MARGIN above the head is first left out:
 *   one node with a wrong height then cannot refuse what two others agree
 *   on. When the answers under it are too few to agree, it counts too: no Magi
 *   node can be ahead of Hive, so either the Hive nodes are behind (stuck, and
 *   good answers sit above their head) or its height is wrong, and then a
 *   current node disagrees and no value is used. Two operators that agree are
 *   enough when no other node answers.
 * With no Hive head (`hiveHead` null) every answer counts, so any node that
 * disagrees refuses.
 */
export function agreedValue(answers: NodeAnswer[], hiveHead: number | null): Agreement {
	if (answers.length === 0) return { error: 'no node answered' };
	if (hiveHead === null) return agreement(answers);
	const capped = answers.filter((a) => a.block <= hiveHead + HIVE_HEAD_MARGIN);
	const freshest = capped.length > 0 ? Math.max(...capped.map((a) => a.block)) : hiveHead;
	const floor = Math.min(hiveHead, freshest) - FRESHNESS_TOLERANCE.vsc;
	const underHead = agreement(capped.filter((a) => a.block >= floor));
	if (!('error' in underHead) || underHead.error !== TOO_FEW || capped.length === answers.length)
		return underHead;
	return agreement(answers.filter((a) => a.block >= floor));
}

/** The VSC nodes asked: the configured ones and the built-in list, so two
 *  operators can answer even when the deployment lists fewer. */
export function agreementNodes(): string[] {
	const net = currentNetwork();
	const builtIn = net === 'vsc-testnet' ? FALLBACK_VSC_API_NODES_TESTNET : FALLBACK_VSC_API_NODES;
	return [...new Set([...nodesFor('vsc', net), ...builtIn].map((n) => n.replace(/\/+$/, '')))];
}

/**
 * Runs `query` (which must select localNodeInfo { last_processed_block }) on
 * every node and returns the value two current operators agree on, or null.
 * `pick` turns a node's data into its value (null: none) and throws when the
 * node gave no usable answer.
 */
export async function readAgreed<T>(
	label: string,
	query: string,
	variables: Record<string, unknown>,
	pick: (data: T) => string | null
): Promise<string | null> {
	const nodes = agreementNodes();
	let last = '';
	for (let attempt = 0; attempt < agreedReadTiming.attempts; attempt++) {
		if (attempt > 0) await new Promise((r) => setTimeout(r, agreedReadTiming.gapMs));
		const [head, settled] = await Promise.all([
			hiveHeadBlock(),
			Promise.allSettled(nodes.map((node) => readFrom(node, query, variables, pick)))
		]);
		const answers = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
		const agreed = agreedValue(answers, head);
		if ('value' in agreed) return agreed.value;
		last = agreed.error;
		if (!agreed.disagree) break; // only a rotation in flight is worth a retry
	}
	console.error(`${label} not confirmed: ${last}`);
	return null;
}

/**
 * The Hive head block: what a majority of the listed Hive nodes report within
 * HIVE_HEAD_MARGIN of each other (the lower median of those answers). A
 * majority holds at least one correct node, so the head is within the margin of
 * the true one and no current node is pushed out. Null when no majority agrees
 * (none answered, too few did, or they are split): readAgreed then counts every
 * Magi node, so one that disagrees refuses.
 *
 * The lower median of whatever answered could be set by half of them: with 4
 * answers, 2 nodes reporting a far-low head made every current Magi node look
 * ahead of it.
 * Settles as soon as such a majority has answered, never waiting for a node
 * that hangs or does not resolve (one took 2.6 to 5.5 s to fail in Chrome).
 */
export function hiveHeadBlock(): Promise<number | null> {
	const nodes = nodesFor('hive', currentNetwork());
	const need = Math.floor(nodes.length / 2) + 1;
	const heads: number[] = [];
	let open = nodes.length;
	return new Promise((resolve) => {
		/** The lower median of `need` answers within the margin of each other. */
		const agreedHead = (): number | null => {
			const sorted = [...heads].sort((a, b) => a - b);
			for (let i = 0; i + need <= sorted.length; i++) {
				if (sorted[i + need - 1] - sorted[i] <= HIVE_HEAD_MARGIN)
					return sorted[i + Math.floor((need - 1) / 2)];
			}
			return null;
		};
		if (open === 0) return resolve(null);
		for (const node of nodes) {
			readHiveHead(node)
				.then(
					(head) => {
						heads.push(head);
					},
					() => {}
				)
				.finally(() => {
					open--;
					const head = agreedHead();
					if (head !== null || open === 0) resolve(head);
				});
		}
	});
}

async function readHiveHead(node: string): Promise<number> {
	const res = await fetch(node, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			jsonrpc: '2.0',
			method: 'condenser_api.get_dynamic_global_properties',
			params: [],
			id: 1
		}),
		signal: AbortSignal.timeout(agreedReadTiming.timeoutMs)
	});
	const json = (await res.json()) as { result?: { head_block_number?: unknown } };
	const head = Number(json?.result?.head_block_number);
	if (!Number.isSafeInteger(head) || head <= 0) throw new Error(`${node}: no head block`);
	return head;
}

async function readFrom<T>(
	node: string,
	query: string,
	variables: Record<string, unknown>,
	pick: (data: T) => string | null
): Promise<NodeAnswer> {
	const res = await fetch(GQL_PROXY_VSC, {
		method: 'POST',
		headers: gqlUpstreamHeaders(node),
		body: JSON.stringify({ query, variables }),
		signal: AbortSignal.timeout(agreedReadTiming.timeoutMs)
	});
	const json = (await res.json()) as {
		data?: T & { localNodeInfo?: { last_processed_block?: number } };
	};
	const block = json?.data?.localNodeInfo?.last_processed_block;
	if (block == null || !json.data) throw new Error(`${node}: no answer`);
	return { node, block: Number(block), value: pick(json.data) };
}
