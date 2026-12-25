/**
 * Signs the one thing that was missing (see problem.ts) and waits until it has arrived.
 *
 * What is on its way is kept in this browser: a reload in between must not ask for the
 * same money a second time.
 */
import type { Aioha } from '@aioha/aioha';
import type { Operation } from '@hiveio/dhive';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { Coin } from '$lib/sendswap/utils/sendOptions';
import { getHiveAssetName, vscNetworkId } from '../../client';
import { signHive } from './contractCalls';
import { getHiveDepositOp } from './hive/vscOperations/deposit';
import { getHiveWithdrawalOp } from './hive/vscOperations/withdrawal';
import { awaitL2Result } from './l2Result';
import { enoughHiveRoom, enoughRc, fundsOf, type Funds } from './needs';
import { Problem, refusedAfter, type Fix } from './problem';

export type Mendable = Extract<Fix, { kind: 'topUp' | 'toHive' | 'powerUp' }>;
export const canMend = (fix?: Fix): fix is Mendable =>
	fix?.kind === 'topUp' || fix?.kind === 'toHive' || fix?.kind === 'powerUp';

/** `before`: what was in the pocket the money goes to. */
type Under = { tx: string; at: number; fix: Mendable; before: number };

/** After this long it is not on its way any more, or it has arrived and was used. */
const LONG = 30 * 60_000;
/** RC of a withdrawal (go-vsc-node transactionpool.RcCostWithdraw). */
const WITHDRAW_RC = 200;

const keyOf = (did: string, kind: string) => `mend:${vscNetworkId}:${did}:${kind}`;

/** What was signed for this fix lately and has not arrived, as far as this browser knows. */
export function underWay(did: string, fix: Mendable): Under | null {
	try {
		const u = JSON.parse(localStorage.getItem(keyOf(did, fix.kind)) ?? 'null') as Under | null;
		return u && Date.now() - u.at < LONG ? u : null;
	} catch {
		return null;
	}
}
function remember(did: string, u: Under) {
	try {
		localStorage.setItem(keyOf(did, u.fix.kind), JSON.stringify(u));
	} catch {
		// a full or closed storage: the wait below still runs
	}
}
function forget(did: string, fix: Mendable) {
	try {
		localStorage.removeItem(keyOf(did, fix.kind));
	} catch {
		// as above
	}
}

async function operations(me: string, fix: Mendable): Promise<Operation[]> {
	const did = `hive:${me}`;
	switch (fix.kind) {
		case 'topUp':
			return [getHiveDepositOp(me, did, new CoinAmount(fix.hbd, Coin.hbd))];
		case 'toHive': {
			await enoughRc(did, [WITHDRAW_RC], (await fundsOf(did)).rc);
			return [getHiveWithdrawalOp(me, did, new CoinAmount(fix.hbd, Coin.hbd))];
		}
		case 'powerUp':
			return [
				[
					'transfer_to_vesting',
					{ from: me, to: me, amount: `${fix.hive.toFixed(3)} ${getHiveAssetName()}` }
				]
			];
	}
}

const pocket = (funds: Funds, kind: Mendable['kind']) =>
	kind === 'topUp' ? funds.magiHbd : funds.hiveHbd;

/** Measured by the money: its RC can be used up again already. */
async function arrived(did: string, { fix, before }: Under): Promise<boolean> {
	if (fix.kind === 'powerUp') return true; // counts from the block it is in
	const funds = await fundsOf(did);
	if (pocket(funds, fix.kind) >= before + fix.hbd - 0.0005) return true;
	return fix.kind === 'topUp' ? funds.rc >= fix.needRc : funds.hiveHbd >= fix.needHbd;
}

export const onItsWay: Record<Mendable['kind'], string> = {
	topUp: 'On its way to Magi. This takes about a minute.',
	toHive: 'On its way to your Hive wallet. This takes some minutes.',
	powerUp: 'Hive is taking it. This takes a few seconds.'
};

/**
 * Signs the fix, unless one of its kind is under way already, and answers when it has
 * arrived. An earlier one can have been smaller: what is still short then is seen when
 * the step is tried again. `signed` is called when there is nothing left but to wait.
 */
export async function mend(
	aioha: Aioha,
	me: string,
	fix: Mendable,
	signed: () => void,
	{ poll = 5000, long = 15 * 60_000, signal }: Waiting = {}
): Promise<void> {
	const did = `hive:${me}`;
	let u = underWay(did, fix);
	if (!u) {
		const before = pocket(await fundsOf(did), fix.kind);
		const ops = await operations(me, fix);
		if (fix.kind !== 'powerUp') await enoughHiveRoom(me, ops);
		u = { tx: await signHive(aioha, ops, true), at: Date.now(), fix, before };
		remember(did, u);
	}
	signed();
	for (const end = Date.now() + long; Date.now() < end; ) {
		await new Promise((r) => setTimeout(r, poll));
		if (signal?.aborted) return;
		if (fix.kind === 'toHive') {
			const res = await awaitL2Result(u.tx, { timeoutMs: 0 });
			if (res.state === 'failed') {
				forget(did, fix);
				throw refusedAfter(res.error);
			}
		}
		if (await arrived(did, u).catch(() => false)) {
			forget(did, fix);
			return;
		}
	}
	throw new Problem(
		'It has not arrived yet.',
		`It is signed and on its way (${u.tx}), and takes longer than usual. You can close the page and come back. Nothing has to be signed again.`,
		{ kind: 'again' }
	);
}

type Waiting = { poll?: number; long?: number; signal?: AbortSignal };
