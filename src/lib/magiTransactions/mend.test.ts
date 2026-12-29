/** One click brings what was missing, and never twice. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Fix } from './problem';

const funds = vi.hoisted(() => ({ rc: 500, magiHbd: 1, hiveHbd: 20, hive: 50 }));
const result = vi.hoisted(() => ({ now: { state: 'pending' } as object }));
vi.mock('./needs', () => ({
	fundsOf: async () => ({ ...funds }),
	enoughRc: async () => {},
	enoughHiveRoom: async () => {}
}));
vi.mock('./l2Result', () => ({ awaitL2Result: async () => result.now }));
vi.mock('./contractCalls', () => ({ signHive: (...a: unknown[]) => sign(...a) }));
vi.mock('./hive/vscOperations/deposit', () => ({
	getHiveDepositOp: (from: string, to: string, a: { toString(): string }) => [
		'in',
		from,
		to,
		`${a}`
	]
}));
vi.mock('./hive/vscOperations/withdrawal', () => ({
	getHiveWithdrawalOp: (from: string, to: string, a: object) => ['out', from, to, `${a}`]
}));
vi.mock('../../client', () => ({
	vscNetworkId: 'vsc-mainnet',
	getHiveAssetName: () => 'HIVE',
	getHbdAssetName: () => 'HBD',
	isVscTestnet: () => false
}));

const sign = vi.fn(async (..._: unknown[]) => 'tx1');
const { canMend, mend, underWay } = await import('./mend');
const saved = new Map<string, string>();
const topUp = { kind: 'topUp', hbd: 5, needRc: 4000 } as const;
const quick = { poll: 1, long: 40 };

beforeEach(() => {
	sign.mockClear();
	saved.clear();
	Object.assign(funds, { rc: 500, magiHbd: 1, hiveHbd: 20, hive: 50 });
	result.now = { state: 'pending' };
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => saved.get(k) ?? null,
		setItem: (k: string, v: string) => saved.set(k, v),
		removeItem: (k: string) => saved.delete(k)
	});
});

describe('mend', () => {
	it('is for the three things a wallet can put right', () => {
		const yes = (kind: string) => canMend({ kind } as Fix);
		expect(['topUp', 'toHive', 'powerUp', 'again', 'open', 'connect'].map(yes)).toEqual([
			true,
			true,
			true,
			false,
			false,
			false
		]);
		expect(canMend(undefined)).toBe(false);
	});

	it('answers once the money is there', async () => {
		let done = false;
		const p = mend({} as never, 'alice', topUp, () => {}, { poll: 1 }).then(() => (done = true));
		await vi.waitFor(() => expect(sign).toHaveBeenCalledOnce());
		await new Promise((r) => setTimeout(r, 8));
		expect(done).toBe(false);
		funds.magiHbd = 6; // spent RC do not matter
		await p;
		expect(saved.size).toBe(0);
		expect(String((sign.mock.lastCall![1] as unknown[][])[0])).toContain('in,alice,hive:alice,5');
	});

	it('asks for the money once, over a reload and over a wait that ran out', async () => {
		const go = () => mend({} as never, 'alice', topUp, () => {}, quick);
		await expect(go()).rejects.toMatchObject({
			title: 'It has not arrived yet.',
			message: expect.stringContaining('Nothing has to be signed again'),
			fix: { kind: 'again' }
		});
		expect(underWay('hive:alice', topUp)).toMatchObject({ tx: 'tx1' });
		expect(underWay('hive:bob', topUp)).toBeNull();
		funds.magiHbd = 6;
		await go();
		expect(sign).toHaveBeenCalledOnce();
	});

	it('does not go on when the withdrawal was refused, and lets it be signed anew', async () => {
		const toHive = { kind: 'toHive', hbd: 1, needHbd: 21 } as const;
		result.now = { state: 'failed', error: 'insufficient balance' };
		const go = () => mend({} as never, 'alice', toHive, () => {}, quick);
		await expect(go()).rejects.toHaveProperty('title');
		expect(underWay('hive:alice', toHive)).toBeNull();
		result.now = { state: 'confirmed' };
		funds.hiveHbd = 21;
		await go();
		expect(sign).toHaveBeenCalledTimes(2);
	});

	it('keeps nothing of a signature that was refused', async () => {
		sign.mockRejectedValueOnce(new Error('Request was canceled by the user.'));
		await expect(mend({} as never, 'alice', topUp, () => {}, quick)).rejects.toThrow();
		expect(saved.size).toBe(0);
	});

	it('stops waiting when the person has left, and still knows of it', async () => {
		const gone = new AbortController();
		gone.abort();
		await mend({} as never, 'alice', topUp, () => {}, { ...quick, signal: gone.signal });
		expect(underWay('hive:alice', topUp)).not.toBeNull();
	});
});
