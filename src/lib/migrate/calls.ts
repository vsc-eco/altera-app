/** The transactions of a migration. Each is tried on the node before the wallet is asked. */
import type { Aioha } from '@aioha/aioha';
import type { Operation } from '@hiveio/dhive';
import { RC_ASIDE } from '$lib/calc';
import { vscGateway } from '$lib/constants';
import {
	assertAccepted,
	callOp,
	limits,
	signHive,
	tryOut,
	type Call
} from '$lib/magiTransactions/contractCalls';
import {
	enoughHbd,
	enoughHiveRoom,
	enoughRc,
	hiveRoom,
	nodeIsCurrent
} from '$lib/magiTransactions/needs';
import { explain, Problem } from '$lib/magiTransactions/problem';
import { DEX_ROUTER_CONTRACT_ID, getHbdAssetName, vscNetworkId } from '../../client';
import { chainNow, deploysOnHive, rememberDeploy, type Migration } from './state';
import { fetchBuilds, type Kind } from './files';
import { RC_PER_ROW, RC_STEPS } from './hiveEngine';
import type { Lists, Payloads } from './lists';

export const DEPLOY_FEE = '10.000';
/** Hive: custom_json operations of one account per block, and bytes of one. */
const OPS_PER_BLOCK = 5;
/**
 * Half of what all contract calls on Magi may use in one slot (go-vsc-node
 * params.MAX_SLOT_CALL_RC, 15,000). What is signed together stands or falls
 * together: when the slot is full, the batch that found it full undoes the ones
 * before it, and their RC are gone. The other half is for everybody else.
 */
const SLOT_RC = 7_500;
/** Until Hive's account history shows what was just signed. */
const HISTORY_LATE = 12_000;

/** What each step signs. The batches and deploys have their own functions. */
export function callFor(
	m: Pick<Migration, 'step' | 'name' | 'list' | 'token' | 'stake' | 'pool' | 'entry'>
): Call | null {
	const router = (action: string, payload: object): Call => ({
		contract: DEX_ROUTER_CONTRACT_ID,
		action,
		payload: JSON.stringify(payload)
	});
	switch (m.step) {
		case 'request':
			return { contract: m.list, action: 'request_migration', payload: m.name };
		case 'start':
			return {
				contract: m.token!,
				action: 'init_migration',
				payload: `${m.name}|${m.entry!.root}`
			};
		case 'attach_stake':
			return {
				contract: m.stake!,
				action: 'init_stake',
				payload: `${m.name}|${m.entry!.stake!.root}`
			};
		case 'finalize':
			return { contract: m.token!, action: 'finalize', payload: '' };
		case 'list_token':
		case 'declined': // asked again
			return router('list_token', { name: m.name, contract: m.token });
		case 'init_pool': {
			const hbdFirst = 'hbd' < m.name;
			return {
				contract: m.pool!,
				action: 'init',
				payload: JSON.stringify({
					asset0: hbdFirst ? 'hbd' : m.name,
					asset1: hbdFirst ? m.name : 'hbd',
					[hbdFirst ? 'asset1_mapping_contract' : 'asset0_mapping_contract']: m.token,
					fee_bps: 8,
					router_contract: DEX_ROUTER_CONTRACT_ID
				})
			};
		}
		case 'list_pool':
			return router('list_pool', { token: m.name, pool: m.pool });
		default:
			return null;
	}
}

/** What frees the name again, while the token is not live. */
export function cancelCall(m: Migration): Call | null {
	switch (m.step) {
		case 'snapshot':
		case 'deploy_token':
		case 'start':
			return { contract: m.list, action: 'cancel', payload: m.name };
		case 'deploy_stake':
		case 'attach_stake':
		case 'token_batches':
		case 'stake_batches':
		case 'finalize':
			return { contract: m.token!, action: 'cancel_migration', payload: '' };
		default:
			return null;
	}
}

/** Calls a node tries in one go. */
const TRY_AT_ONCE = 10;

/**
 * "Go live" cannot be taken back. So the node first tries it on the finished contracts
 * together with what holders do next: send, stake and unstake the smallest amount.
 * Nothing of this is signed. An issuer who holds nothing has nothing to try it with.
 */
export async function tryLive(me: string, m: Migration, lists: Lists, live: Call[]) {
	const own = BigInt(lists.liquid.find((r) => r.account === me)?.value ?? 0);
	const other = lists.liquid.find((r) => r.account !== me)?.account;
	const token = (action: string, payload: object): Call => ({
		contract: m.token!,
		action,
		payload: JSON.stringify({ ...payload, amount: '1' })
	});
	const uses: Call[] = [];
	if (own > 1n && other) uses.push(token('transfer', { to: `hive:${other}` }));
	if (own > 1n && m.stake)
		uses.push(
			token('increaseAllowance', { spender: `contract:${m.stake}` }),
			{ contract: m.stake, action: 'stake', payload: `${me}|1` },
			{ contract: m.stake, action: 'unstake', payload: '1' }
		);
	if (!uses.length) return;
	const { refused } = await tryOut(`hive:${me}`, [...live, ...uses].slice(0, TRY_AT_ONCE), true);
	assertAccepted(refused.slice(0, live.length));
	const no = refused.find(Boolean);
	if (no)
		throw new Problem(
			'The finished token failed its last check.',
			'Nothing was signed and nobody can move the token yet. Do not go live. Write to us, or cancel this migration.',
			undefined,
			false,
			no
		);
}

