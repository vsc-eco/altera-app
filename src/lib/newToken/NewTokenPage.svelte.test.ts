/**
 * "Make a new token": one form, one price, one signature, and then where it stands. All of
 * the money is paid at once and all of it comes back after a no (owner, 29.12).
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Order } from './ask';

const h = vi.hoisted(() => ({
	/** Where each order stands, by its line. */
	at: {} as Record<string, { step: string; why?: string }>,
	mine: [] as { name: string; ask: string; since: number }[],
	held: null as number | null,
	mover: 'mover',
	nameNo: '',
	no: false,
	tries: 0,
	late: false,
	/** What was signed. */
	paid: vi.fn(),
	back: vi.fn()
}));
vi.mock('$app/state', () => ({ page: { url: new URL('https://osaswap.com/custom-tokens?new') } }));
vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () => ({
		status: 'authenticated',
		value: { did: 'hive:alice', username: 'alice', provider: 'aioha', aioha: {} }
	})
}));
vi.mock('$lib/migrate/files', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/migrate/files')>()),
	filesOpen: () => true
}));
vi.mock('$lib/magiTransactions/l2Result', () => ({
	awaitL2Result: async () => ({ state: 'pending' })
}));
vi.mock('$lib/migrate/calls', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/migrate/calls')>()),
	askToMake: async (_w: unknown, me: string, o: Order, amount: number, to: string, logo = '') => {
		h.tries++;
		if (h.no) throw new Error('user rejected');
		h.paid(me, o, amount, to, logo);
		if (!h.late) h.at[o.ask] = { step: 'approval' };
		return 'tx1';
	},
	send: async (_w: unknown, me: string, c: { payload: string }) => {
		const p = JSON.parse(c.payload);
		h.back(me, p);
		h.at[p.contract] = { step: 'declined', why: p.reason };
		return 'tx2';
	}
}));
vi.mock('./state', async (importOriginal) => ({
	...(await importOriginal<typeof import('./state')>()),
	moverOf: async () => h.mover,
	nameProblem: async () => h.nameNo,
	ordersOf: async () => h.mine,
	heldFor: async () => h.held,
	readNewToken: async (o: Order) => h.at[o.ask] ?? { step: 'none' }
}));

const { default: NewTokenPage } = await import('./NewTokenPage.svelte');
const ASK = 'hive:alice:3:1000000:0:0:0:My coin';
const STAKED = 'hive:alice:3:1000000:0:28:4:My coin';

beforeEach(() => {
	(window as unknown as { HTMLDialogElement: { prototype: object } }).HTMLDialogElement ??=
		class {} as never;
	localStorage.clear();
	Object.assign(h, { at: {}, mine: [], held: null, mover: 'mover', nameNo: '', no: false });
	[h.late, h.tries] = [false, 0];
	h.paid.mockClear();
	h.back.mockClear();
});
afterEach(cleanup);

const prices = () =>
	[...document.querySelectorAll('.row .value')].map((v) => parseFloat(v.textContent ?? ''));
const type = (label: RegExp, value: string) =>
	fireEvent.input(screen.getByLabelText(label), { target: { value } });
async function fill(staking = false) {
	await waitFor(() => expect(screen.getByLabelText(/^Symbol/)).toBeTruthy());
	await type(/^Symbol/, 'mycoin');
	await type(/^Name/, 'My coin');
	await type(/^Maximum supply/, '1000');
	if (staking) await fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
}
const says = () => document.body.textContent?.replace(/\s+/g, ' ');
const buttons = () => screen.queryAllByRole('button').map((b) => b.textContent?.trim());
const create = () => fireEvent.click(screen.getByRole('button', { name: /^Create MYCOIN/ }));

it('has the sum of the rows on the button', async () => {
	render(NewTokenPage);
	await fill();
	expect(prices()).toEqual([10, 10]);
	expect(screen.getByRole('button', { name: 'Create MYCOIN (20.000 HBD)' })).toBeTruthy();
	expect(says()).toContain('all 20.000 HBD come back');
	await fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
	expect(prices()).toEqual([10, 10, 10]);
	expect(screen.getByRole('button', { name: 'Create MYCOIN (30.000 HBD)' })).toBeTruthy();
	expect(says()).toContain('all 30.000 HBD come back');
});

it.each([
	[false, ASK, 20_000],
	[true, STAKED, 30_000]
])(
	'takes one click and one signature (staking: %s)',
	async (staking, ask, amount) => {
		const LOGO = 'data:image/png;base64,QUJD';
		localStorage.setItem(
			`new-token-form:${(await import('../../client')).vscNetworkId}:alice`,
			JSON.stringify({ logo: LOGO })
		);
		render(NewTokenPage);
		await fill(staking);
		await create();
		await waitFor(() => expect(screen.getByText('MYCOIN waits for magi.dao')).toBeTruthy(), {
			timeout: 8000
		});
		expect(h.paid.mock.calls).toEqual([['alice', { name: 'mycoin', ask }, amount, 'mover', LOGO]]);
		expect(buttons()).toEqual(['Take it back', 'Make another token']);
		// The next one starts empty.
		await fireEvent.click(screen.getByRole('button', { name: 'Make another token' }));
		expect((screen.getByLabelText(/^Symbol/) as HTMLInputElement).value).toBe('');
		expect(document.querySelector('.round img')).toBeNull();
	},
	12_000
);

