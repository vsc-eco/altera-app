/**
 * A read that decides where funds go is taken from nodes of two operators.
 *
 * ALTERA-SINGLE-NODE-DEPOSIT-DEST-1: a deposit address read from one node let a
 * lying or hijacked node name its own. readAgreed asks every configured VSC
 * node and the built-in list through the proxy (as the witness page reads
 * pending updates, contractUpdates/loader.ts) and returns a value only when
 * nodes of at least two operators that are current (within
 * FRESHNESS_TOLERANCE.vsc blocks of the freshest) all give the same one.
 * Otherwise it returns null; a disagreement is first retried, as a rotation
 * lands on nodes a few blocks apart.
 */
import { GQL_PROXY_VSC, gqlUpstreamHeaders } from '../../client';
import { ALLOWED_ROOT_DOMAINS } from './allowlist';
import { FALLBACK_VSC_API_NODES, FALLBACK_VSC_API_NODES_TESTNET, nodesFor } from './env';
import { FRESHNESS_TOLERANCE } from './probes';
import { currentNetwork } from './select';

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

/**
 * The value the current answers agree on: nodes within FRESHNESS_TOLERANCE.vsc
 * of the freshest, of at least two operators, all giving the same value. A node
 * claiming a far-ahead height can only push the others out and leave too few
 * operators: a refusal, never its value.
 */
export function agreedValue(
	answers: NodeAnswer[]
): { value: string } | { error: string; disagree?: true } {
	if (answers.length === 0) return { error: 'no node answered' };
	const freshest = Math.max(...answers.map((a) => a.block));
	const current = answers.filter((a) => a.block >= freshest - FRESHNESS_TOLERANCE.vsc);
	if (new Set(current.map((a) => operatorOf(a.node))).size < 2)
		return { error: 'fewer than two operators answered' };
	const given = new Set(current.map((a) => a.value));
	if (given.size > 1) return { error: `nodes disagree: ${[...given].join(' / ')}`, disagree: true };
	const [value] = given;
	return value === null ? { error: 'the nodes have none' } : { value };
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
		const settled = await Promise.allSettled(
			nodes.map((node) => readFrom(node, query, variables, pick))
		);
		const answers = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
		const agreed = agreedValue(answers);
		if ('value' in agreed) return agreed.value;
		last = agreed.error;
		if (!agreed.disagree) break; // only a rotation in flight is worth a retry
	}
	console.error(`${label} not confirmed: ${last}`);
	return null;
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
