/** Contract calls that are tried on the node before the wallet is asked. */
import { KeyTypes, type Aioha } from '@aioha/aioha';
import type { Operation } from '@hiveio/dhive';
import { SimulateContractCallsStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import type { Auth } from '$lib/auth/store';
import { MAX_RC_LIMIT, RC_ASIDE } from '$lib/calc';
import { vscNetworkId } from '../../client';
import { inTime } from './inTime';
import { enoughHiveRoom, enoughRc, nodeIsCurrent } from './needs';
import { refusedBefore } from './problem';

export type Call = { contract: string; action: string; payload: string };

/** What a dry run may use. It costs nothing. */
const PROBE_RC = 100_000;

export function callOp(me: string, c: Call, rc: number, active: boolean): Operation {
	return [
		'custom_json',
		{
			required_auths: active ? [me] : [],
			required_posting_auths: active ? [] : [me],
			id: 'vsc.call',
			json: JSON.stringify({
				net_id: vscNetworkId,
				caller: `hive:${me}`,
				contract_id: c.contract,
				action: c.action,
				payload: c.payload,
				rc_limit: rc,
				intents: []
			})
		}
	];
}

/** Runs the calls on the node without sending them: the RC each needs, and what the account has. */
export async function tryOut(did: string, calls: Call[], active: boolean) {
	const auth = { [active ? 'required_auths' : 'required_posting_auths']: [did] };
	const answer = queryOnce(new SimulateContractCallsStore(), {
		variables: {
			input: {
				tx_id: 'call-check',
				...auth,
				calls: calls.map((c) => ({
					contract_id: c.contract,
					action: c.action,
					payload: c.payload,
					rc_limit: PROBE_RC
				}))
			},
			account: did
		} as never,
		policy: 'NetworkOnly'
	});
	const res = await inTime(answer, 'The Magi node', 30_000);
	const tried = res.data?.simulateContractCalls ?? [];
	// The node stops at the first call it refuses: those behind it have no answer.
	if (!tried.length || (tried.length < calls.length && tried[tried.length - 1].success))
		throw new Error('The Magi node did not answer. Trying again.');
	const out = calls.map(
		(_, i) => tried[i] ?? { success: false, err_msg: 'not tried', err: '', rc_used: 0 }
	);
	return {
		used: out.map((r) => Number(r.rc_used)),
		need: out.map((r) => Math.ceil(Number(r.rc_used) * 1.3) + 1),
		refused: out.map((r) => (r.success ? '' : r.err_msg || r.err || 'refused')),
		have: Number(res.data?.getAccountRC?.amount ?? 0),
		block: Number(res.data?.localNodeInfo?.last_processed_block ?? 0)
	};
}

/** RC on top of what a call needs, when the account has them. */
const SPARE_RC = 1500;

/**
 * What each call may use. What others sign in the same moment changes what a call costs
 * (a request while our machines answer the last one: 137 or 909 RC). The node charges what
 * a call uses and not its limit, but one that runs out of its limit is charged all of it
 * and fails. Not for calls that take HBD: there the node holds back the limit's worth.
 */
export function limits(need: number[], have: number): number[] {
	const left = have - RC_ASIDE - need.reduce((a, b) => a + b, 0);
	const spare = Math.max(0, Math.min(SPARE_RC, Math.floor(left / need.length)));
	return need.map((n) => Math.min(n + spare, MAX_RC_LIMIT));
}

export async function signHive(aioha: Aioha, ops: Operation[], active: boolean): Promise<string> {
	const res = await aioha.signAndBroadcastTx(ops, active ? KeyTypes.Active : KeyTypes.Posting);
	if (!res.success) throw new Error(res.error || 'The wallet did not sign.');
	return res.result;
}

/** What the first refused call says, as something to act on. Nothing has been signed yet. */
export function assertAccepted(refused: string[]): void {
	const no = refused.find(Boolean);
	if (no) throw refusedBefore(no);
}

/**
 * Signs these calls as one transaction, with whatever wallet is connected: they
 * all happen, or none does. Answers the transaction's id. `more` goes along on Hive, and
 * only from a Hive wallet.
 */
export async function sendCalls(
	auth: Auth['value'],
	calls: Call[],
	more: Operation[] = []
): Promise<string> {
	if (!auth) throw new Error('Connect a wallet first.');
	const { need, refused, have, block } = await tryOut(auth.did, calls, true);
	await nodeIsCurrent(block);
	assertAccepted(refused);
	await enoughRc(auth.did, need, have);
	const may = limits(need, have);
	if (auth.aioha && auth.username && auth.did === `hive:${auth.username}`) {
		const ops = [...calls.map((c, i) => callOp(auth.username!, c, may[i], true)), ...more];
		await enoughHiveRoom(auth.username, ops);
		return signHive(auth.aioha, ops, true);
	}

	const { createClient, signAndBrodcastTransaction } = await import('./eth/client');
	const ops = calls.map((c, i) => ({
		op: 'call' as const,
		payload: {
			contract_id: c.contract,
			action: c.action,
			payload: c.payload,
			rc_limit: may[i],
			intents: [],
			caller: auth.did
		}
	}));
	const [client, signal] = [createClient(auth.did), new AbortController().signal];
	if (auth.did.startsWith('did:pkh:bip122:')) {
		const { btcSigner } = await import('./bitcoin/signer');
		return (await signAndBrodcastTransaction(ops, btcSigner, client, signal)).id;
	}
	const [{ wagmiSigner }, { wagmiConfig }] = await Promise.all([
		import('./eth/wagmi'),
		import('$lib/auth/reown')
	]);
	if (!wagmiConfig) throw new Error('Connect your wallet first.');
	return (await signAndBrodcastTransaction(ops, wagmiSigner, client, signal, wagmiConfig)).id;
}
