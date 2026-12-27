/**
 * Whether a payout account exists is what the Hive nodes agree on, not
 * what one node says. One wrong node used to be enough to
 * take a typo for an account.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

let reply: { asked: number; answers: boolean[] } = { asked: 5, answers: [] };
vi.mock('$lib/magiTransactions/dhive', () => ({
	hiveAccountAnswers: async () => reply
}));
const { hiveAccountExists } = await import('./swapDeposit');

beforeEach(() => {
	reply = { asked: 5, answers: [] };
});

describe('hiveAccountExists: the Hive nodes agree', () => {
	it('one node saying a typo name exists, two others saying not: no account', async () => {
		reply = { asked: 5, answers: [true, false, false] };
		expect(await hiveAccountExists('bobb')).toBe(false);
	});

	it('one lagging node not yet seeing a new account: it exists', async () => {
		reply = { asked: 5, answers: [true, true, false, true] };
		expect(await hiveAccountExists('hive:newname')).toBe(true);
	});

	it('only one node answers of several: not checked (throws)', async () => {
		reply = { asked: 5, answers: [true] };
		await expect(hiveAccountExists('bob')).rejects.toThrow('did not agree');
	});

	it('a tie: not checked (throws)', async () => {
		reply = { asked: 4, answers: [true, false] };
		await expect(hiveAccountExists('bob')).rejects.toThrow('did not agree');
	});

	it('one node listed (the testnet): its answer', async () => {
		reply = { asked: 1, answers: [false] };
		expect(await hiveAccountExists('bob')).toBe(false);
	});

	it('no node answers: throws', async () => {
		reply = { asked: 5, answers: [] };
		await expect(hiveAccountExists('bob')).rejects.toThrow();
	});

	it("a caller's own source is still one source", async () => {
		expect(await hiveAccountExists('bob', async () => [{ name: 'bob' }])).toBe(true);
	});
});
