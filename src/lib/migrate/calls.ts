/** What is signed for a token. Each is tried on the node before the wallet is asked. */
import type { Aioha } from '@aioha/aioha';
import type { Operation } from '@hiveio/dhive';
import { vscGateway } from '$lib/constants';
import {
	assertAccepted,
	callOp,
	limits,
	signHive,
	tryOut,
	type Call
} from '$lib/magiTransactions/contractCalls';
import { enoughHbd, enoughHiveRoom, enoughRc, nodeIsCurrent } from '$lib/magiTransactions/needs';
import { explain, Problem } from '$lib/magiTransactions/problem';
import { DEX_ROUTER_CONTRACT_ID, getHbdAssetName, vscNetworkId } from '../../client';
import {
	chainNow,
	deploysOnHive,
	memoFor,
	paymentsOnHive,
	rememberDeploy,
	type Migration
} from './state';
import { fetchBuilds, type Kind } from './files';
import { logoOp } from '$lib/tokens/logo';

export const DEPLOY_FEE = '10.000';
/** Until Hive's account history shows what was just signed. */
const HISTORY_LATE = 12_000;

/** What an owner asks the router and the pool for. */
export function callFor(
	step: 'list_token' | 'init_pool' | 'list_pool',
	m: { name: string; token?: string; pool?: string }
): Call {
	const router = (action: string, payload: object): Call => ({
		contract: DEX_ROUTER_CONTRACT_ID,
		action,
		payload: JSON.stringify(payload)
	});
	switch (step) {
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
	}
}

/** Tries one call and signs it, with what goes along with it. */
async function sendWith(aioha: Aioha, me: string, c: Call, more: Operation[]): Promise<string> {
	const { need, refused, have, block } = await tryOut(`hive:${me}`, [c], true);
	await nodeIsCurrent(block);
	assertAccepted(refused);
	await enoughRc(`hive:${me}`, need, have);
	const ops = [callOp(me, c, limits(need, have)[0], true), ...more];
	await enoughHiveRoom(me, ops);
	return signHive(aioha, ops, true);
}
export const send = (aioha: Aioha, me: string, c: Call) => sendWith(aioha, me, c, []);

/**
 * The one signature of a move: the issuer's request, with what stakers go on earning in it,
 * the payment for `contracts` contracts, and the logo if they picked one. All that follows
 * is done for them.
 */
export async function askToMove(
	aioha: Aioha,
	me: string,
	m: Migration,
	rewards: string,
	contracts: number,
	logo = ''
): Promise<string> {
	const ask = {
		contract: m.list,
		action: 'request_migration',
		payload: rewards ? `${m.name}|${rewards}` : m.name
	};
	const picture = logo ? [logoOp(me, m.name, logo)] : [];
	if (!contracts) return sendWith(aioha, me, ask, picture);
	const fee = contracts * +DEPLOY_FEE;
	await enoughHbd(me, fee, contracts > 1 ? 'the two contracts' : 'the contract');
	const amount = `${fee.toFixed(3)} ${getHbdAssetName()}`;
	const pay: Operation = ['transfer', { from: me, to: m.mover, amount, memo: memoFor(m.name) }];
	const { block } = await chainNow();
	return orOnHive(
		() => sendWith(aioha, me, ask, [pay, ...picture]),
		() => paymentsOnHive(me, m),
		block
	);
}

/** `as`: what `deployed` finds it by. */
export async function deployBuild(
	aioha: Aioha,
	me: string,
	kind: Kind,
	as: string,
	label: { name: string; description: string },
	fees = 1
): Promise<void> {
	const [{ epoch, builds }, now] = await Promise.all([
		fetchBuilds(),
		chainNow(),
		enoughHbd(me, fees * +DEPLOY_FEE, fees > 1 ? 'the two contracts' : 'the contract')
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
	const tx = await orOnHive(
		() => signHive(aioha, ops, true),
		() => deploysOnHive(me, code),
		now.block
	);
	rememberDeploy(as, kind, tx, now.block);
}

export const RENEWING = () =>
	new Problem(
		'Magi just changed its witnesses.',
		'The files a contract is created with are being renewed. Nothing was sent and nothing was paid. The page goes on by itself in a few minutes.',
		{ kind: 'again' }
	);

/**
 * A wallet can answer an error, or nothing, for a transaction that Hive has taken, and
 * these cost money. So after any answer but a plain no, Hive is asked.
 */
async function orOnHive(
	sign: () => Promise<string>,
	onHive: () => Promise<Array<{ tx: string; block: number }>>,
	since: number
): Promise<string> {
	try {
		return await sign();
	} catch (err) {
		const problem = explain(err);
		if (!problem.unsure) throw problem;
		await new Promise((r) => setTimeout(r, HISTORY_LATE));
		const last = (await onHive())[0];
		if (last && last.block >= since) return last.tx;
		throw problem;
	}
}
