/** The form behind "Deploy": staking yes or no, and what each choice costs (owner 28.12). */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	own: [] as { id: string; symbol: string }[],
	step: 'deploy_token',
	stake: undefined as string | undefined,
	/** Who signs, and what: the chain moves on with each. */
	log: [] as string[],
	no: '',
	deploy: vi.fn(async (_w: unknown, _me: string, kind: string, ..._rest: unknown[]) => {
		if (h.no === kind) throw new Error('user rejected');
		h.log.push(`deploy ${kind}`);
		if (kind === 'new') h.step = 'init_token';
		if (kind === 'stake') h.stake = 'vscS';
		if (kind === 'pool') h.step = 'init_pool';
	}),
	sent: vi.fn(async (_auth: unknown, calls: { action: string }[]) => {
		h.log.push(calls.map((c) => c.action).join('+'));
		if (h.step === 'init_token') {
			h.own = [{ id: 'vscT', symbol: 'MYCOIN' }, ...h.own];
			h.step = 'approval';
		} else h.step = h.step === 'init_pool' ? 'done' : 'approval';
	})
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
vi.mock('$lib/migrate/calls', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/migrate/calls')>()),
	deployBuild: h.deploy
}));
vi.mock('$lib/magiTransactions/contractCalls', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/contractCalls')>()),
	sendCalls: h.sent
}));
vi.mock('./state', async (importOriginal) => ({
	...(await importOriginal<typeof import('./state')>()),
	nameProblem: async () => '',
	ownTokens: async () => h.own,
	readNewToken: async (own: { id: string } | null, _: string, staking = false) => {
		if (own) return { step: h.step, name: 'mycoin', token: own.id, pool: 'vscP' };
		if (h.step !== 'init_token') return { step: 'deploy_token', name: '' };
		const needs = staking && !h.stake;
		return { step: needs ? 'deploy_stake' : h.step, name: '', token: 'vscT', stake: h.stake };
	}
}));

const { default: NewTokenPage } = await import('./NewTokenPage.svelte');

beforeEach(() => {
	(window as unknown as { HTMLDialogElement: { prototype: object } }).HTMLDialogElement ??=
		class {} as never;
	localStorage.clear();
	Object.assign(h, { own: [], step: 'deploy_token', stake: undefined, log: [], no: '' });
	for (const f of [h.deploy, h.sent]) f.mockClear();
});
afterEach(cleanup);

const paid = (label: string) =>
	[...document.querySelectorAll('.row')]
		.find((r) => r.querySelector('.label')?.textContent?.trim().startsWith(label))
		?.querySelector('.value')
		?.textContent?.trim();
const type = (label: RegExp, value: string) =>
	fireEvent.input(screen.getByLabelText(label), { target: { value } });
async function fill(staking = false) {
	await waitFor(() => expect(screen.getByLabelText(/^Symbol/)).toBeTruthy());
	await type(/^Symbol/, 'MYCOIN');
	await type(/^Name/, 'My coin');
	await type(/^Maximum supply/, '1000');
	if (staking) await fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
}
/** The buttons of the card, without staking yes or no. */
const buttons = () => screen.queryAllByRole('button').map((b) => b.textContent?.trim());

it('names every fee before the first signature, 10 more with staking', async () => {
	render(NewTokenPage);
	await fill();
	expect([paid('Token contract'), paid('Staking contract')]).toEqual(['10.000 HBD', undefined]);
	expect(paid('Pool, once magi.dao')).toBe('10.000 HBD');
	expect(screen.getByRole('button', { name: 'Create MYCOIN (10.000 HBD)' })).toBeTruthy();
	await fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
	expect([paid('Token contract'), paid('Staking contract')]).toEqual(['10.000 HBD', '10.000 HBD']);
	expect(screen.getByRole('button', { name: 'Create MYCOIN (20.000 HBD)' })).toBeTruthy();
	expect(screen.getByLabelText(/^Days to unstake/)).toBeTruthy();
});