it('keeps the form after a no in the wallet, and signs nothing for a name that is gone', async () => {
	h.no = true;
	render(NewTokenPage);
	await fill();
	await create();
	await waitFor(() => expect(h.tries).toBe(1));
	await waitFor(() => expect(buttons()).toContain('Create MYCOIN (20.000 HBD)'));
	expect((screen.getByLabelText(/^Symbol/) as HTMLInputElement).value).toBe('MYCOIN');
	[h.no, h.nameNo] = [false, 'Magi already has a token called MYCOIN.'];
	await create();
	await screen.findByText('Magi already has a token called MYCOIN.');
	expect(h.paid).not.toHaveBeenCalled();
});

it('pays nothing twice: asked for from another tab, or signed before a reload', async () => {
	render(NewTokenPage);
	await fill();
	h.at[ASK] = { step: 'approval' };
	await create();
	await screen.findByText('MYCOIN waits for magi.dao');
	expect(h.paid).not.toHaveBeenCalled();
	cleanup();

	[h.at, h.late] = [{}, true];
	render(NewTokenPage);
	await fill();
	await create();
	await waitFor(() => expect(h.paid).toHaveBeenCalledTimes(1));
	await screen.findByText('Creating MYCOIN');
	cleanup();
	render(NewTokenPage);
	await screen.findByText('Creating MYCOIN');
	expect(buttons()).toEqual([]);
	h.at[ASK] = { step: 'approval' };
	await waitFor(() => expect(screen.getByText('MYCOIN waits for magi.dao')).toBeTruthy(), {
		timeout: 8000
	});
	expect(h.paid).toHaveBeenCalledTimes(1);
}, 20_000);

it('is taken back with one click, and says where the money is', async () => {
	h.mine = [{ name: 'mycoin', ask: STAKED, since: 5 }];
	h.at[STAKED] = { step: 'approval' };
	h.held = 30_000;
	render(NewTokenPage);
	await fireEvent.click(await screen.findByRole('button', { name: 'Take it back' }));
	await waitFor(() => expect(screen.getByText('You took MYCOIN back')).toBeTruthy(), {
		timeout: 8000
	});
	expect(h.back.mock.calls).toEqual([
		['alice', { name: 'mycoin', contract: STAKED, reason: 'Taken back by its owner.' }]
	]);
	expect(says()).toContain('30.000 HBD are on their way back');
}, 12_000);

it('says why magi.dao said no, and fills the form in for another try', async () => {
	h.mine = [{ name: 'mycoin', ask: STAKED, since: 5 }];
	h.at[STAKED] = { step: 'declined', why: 'No website.' };
	h.held = 0;
	render(NewTokenPage);
	await screen.findByText('magi.dao said no to MYCOIN');
	expect(says()).toContain('"No website." Everything you paid is back in your Hive wallet.');
	await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
	expect(buttons()).toContain('Create MYCOIN (30.000 HBD)');
	expect((screen.getByLabelText(/^Maximum supply/) as HTMLInputElement).value).toBe('1000');
	await create();
	await waitFor(() => expect(h.paid).toHaveBeenCalledTimes(1));
	expect(h.paid.mock.calls[0][1]).toEqual({ name: 'mycoin', ask: STAKED });
});

it('shows two with the same numbers, and the one step that is left', async () => {
	h.mine = [
		{ name: 'aaa', ask: ASK, since: 5 },
		{ name: 'bbb', ask: ASK, since: 4 }
	];
	h.at[ASK] = { step: 'done' };
	render(NewTokenPage);
	await screen.findByText('AAA is on OsaSwap');
	const links = screen.getAllByRole('link', { name: 'Add the first liquidity' });
	expect(links.map((l) => l.getAttribute('href'))).toEqual([
		'/pools?kind=custom&add=aaa',
		'/pools?kind=custom&add=bbb'
	]);
	cleanup();
	h.at[ASK] = { step: 'over' }; // traded: nothing left to say, the form is there at once
	render(NewTokenPage);
	await screen.findByLabelText(/^Symbol/);
	expect(buttons()).not.toContain('Make another token');
});

it('is closed until the DAO opened it', async () => {
	h.mover = '';
	render(NewTokenPage);
	await screen.findByText('Listing new tokens is not open yet.');
	expect(buttons()).toEqual([]);
});
