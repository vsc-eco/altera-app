import { KeyTypes, type Aioha } from '@aioha/aioha';
import { beforeEach, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({
	refused: '',
	have: 5000,
	result: { state: 'confirmed' } as object,
	tried: [] as object[]
}));
vi.mock('./contractCalls', async (original) => ({
	...(await original<typeof import('./contractCalls')>()),
	tryOut: async (_: string, calls: object[]) => {
		at.tried.push(...calls);
		return {
			used: calls.map(() => 200),
			need: calls.map(() => 261),
			refused: calls.map(() => at.refused),
			have: at.have,
			block: 1
		};
	}
}));
vi.mock('./needs', async () => {
	const { Problem } = await import('./problem');
	return {
		nodeIsCurrent: async () => {},
		enoughHiveRoom: async () => {},
		enoughRc: async (_: string, need: number[], have: number) => {
			if (have < need.reduce((a, b) => a + b, 0))
				throw new Problem('Not enough RC on Magi for this step.', 'Top up.', {
					kind: 'topUp',
					hbd: 1,
					needRc: 261
				});
		}
	};
});
vi.mock('./l2Result', () => ({ awaitL2Result: async () => at.result }));
const { callOp } = await import('./contractCalls');
const { carefulWallet, whatCameOf } = await import('./carefulWallet');

const signed: unknown[][] = [];
let wallet: object;
const aioha = {
	name: 'x',
	getCurrentUser(this: { name: string }) {
		return this.name;
	},
	signAndBroadcastTx: async (ops: unknown[], key: string) => {
		signed.push([ops, key]);
		return wallet;
	},
	vscCallContract: async (...a: unknown[]) => {
		signed.push(a);
		return wallet;
	}
} as unknown as Aioha;
const transfer = { contract: 'vsc1T', action: 'transfer', payload: '{"to":"hive:bob"}' };
const rcOf = (op: unknown) => JSON.parse((op as [string, { json: string }])[1].json).rc_limit;

beforeEach(() => {
	signed.length = at.tried.length = 0;
	wallet = { success: true, result: 'tx' };
	Object.assign(at, { refused: '', have: 5000, result: { state: 'confirmed' } });
});

it('tries a call first and signs it with the RC it needs and the spare our own pages add', async () => {
	const w = carefulWallet(aioha, 'alice', async () => false);
	const res = await w.vscCallContract(
		'vsc1T',
		'transfer',
		transfer.payload,
		10_000,
		[],
		KeyTypes.Active
	);
	expect(res).toMatchObject({ success: true, result: 'tx' });
	expect(at.tried).toEqual([transfer]);
	const [ops, key] = signed[0] as [unknown[], string];
	expect([rcOf(ops[0]), key]).toEqual([261 + 1500, KeyTypes.Active]);
	// Everything else is the wallet itself.
	expect(w.getCurrentUser()).toBe('x');
});

it('does not sign what Magi would refuse', async () => {
	at.refused = 'insufficient balance';
	const w = carefulWallet(aioha, 'alice', async () => false);
	const ops = [callOp('alice', transfer, 10_000, true)];
	await expect(w.signAndBroadcastTx(ops, KeyTypes.Active)).rejects.toThrow(
		/does not have that much.*Nothing was sent/
	);
	expect(signed).toEqual([]);
});

it('goes on by itself once the missing RC are there, and stops when the person closes it', async () => {
	at.have = 10;
	const ops = [callOp('alice', transfer, 10_000, true)];
	const asked: string[] = [];
	const w = carefulWallet(aioha, 'alice', async (p) => {
		asked.push(p.title);
		at.have = 5000;
		return true;
	});
	await w.signAndBroadcastTx(ops, KeyTypes.Active);
	expect([asked.length, signed.length]).toEqual([1, 1]);
	at.have = 10;
	const no = carefulWallet(aioha, 'alice', async () => false);
	await expect(no.signAndBroadcastTx(ops, KeyTypes.Active)).rejects.toThrow('Not enough RC');
	expect(signed.length).toBe(1);
});

it('leaves a deploy and a call that lets money be taken as they are', async () => {
	const w = carefulWallet(aioha, 'alice', async () => false);
	const deploy = [['custom_json', { id: 'vsc.create_contract', json: '{}' }]] as never;
	await w.signAndBroadcastTx(deploy, KeyTypes.Active);
	expect(signed[0][0]).toBe(deploy);
	await w.vscCallContract('c', 'buy', {}, 500, [{ type: 'transfer.allow' }] as never);
	expect(signed[1][3]).toBe(500);
	expect(at.tried).toEqual([]);
});

it('says so when nobody knows whether it went out', async () => {
	const w = carefulWallet(aioha, 'alice', async () => false);
	const ops = [callOp('alice', transfer, 1, true)];
	wallet = { success: false, error: 'Request was canceled by the user.' };
	await expect(w.signAndBroadcastTx(ops, KeyTypes.Active)).rejects.toThrow('closed the wallet');
	wallet = { success: false, error: 'socket hang up' };
	await expect(w.signAndBroadcastTx(ops, KeyTypes.Active)).rejects.toThrow(
		/cannot tell whether this went out.*before you sign it again/
	);
});

it('tells what the chain did', async () => {
	expect(await whatCameOf('tx')).toMatchObject({ ok: true, text: 'Done:' });
	at.result = { state: 'failed', error: 'insufficient balance' };
	expect(await whatCameOf('tx')).toMatchObject({
		ok: false,
		text: expect.stringContaining('come back within 5 days')
	});
	at.result = { state: 'pending' };
	expect((await whatCameOf('tx')).text).toContain('Do not sign it again');
});
