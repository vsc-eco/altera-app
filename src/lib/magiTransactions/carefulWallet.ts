/**
 * The wallet as the token widget gets it. The widget signs without a look: a call that
 * Magi refuses costs RC and reads there like one that went through. So every contract call
 * is tried first, as on our own pages, and what is missing can be put right on the spot.
 */
import { KeyTypes, type Aioha } from '@aioha/aioha';
import type { Operation } from '@hiveio/dhive';
import { assertAccepted, callOp, limits, tryOut, type Call } from './contractCalls';
import { canMend } from './mend';
import { awaitL2Result } from './l2Result';
import { enoughHiveRoom, enoughRc, nodeIsCurrent } from './needs';
import { explain, Problem, refusedAfter } from './problem';

/** The contract call in an operation, or null: a deploy, or a call that lets money be taken. */
function callIn(op: Operation): Call | null {
	const [type, body] = [op[0], op[1]];
	if (type !== 'custom_json' || body.id !== 'vsc.call') return null;
	const c = JSON.parse(body.json);
	if (c.intents?.length) return null;
	const payload = typeof c.payload === 'string' ? c.payload : JSON.stringify(c.payload);
	return { contract: c.contract_id, action: c.action, payload };
}

/**
 * For a place that shows one line of text and has its own button right there. `title`: for
 * a send in parts, where "nothing was sent" holds for one of them only.
 */
const said = (p: Problem) =>
	Object.assign(new Error(`${p.title} ${p.message}`), { title: p.title });

/**
 * `help` shows a problem that one click puts right, and answers true once it is. Then the
 * call goes on without a second click in the widget.
 */
export function carefulWallet(
	aioha: Aioha,
	me: string,
	help: (p: Problem) => Promise<boolean>
): Aioha {
	/** The same calls with the RC they need. */
	async function look(calls: Call[], active: boolean): Promise<Operation[]> {
		const did = `hive:${me}`;
		const { need, refused, have, block } = await tryOut(did, calls, active);
		await nodeIsCurrent(block);
		assertAccepted(refused);
		await enoughRc(did, need, have);
		const may = limits(need, have);
		const ops = calls.map((c, i) => callOp(me, c, may[i], active));
		await enoughHiveRoom(me, ops);
		return ops;
	}

	async function sign(ops: Operation[], keyType: KeyTypes) {
		const calls = ops.map(callIn);
		if (calls.includes(null)) return aioha.signAndBroadcastTx(ops, keyType);
		let sized: Operation[] | undefined;
		while (!sized) {
			try {
				sized = await look(calls as Call[], keyType === KeyTypes.Active);
			} catch (err) {
				const p = explain(err);
				if (!canMend(p.fix) && p.fix?.kind !== 'open') throw said(p);
				if (!(await help(p))) throw said(p);
			}
		}
		const res = await aioha.signAndBroadcastTx(sized, keyType);
		if (res.success) return res;
		const p = explain(new Error(res.error));
		throw p.unsure
			? new Error(
					`We cannot tell whether this went out. Look at your balance and at Transactions before you sign it again. The wallet says: ${res.error}`
				)
			: said(p);
	}

	const careful: Partial<Aioha> = {
		signAndBroadcastTx: (ops, keyType) => sign(ops as Operation[], keyType),
		vscCallContract: (contract, action, payload, rc, intents, keyType) =>
			intents?.length
				? aioha.vscCallContract(contract, action, payload, rc, intents, keyType)
				: sign(
						[callOp(me, { contract, action, payload: payload as string }, rc, true)],
						keyType ?? KeyTypes.Active
					)
	};
	return new Proxy(aioha, {
		get(of, name) {
			if (name in careful) return careful[name as keyof Aioha];
			const value = Reflect.get(of, name, of);
			return typeof value === 'function' ? value.bind(of) : value;
		}
	});
}

/** What became of a call the widget has sent. */
export async function whatCameOf(txId: string): Promise<{ ok: boolean; text: string }> {
	const r = await awaitL2Result(txId, { timeoutMs: 180_000 });
	if (r.state === 'confirmed') return { ok: true, text: 'Done:' };
	if (r.state === 'failed') return { ok: false, text: said(refusedAfter(r.error)).message };
	return {
		ok: true,
		text: 'This takes longer than usual. Do not sign it again, the result shows under Transactions:'
	};
}