it.each([
	[false, 1, ['deploy new', 'init+list_token']],
	[true, 2, ['deploy new', 'deploy stake', 'init+open_stake+list_token']]
])('takes one click up to the question to magi.dao (staking: %s)', async (staking, fees, all) => {
	render(NewTokenPage);
	await fill(staking);
	await fireEvent.click(screen.getByRole('button', { name: /^Create MYCOIN/ }));
	await waitFor(() => expect(screen.getByText('MYCOIN is made')).toBeTruthy());
	expect(h.log).toEqual(all);
	// The money for both is looked for before the first is paid.
	expect(h.deploy.mock.calls[0].at(-1)).toBe(fees);
	expect(buttons()).toEqual([]);
});

it('sends the logo along with the last signature, and none without one', async () => {
	const LOGO = 'data:image/png;base64,QUJD';
	localStorage.setItem(
		`new-token-form:${(await import('../../client')).vscNetworkId}:alice`,
		JSON.stringify({ logo: LOGO })
	);
	render(NewTokenPage);
	await fill();
	expect(document.querySelector('.round img')?.getAttribute('src')).toBe(LOGO);
	await fireEvent.click(screen.getByRole('button', { name: /^Create MYCOIN/ }));
	await waitFor(() => expect(screen.getByText('MYCOIN is made')).toBeTruthy());
	expect(h.log).toEqual(['deploy new', 'init+list_token']);
	const more = (h.sent.mock.calls[0] as unknown[])[2] as [string, { json: string }][];
	expect(more).toHaveLength(1);
	expect(JSON.parse(more[0][1].json)).toMatchObject({ token: 'vscT', image: 'QUJD' });
	cleanup();

	Object.assign(h, { own: [], step: 'deploy_token', log: [] });
	h.sent.mockClear();
	render(NewTokenPage);
	await fill();
	expect(document.querySelector('.round img')).toBeNull(); // the next token starts without
	await fireEvent.click(screen.getByRole('button', { name: /^Create MYCOIN/ }));
	await waitFor(() => expect(h.sent).toHaveBeenCalled());
	expect((h.sent.mock.calls[0] as unknown[])[2]).toEqual([]);
});

it('begins no second token by itself, and opens the pool with one click', async () => {
	h.own = [{ id: 'vscT', symbol: 'MYCOIN' }];
	h.step = 'deploy_pool';
	render(NewTokenPage);
	await fireEvent.click(await screen.findByRole('button', { name: 'Continue with MYCOIN' }));
	await fireEvent.click(await screen.findByRole('button', { name: 'Open the pool (10.000 HBD)' }));
	await waitFor(() => expect(screen.getByText('MYCOIN is on OsaSwap')).toBeTruthy());
	expect(h.log).toEqual(['deploy pool', 'init+list_pool']);
});

it('stops at a no in the wallet, and staking can be left out then', async () => {
	h.no = 'stake';
	render(NewTokenPage);
	await fill(true);
	await fireEvent.click(screen.getByRole('button', { name: 'Create MYCOIN (20.000 HBD)' }));
	const on = await screen.findByRole('button', { name: 'Continue (10.000 HBD)' });
	expect([h.log, paid('Token contract'), paid('Staking contract')]).toEqual([
		['deploy new'],
		undefined,
		'10.000 HBD'
	]);
	await new Promise((r) => setTimeout(r, 1500));
	expect(h.log).toEqual(['deploy new']);
	expect(on.hasAttribute('disabled')).toBe(false);
	await fireEvent.click(screen.getByRole('radio', { name: 'No' }));
	await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
	await waitFor(() => expect(h.log).toEqual(['deploy new', 'init+list_token']));
});

it('opens with the empty form and offers older tokens that are not finished', async () => {
	h.own = [
		{ id: 'vscO', symbol: 'OLD' }, // the node answers newest first
		{ id: 'vscP', symbol: 'OLDER' }
	];
	h.step = 'approval';
	render(NewTokenPage);
	await waitFor(() =>
		expect(
			screen.getAllByRole('button', { name: /^Continue with/ }).map((b) => b.textContent?.trim())
		).toEqual(['Continue with OLD', 'Continue with OLDER'])
	);
	expect(screen.getByLabelText(/^Symbol/)).toBeTruthy();
});
