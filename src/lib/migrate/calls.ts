/** The transactions of a migration. Each is tried on the node before the wallet is asked. */
import type { Aioha } from '@aioha/aioha';
import type { Operation } from '@hiveio/dhive';
import { vscGateway } from '$lib/constants';
import { callOp, noRc, signHive, tryOut, type Call } from '$lib/magiTransactions/contractCalls';
import { DHive } from '$lib/magiTransactions/dhive';
import { DEX_ROUTER_CONTRACT_ID, getHbdAssetName, vscNetworkId } from '../../client';
import { chainNow, rememberDeploy, type Migration } from './state';
import { fetchBuilds, type Kind } from './files';
import type { Payloads } from './lists';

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

/** One signed step. Answers the Hive transaction. */
export async function send(aioha: Aioha, me: string, c: Call): Promise<string> {
	const { need, refused, have } = await tryOut(`hive:${me}`, [c], true);
	if (refused[0]) throw new Error(`Magi would refuse this: ${refused[0]}`);
	if (have < need[0]) throw noRc(need[0], have);
	return signHive(aioha, [callOp(me, c, need[0], true)], true);
}

/** Sends the next batches, as many as half a slot and the account's RC allow. The posting key is enough. */
export async function sendBatches(
	aioha: Aioha,
	me: string,
	m: Migration,
	list: Payloads
): Promise<string> {
	const contract = m.step === 'stake_batches' ? m.stake! : m.token!;
	const action = m.step === 'stake_batches' ? 'stake_mint' : 'migrate_mint';
	const calls = list.payloads
		.slice(m.batch!, m.batch! + OPS_PER_BLOCK)
		.map((payload) => ({ contract, action, payload }));
	const { used, need, refused, have } = await tryOut(`hive:${me}`, calls, false);
	if (refused[0]) throw new Error(`Magi would refuse this: ${refused[0]}`);
	const ops: Operation[] = [];
	let [sum, slot] = [0, 0];
	for (let i = 0; i < calls.length && !refused[i] && sum + need[i] <= have; i++) {
		slot += used[i];
		if (i && slot > SLOT_RC) break;
		sum += need[i];
		ops.push(callOp(me, calls[i], need[i], false));
	}
	if (!ops.length) throw noRc(need[0], have);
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

/**
 * The fee leaves the Hive account, not its balance on Magi, and people often have their HBD
 * on Magi. Says so before the wallet opens. A node that does not answer stops nobody.
 */
async function hasFee(me: string): Promise<void> {
	const [account] = await DHive.database.getAccounts([me]).catch(() => []);
	const has = parseFloat(String(account?.hbd_balance));
	if (has < +DEPLOY_FEE)
		throw new Error(
			`This costs ${DEPLOY_FEE} ${getHbdAssetName()} from your Hive wallet, and @${me} has ${has.toFixed(3)} there. ` +
				`What you have on Magi does not count: withdraw it to Hive first.`
		);
}

/** `as`: what `deployed` finds it by. */
export async function deployBuild(
	aioha: Aioha,
	me: string,
	kind: Kind,
	as: string,
	label: { name: string; description: string }
): Promise<void> {
	const [{ epoch, builds }, now] = await Promise.all([fetchBuilds(), chainNow(), hasFee(me)]);
	// Proofs count for the election that signed them. With an old one the deploy
	// fails, and the fee comes back on Magi instead of on Hive.
	if (epoch !== now.epoch)
		throw new Error(
			'Magi just changed its witnesses. The deploy files are being renewed: try again in a few minutes.'
		);
	const tx = await signHive(
		aioha,
		[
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
						code: builds[kind].code,
						runtime: 'go',
						storage_proof: builds[kind].proof
					})
				}
			],
			[
				'transfer',
				{ from: me, to: vscGateway, amount: `${DEPLOY_FEE} ${getHbdAssetName()}`, memo: '' }
			]
		],
		true
	);
	rememberDeploy(as, kind, tx, now.block);
}
