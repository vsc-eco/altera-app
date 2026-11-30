/**
 * Pending contract updates loader.
 *
 * Reads `findPendingContractUpdates` (go-vsc-node PR #210) with a plain
 * fetch rather than Houdini: not every configured node carries the field in
 * its advertised schema, and Houdini codegen validates against one schema at
 * build time, so a node that is a version behind would fail the build.
 *
 * Behavior:
 *   - happy path: returns { source: 'live', updates }
 *   - no node serves the field / every node errors: { source: 'mock' } in
 *     dev, { source: 'unavailable' } in prod — never fabricated rows
 *   - every node answers but none has rows: { source: 'live', updates: [] }
 *
 * If we migrate to a real Houdini store later (for caching, pagination,
 * subscriptions), the per-node fetch below is what gets replaced.
 */
import { CONTRACT_REGISTRY, MOCK_PENDING_UPDATES } from './mockData';
import type { ContractUpdateView, PendingContractUpdate } from './types';
import { GQL_PROXY_VSC, gqlUpstreamHeaders } from '../../../client';
import { orderedNodeUrls } from '$lib/nodeSelection/select';

// Every configured VSC node is asked, not just the auto-selected one —
// all through the same-origin /api/gql proxy the rest of the app uses, with
// each node passed via x-gql-upstream. Direct browser fetches to the nodes
// can be blocked by their CORS policy; the proxy sidesteps that for prod,
// testnet and dev alike.
//
// Why all of them: a node that is still indexing answers this query happily
// with *no rows* rather than an error, so a single-node read silently shows
// "no pending updates" whenever the latency ranking lands on the node that is
// behind. Observed 2026-11-30 — vsc.techcoderx.com returned null while
// magi.milohpr.com and api.okinoko.io both listed five queued updates.
// An empty answer is therefore not trustworthy on its own: the resolver
// returns a nil slice (→ JSON `null`) for "nothing queued" AND for "nothing
// indexed yet", so null and [] are indistinguishable and neither can veto a
// node that does have rows.

/**
 * No-filter query. PR #210's `filterOptions` accepts `byId`, but the
 * witness page wants every pending update; we let the registry decide
 * which ones get the friendly label.
 */
const QUERY = `
  query FindPendingContractUpdates {
    findPendingContractUpdates(filterOptions: {}) {
      id
      code
      proposer
      owner
      creation_height
      activation_height
      activation_ts
    }
  }
`;

/**
 * Diagnostic logging for the live-verification phase (testnet window
 * catching). Logs the upstream node, raw wire payloads and the
 * mock-fallback reason so a failed live test is debuggable from the
 * browser console alone. Downgrade to console.debug (or strip) once
 * the live path is verified on prod.
 */
const LOG_TAG = '[contract-updates]';

export type LoadResult =
	| { source: 'live'; updates: ContractUpdateView[] }
	/** Dev-only: mock fixtures (error fallback, or forced via ?mock=1). */
	| { source: 'mock'; updates: ContractUpdateView[]; reason: string }
	/** Prod: backend doesn't serve the field (or transport failed) — the UI
	 *  shows the plain empty state, never fake data. */
	| { source: 'unavailable'; updates: ContractUpdateView[]; reason: string };

/** Dev-only escape hatch to SEE entries without a live pending update:
 *  open /witness-assistant?mock=1 (or set localStorage
 *  'contract-updates-mock' = '1'). Ignored in production builds. */
function mockForced(): boolean {
	if (!import.meta.env.DEV) return false;
	try {
		if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('mock'))
			return true;
		return globalThis.localStorage?.getItem?.('contract-updates-mock') === '1';
	} catch {
		return false;
	}
}

/** Join a raw on-chain update with our curated client-side metadata. */
function enrich(u: PendingContractUpdate): ContractUpdateView {
	return { ...u, metadata: CONTRACT_REGISTRY[u.id] };
}

/**
 * Resolve on-chain names for contracts that aren't in the curated
 * registry, via findContract(byId). Best-effort: a failed lookup just
 * leaves chainName undefined and the UI falls back to the short id.
 * Pending updates are one-per-contract and rare, so per-id queries are
 * fine (no batch filter exists on FindContractFilter).
 */
async function resolveChainNames(updates: ContractUpdateView[], node: string): Promise<void> {
	const unnamed = updates.filter((u) => !u.metadata);
	await Promise.all(
		unnamed.map(async (u) => {
			try {
				// Same node that served the list: another one may not have
				// indexed the contract yet, which is how we got here.
				const res = await fetch(GQL_PROXY_VSC, {
					method: 'POST',
					headers: gqlUpstreamHeaders(node),
					body: JSON.stringify({
						query: `query { findContract(filterOptions: {byId: ${JSON.stringify(u.id)}}) { id name } }`
					})
				});
				const json = (await res.json().catch(() => null)) as null | {
					data?: { findContract?: { id: string; name?: string | null }[] | null };
				};
				const name = json?.data?.findContract?.[0]?.name;
				if (name) {
					u.chainName = name;
					console.debug(`${LOG_TAG} resolved on-chain name for ${u.id}: ${name}`);
				}
			} catch {
				/* best-effort */
			}
		})
	);
}