/** About the RC of everything the issuer still signs, so that one top-up is enough. */
export function rcLeft(m: Migration): number {
	if (!m.entry) return 0;
	const holders = ['deploy_token', 'start', 'deploy_stake', 'attach_stake', 'token_batches'];
	const rows =
		(holders.includes(m.step) ? m.entry.holders : 0) +
		(holders.includes(m.step) || m.step === 'stake_batches' ? (m.entry.stake?.lines ?? 0) : 0);
	return rows * RC_PER_ROW + (rows ? RC_STEPS : 0);
}

/** One signed step. Answers the Hive transaction. */
export async function send(aioha: Aioha, me: string, c: Call, all = 0): Promise<string> {
	const { need, refused, have, block } = await tryOut(`hive:${me}`, [c], true);
	await nodeIsCurrent(block);
	assertAccepted(refused);
	await enoughRc(`hive:${me}`, need, have, all);
	const ops = [callOp(me, c, limits(need, have)[0], true)];
	await enoughHiveRoom(me, ops);
	return signHive(aioha, ops, true);
}

/**
 * Sends the next batches: as many as half a slot, the account's RC and its room on Hive
 * allow. The posting key is enough, and any account can do it.
 */
export async function sendBatches(
	aioha: Aioha,
	me: string,
	m: Migration,
	list: Payloads
): Promise<string> {
	const did = `hive:${me}`;
	const contract = m.step === 'stake_batches' ? m.stake! : m.token!;
	const action = m.step === 'stake_batches' ? 'stake_mint' : 'migrate_mint';
	const calls = list.payloads
		.slice(m.batch!, m.batch! + OPS_PER_BLOCK)
		.map((payload) => ({ contract, action, payload }));
	const { used, need, refused, have, block } = await tryOut(did, calls, false);
	await nodeIsCurrent(block);
	assertAccepted(refused.slice(0, 1));
	const ops: Operation[] = [];
	let [sum, slot] = [RC_ASIDE, 0];
	for (let i = 0; i < calls.length && !refused[i] && sum + need[i] <= have; i++) {
		slot += used[i];
		if (i && slot > SLOT_RC) break;
		sum += need[i];
		ops.push(callOp(me, calls[i], need[i], false));
	}
	if (!ops.length) {
		const each = need.reduce((a, b) => a + b, 0) / need.length;
		const all = m.helper ? 0 : rcLeft(m);
		await enoughRc(
			did,
			need.slice(0, 1),
			have,
			Math.max(all, each * (list.payloads.length - m.batch!))
		);
	}
	while (ops.length > 1) {
		const room = await hiveRoom(me, ops).catch(() => null);
		if (!room || room.have >= room.need) break;
		ops.pop();
	}
	await enoughHiveRoom(me, ops);
	return signHive(aioha, ops, false);
}

/**
 * Deploys the approved token or staking build, owned by the issuer. Answers
 * nothing to wait for: `readMigration` follows it from here.
 */
export function deploy(aioha: Aioha, me: string, m: Migration): Promise<void> {
	const kind = m.step === 'deploy_stake' ? 'stake' : 'token';
	return deployBuild(aioha, me, kind, m.name, {
		name: kind === 'token' ? m.symbol : `${m.symbol} staking`,
		description: `Moved over from Hive Engine: ${m.symbol}`
	});
}

/** `as`: what `deployed` finds it by. */
export async function deployBuild(
	aioha: Aioha,
	me: string,
	kind: Kind,
	as: string,
	label: { name: string; description: string }
): Promise<void> {
	const [{ epoch, builds }, now] = await Promise.all([
		fetchBuilds(),
		chainNow(),
		enoughHbd(me, +DEPLOY_FEE, 'the contract')
	]);
	// Proofs count for the election that signed them. With an old one the deploy
	// fails, and the fee comes back on Magi instead of on Hive.
	if (epoch !== now.epoch) throw RENEWING();
	await nodeIsCurrent(now.block);
	const { code, proof } = builds[kind];
	const ops: Operation[] = [
		[
			'custom_json',
			{
				required_auths: [me],
				required_posting_auths: [],
				id: 'vsc.create_contract',
				json: JSON.stringify({
					__v: '0.1',
					net_id: vscNetworkId,
					...label,
					owner: me,
					code,
					runtime: 'go',
					storage_proof: proof
				})
			}
		],
		[
			'transfer',
			{ from: me, to: vscGateway, amount: `${DEPLOY_FEE} ${getHbdAssetName()}`, memo: '' }
		]
	];
	await enoughHiveRoom(me, ops);
	rememberDeploy(as, kind, await signDeploy(aioha, me, code, now.block, ops), now.block);
}

export const RENEWING = () =>
	new Problem(
		'Magi just changed its witnesses.',
		'The files a contract is created with are being renewed. Nothing was sent and nothing was paid. The page goes on by itself in a few minutes.',
		{ kind: 'again' }
	);

/**
 * A wallet can answer an error, or nothing, for a transaction that Hive has taken, and
 * this one costs money. So after any answer but a plain no, Hive is asked.
 */
async function signDeploy(
	aioha: Aioha,
	me: string,
	code: string,
	since: number,
	ops: Operation[]
): Promise<string> {
	try {
		return await signHive(aioha, ops, true);
	} catch (err) {
		const problem = explain(err);
		if (!problem.unsure) throw problem;
		await new Promise((r) => setTimeout(r, HISTORY_LATE));
		const last = (await deploysOnHive(me, code))[0];
		if (last && last.block >= since) return last.tx;
		throw problem;
	}
}
