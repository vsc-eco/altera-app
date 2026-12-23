/** Contract calls that are tried on the node before the wallet is asked. */
import { KeyTypes, type Aioha } from '@aioha/aioha';
import type { Operation } from '@hiveio/dhive';
import { SimulateContractCallsStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import type { Auth } from '$lib/auth/store';
import { vscNetworkId } from '../../client';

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
	const res = await queryOnce(new SimulateContractCallsStore(), {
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
	const out = res.data?.simulateContractCalls;
	if (out?.length !== calls.length) throw new Error('The Magi node did not answer. Trying again.');
	return {
		used: out.map((r) => Number(r.rc_used)),
		need: out.map((r) => Math.ceil(Number(r.rc_used) * 1.3) + 1),
		refused: out.map((r) => (r.success ? '' : r.err_msg || r.err || 'refused')),
		have: Number(res.data?.getAccountRC?.amount ?? 0)
	};
}

export async function signHive(aioha: Aioha, ops: Operation[], active: boolean): Promise<string> {
	const res = await aioha.signAndBroadcastTx(ops, active ? KeyTypes.Active : KeyTypes.Posting);
	if (!res.success) throw new Error(res.error || 'The wallet did not sign.');
	return res.result;
}

export const noRc = (need: number, have: number) =>
	new Error(
		`This needs ${need.toLocaleString('en-US')} RC and your account has ${have.toLocaleString('en-US')}. ` +
			`RC come back by themselves within 5 days, or put ${Math.ceil((need - have) / 1000)} HBD on your Magi account to go on now.`
	);

/**
 * Signs these calls as one transaction, with whatever wallet is connected: they
 * all happen, or none does. Answers the transaction's id.
 */
export async function sendCalls(auth: Auth['value'], calls: Call[]): Promise<string> {
	if (!auth) throw new Error('Connect a wallet first.');
	const { need, refused, have } = await tryOut(auth.did, calls, true);
	const no = refused.find(Boolean);
	if (no) throw new Error(`Magi would refuse this: ${no}`);
	const sum = need.reduce((a, b) => a + b, 0);
	if (have < sum) throw noRc(sum, have);
	if (auth.aioha && auth.username && auth.did === `hive:${auth.username}`)
		return signHive(
			auth.aioha,
			calls.map((c, i) => callOp(auth.username!, c, need[i], true)),
			true
		);

	const { createClient, signAndBrodcastTransaction } = await import('./eth/client');
	const ops = calls.map((c, i) => ({
		op: 'call' as const,
		payload: {
			contract_id: c.contract,
			action: c.action,
			payload: c.payload,
			rc_limit: need[i],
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