function mockFallback(reason: string): LoadResult {
	// Mock fixtures are a development aid — production users must never see
	// fake contract updates. On prod a failed/unsupported fetch renders the
	// plain empty state instead.
	if (import.meta.env.DEV) {
		return { source: 'mock', updates: MOCK_PENDING_UPDATES.map(enrich), reason };
	}
	return { source: 'unavailable', updates: [], reason };
}

/** One node's answer: the rows it served, or why it couldn't serve any. */
type NodeAnswer =
	| { ok: true; node: string; updates: PendingContractUpdate[] }
	| { ok: false; node: string; reason: string };

/** Ask a single node. Never throws; a nil/absent list counts as zero rows. */
async function queryNode(node: string): Promise<NodeAnswer> {
	try {
		const res = await fetch(GQL_PROXY_VSC, {
			method: 'POST',
			headers: gqlUpstreamHeaders(node),
			body: JSON.stringify({ query: QUERY })
		});
		// Don't bail on a non-2xx status alone: this upstream returns GraphQL
		// validation failures as HTTP 422 with the errors in the JSON body —
		// read the body first so the failure reason carries the actual
		// GraphQL message ("Cannot query field …") instead of a bare status.
		const json = (await res.json().catch(() => null)) as null | {
			data?: { findPendingContractUpdates?: PendingContractUpdate[] | null };
			errors?: { message: string }[];
		};
		if (json === null) {
			return { ok: false, node, reason: `HTTP ${res.status} from VSC GraphQL` };
		}
		if (!res.ok && !json.errors?.length) {
			// Non-2xx without a GraphQL error payload (gateway 5xx, proxy 4xx):
			// genuine transport failure, not a schema rejection.
			return { ok: false, node, reason: `HTTP ${res.status} from VSC GraphQL` };
		}
		if (json.errors?.length) {
			return { ok: false, node, reason: json.errors[0].message };
		}
		// `null` here is the resolver's nil slice, not an error — see the note
		// at the top of this file. Treated exactly like [].
		return { ok: true, node, updates: json.data?.findPendingContractUpdates ?? [] };
	} catch (e) {
		return { ok: false, node, reason: e instanceof Error ? e.message : String(e) };
	}
}

/**
 * Fetch pending updates. Never throws — failure surfaces as
 * `source: 'mock'` with a diagnostic `reason` string the UI can show
 * in a tooltip.
 *
 * Every configured VSC node is queried in parallel and the highest-ranked one
 * that actually returned rows wins. Answers are not merged: one node's view is
 * internally consistent, whereas stitching two together could duplicate an
 * update a lagging node reports at a stale height.
 */
export async function loadPendingUpdates(): Promise<LoadResult> {
	if (mockForced()) {
		return {
			source: 'mock',
			updates: MOCK_PENDING_UPDATES.map(enrich),
			reason: 'forced via ?mock=1'
		};
	}
	// Ranked best-first; resolveNodeUrl's pick (or the user's manual override)
	// leads, the rest follow as the fallback that single-node reads lacked.
	const nodes = orderedNodeUrls('vsc');
	console.debug(`${LOG_TAG} fetching via ${GQL_PROXY_VSC} → upstreams ${nodes.join(', ')}`);
	const answers = await Promise.all(nodes.map(queryNode));

	for (const a of answers) {
		if (!a.ok) console.warn(`${LOG_TAG} ${a.node} failed: ${a.reason}`);
	}

	const served = answers.find((a): a is Extract<NodeAnswer, { ok: true }> => a.ok);
	const withRows = answers.find(
		(a): a is Extract<NodeAnswer, { ok: true }> => a.ok && a.updates.length > 0
	);

	if (!withRows) {
		if (!served) {
			// No node could answer at all — transport or schema failure.
			const reason = answers.find((a) => !a.ok)?.reason ?? 'no VSC node configured';
			console.warn(`${LOG_TAG} no node served the field — falling back to mock: ${reason}`);
			return mockFallback(reason);
		}
		console.debug(`${LOG_TAG} live response, no pending updates on any node`);
		return { source: 'live', updates: [] };
	}

	if (withRows.node !== served?.node) {
		// The ranked-first node answered but had nothing; a later one had rows.
		// Worth a line: it means the preferred node is behind on indexing.
		console.info(
			`${LOG_TAG} ${served?.node} reported none; using ${withRows.node} (${withRows.updates.length} pending)`
		);
	}
	console.debug(
		`${LOG_TAG} live response from ${withRows.node}, ${withRows.updates.length} pending update(s):`,
		withRows.updates
	);
	const updates = withRows.updates.map(enrich);
	await resolveChainNames(updates, withRows.node);
	return { source: 'live', updates };
}

/** Look up a single update by contract id. Same fallback behavior. */
export async function loadUpdateById(id: string): Promise<ContractUpdateView | undefined> {
	const result = await loadPendingUpdates();
	return result.updates.find((u) => u.id === id);
}
