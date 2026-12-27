import { Client, type ClientOptions } from '@hiveio/dhive';
import { browser } from '$app/environment';
import { resolveNodeUrl, orderedNodeUrls } from '$lib/nodeSelection/select';

export const keyHiveApiList = 'hive-api';
export const keyHiveApiAllowBackups = 'hive-api-allow-backup';
export const keyHiveNetworkId = 'hive-network-id';

// localStorage access that never throws at module-evaluation time — some
// environments (jsdom Vitest client project) expose a localStorage global
// without a callable getItem. Mirrors client.ts's lsGet.
function lsGet(key: string): string | null {
	try {
		return globalThis.localStorage?.getItem?.(key) ?? null;
	} catch {
		return null;
	}
}

// export const DEFAULT_HIVE_APIS = [
// 	'https://api.hive.blog',
// 	'https://api.hivekings.com',
// 	'https://anyx.io',
// 	'https://api.openhive.network'
// ];

/** Exported but unused in the app; `resolveNodeUrl` is network-aware, so this
 *  no longer names a mainnet node on a testnet session. */
export const DEFAULT_HIVE_APIS = [(browser && lsGet(keyHiveApiList)) || resolveNodeUrl('hive')];

const urls: string[] = (() => {
	// resolveNodeUrl degrades to the configured primary without localStorage,
	// so this is correct on the server too.
	const primary = resolveNodeUrl('hive');
	const allowBackupStr = browser && lsGet(keyHiveApiAllowBackups);
	const allowBackups = allowBackupStr ? allowBackupStr === 'true' : true;
	if (!allowBackups) return [primary];
	return orderedNodeUrls('hive');
})();

const opts: ClientOptions = {
	chainId: (browser && lsGet(keyHiveNetworkId)) || undefined
};

export const DHive = new Client(urls, opts);

/** How long one Hive node gets to say whether an account exists. The check
 *  answers as soon as the nodes still open cannot change it, so a node that
 *  never answers holds nothing up once two agree; this limit only ends a hang
 *  of them all, as dhive's own 60 s did on main. A slow connection is waited
 *  for (mainnet 25.12: every node took 12 to 15 s during a network stall, and
 *  5 s refused every Hive name meanwhile). */
export const HIVE_ACCOUNT_TIMEOUT_MS = 60_000;

/**
 * get_accounts is asked of every listed Hive node at once (DHive's failover
 * asks one, and that one node decided whether a payout account exists). Plain
 * fetches, each bounded: dhive's timeout never aborts a request in flight, so a
 * node that hangs or does not resolve would hold the check. `answers`: per node
 * that answered, whether it has the account. Resolves once every node is done,
 * or earlier when `decided(answers, open, asked)` says the nodes still open
 * cannot change the outcome.
 */
export function hiveAccountAnswers(
	name: string,
	decided: (answers: boolean[], open: number, asked: number) => boolean = () => false
): Promise<{ asked: number; answers: boolean[] }> {
	const nodes = [...new Set(urls)];
	const answers: boolean[] = [];
	let open = nodes.length;
	return new Promise((resolve) => {
		const finish = () => resolve({ asked: nodes.length, answers: [...answers] });
		if (open === 0) return finish();
		for (const node of nodes) {
			fetch(node, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					jsonrpc: '2.0',
					method: 'condenser_api.get_accounts',
					params: [[name]],
					id: 1
				}),
				signal: AbortSignal.timeout(HIVE_ACCOUNT_TIMEOUT_MS)
			})
				.then((r) => r.json())
				.then((j: { result?: unknown }) => {
					if (Array.isArray(j?.result)) answers.push(j.result.length > 0);
				})
				.catch(() => {})
				.finally(() => {
					open--;
					if (open === 0 || decided(answers, open, nodes.length)) finish();
				});
		}
	});
}

