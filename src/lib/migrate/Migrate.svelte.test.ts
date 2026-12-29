/** The last tab of the header, and what it shows before a token is picked. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { get } from 'svelte/store';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	username: undefined as string | undefined,
	open: true,
	/** Hive Engine: symbol to issuer. */
	issued: {} as Record<string, string>,
	/** Our contract: what this account can sign for, and whether it has begun. */
	can: {} as Record<string, { begun: boolean; done?: boolean }> | null,
	step: 'not_issuer',
	host: 'osaswap.com',
	/** Where the token stands, and what the services say about it. */
	at: {} as Record<string, unknown>,
	status: null as unknown,
	/** Contracts that are paid and not used. */
	free: 0 as number | null,
	signed: [] as unknown[],
	/** What the wallet answers. */
	wallet: async () => 'tx1' as string,
	result: { state: 'pending' } as object
}));
const named = (symbol: string) => ({ symbol, issuer: h.issued[symbol], name: `${symbol} coin` });
vi.mock('$app/state', () => ({
	page: {
		get url() {
			return new URL(`https://${h.host}/migrate`);
		}
	}
}));
vi.mock('$app/navigation', () => ({
	pushState: (url: URL) => history.pushState({}, '', url),
	replaceState: (url: URL) => history.replaceState({}, '', url)
}));
vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () =>
		h.username
			? {
					status: 'authenticated',
					value: {
						did: `hive:${h.username}`,
						username: h.username,
						provider: 'aioha',
						aioha: {}
					}
				}
			: { status: 'none' }
}));
vi.mock('$lib/auth/hive/getProfilePicUrl', () => ({ getProfilePicUrl: async () => null }));
vi.mock('./files', async (importOriginal) => ({
	...(await importOriginal<typeof import('./files')>()),
	filesOpen: () => h.open,
	fetchStatus: async () => h.status
}));
vi.mock('./hiveEngine', async (importOriginal) => ({
	...(await importOriginal<typeof import('./hiveEngine')>()),
	tokensOf: async (me: string) =>
		Object.keys(h.issued)
			.filter((s) => h.issued[s] === me)
			.map(named),
	tokenNamed: async (s: string) => (h.issued[s] ? named(s) : undefined),
	preview: async () => ({
		holders: 1234,
		stakers: 1,
		burned: 0,
		inContracts: 0,
		contracts: [],
		rewards: [],
		starts: [{ pays: 'NEW', staked: 'NEW', units: 36000n, hours: 1, decimals: 3 }],
		others: [],
		asks: 'new:new:36000:1'
	})
}));
const logos = vi.hoisted(() => ({ he: undefined as string | undefined }));
vi.mock('$lib/tokens/migratedIcons', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/tokens/migratedIcons')>()),
	heLogo: async () => logos.he
}));
vi.mock('./budget', () => ({ shortOf: async () => [] }));
vi.mock('$lib/magiTransactions/l2Result', () => ({ awaitL2Result: async () => h.result }));
vi.mock('./calls', async (importOriginal) => ({
	...(await importOriginal<typeof import('./calls')>()),
	send: async (_w: unknown, me: string, c: { action: string }) => {
		h.signed.push([me, c.action]);
		return h.wallet();
	},
	askToMove: async (_w: unknown, me: string, m: { name: string }, asks: string, n: number) => {
		h.signed.push([me, m.name, asks, n]);
		return h.wallet();
	}
}));
vi.mock('./state', async (importOriginal) => ({
	...(await importOriginal<typeof import('./state')>()),
	movable: async () => h.can,
	readMigration: async (symbol: string) => ({
		step: h.step,
		name: symbol.toLowerCase(),
		symbol,
		issuer: h.issued[symbol],
		list: 'vscL',
		...h.at
	}),
	unused: async () => h.free
}));
vi.stubGlobal(
	'fetch',
	vi.fn(async () => new Response('{}'))
);

const { default: MigratePage } = await import('./MigratePage.svelte');
const { default: AltShell } = await import('$lib/redesign/AltShell.svelte');
const { default: Page } = await import('../../routes/(authed)/migrate/+page.svelte');
const { switchUserPanelOpen } = await import('$lib/auth/switchUserStore');

beforeAll(() => {
	(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
});
afterEach(() => {
	cleanup();
	Object.assign(h, { username: undefined, open: true, issued: {}, can: {}, step: 'not_issuer' });
	Object.assign(h, { at: {}, status: null, free: 0, signed: [], result: { state: 'pending' } });
	h.wallet = async () => 'tx1';
	localStorage.clear();
	vi.unstubAllGlobals();
	h.host = 'osaswap.com';
	history.replaceState(null, '', '/migrate');
});

const tabs = () => {
	const { container } = render(AltShell, {
		props: { children: createRawSnippet(() => ({ render: () => '<main>page</main>' })) }
	});
	return [...container.querySelectorAll('header nav a.nav-item')];
};

it.each([undefined, 'tibfox'])('is the last tab of the header (signed in: %s)', (username) => {
	h.username = username;
	const last = tabs().at(-1);
	expect(last?.getAttribute('href')).toBe('/migrate');
	expect(last?.textContent?.trim()).toBe('Migrate from Hive Engine to Magi');
});

it.each([
	['osaswap.com', false],
	['alterawallet.com', false],
	['dev.alterawallet.com', true],
	['dev.osaswap.com', true]
])('before it opens, %s has the tab: %s', (host, shown) => {
	Object.assign(h, { open: false, host });
	expect(tabs().some((t) => t.getAttribute('href') === '/migrate')).toBe(shown);
});

it('asks to connect first, and nothing else', () => {
	render(MigratePage);
	expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
	expect(document.querySelector('ol')).toBeNull();
});

it('says when it is not open yet, before and after the contract is there', async () => {
	h.open = false;
	render(MigratePage);
	expect(screen.getByText('Moving tokens over is not open yet.')).toBeTruthy();
	cleanup();
	Object.assign(h, { open: true, username: 'tibfox', can: null });
	render(MigratePage);
	await waitFor(() => expect(screen.getByText('Moving tokens over is not open yet.')).toBeTruthy());
});

const listed = () =>
	screen
		.getAllByRole('button', { name: / coin/ })
		.map((b) => b.textContent?.replace(/\s+/g, ' ').trim());

it('lists what this account can sign for and has not finished, and nothing else', async () => {
	Object.assign(h, {
		username: 'tibfox',
		issued: { NEW: 'tibfox', HALF: 'tibfox', DONE: 'tibfox', THEIRS: 'leofinance' },
		can: { NEW: { begun: false }, HALF: { begun: true }, DONE: { begun: true, done: true } }
	});
	render(MigratePage);
	await waitFor(() => expect(listed()).toEqual(['NEW NEW coin', 'HALF HALF coin On its way']));
	expect(screen.queryByText('DONE')).toBeNull();
});

it('opens a single token right away, and shows the list when somebody asks for it', async () => {
	Object.assign(h, {
		username: 'tibfox',
		issued: { NEW: 'tibfox', OLD: 'tibfox' },
		step: 'request'
	});
	h.can = { NEW: { begun: false }, OLD: { begun: true, done: true } };
	const before = history.length;
	render(MigratePage);
	await waitFor(() => expect(screen.getByText('Move NEW to Magi')).toBeTruthy());
	expect(location.search).toBe('?token=NEW');
	expect(history.length).toBe(before); // Back leaves the page: there was no list
	await fireEvent.click(screen.getByRole('button', { name: 'Another token' }));
	await waitFor(() => expect(listed()).toEqual(['NEW NEW coin']));
});

it('says it when all are moved, and does not ask for another account', async () => {
	Object.assign(h, { username: 'tibfox', issued: { A1: 'tibfox', B2: 'tibfox' } });
	h.can = { A1: { begun: true, done: true }, B2: { begun: true, done: true } };
	render(MigratePage);
	await waitFor(() => expect(screen.getByText('Your tokens are on Magi')).toBeTruthy());
	expect(screen.getByText('A1, B2')).toBeTruthy();
	expect(screen.queryByText(/authority to move/)).toBeNull();
	expect(screen.queryByRole('button', { name: 'Connect another account' })).toBeNull();
});

it('tells whoever only holds a token that there is nothing to do', async () => {
	render(MigratePage);
	expect(screen.getByText(/You only hold a token\? Then there is nothing to do/)).toBeTruthy();
	cleanup();
	h.username = 'tibfox';
	render(MigratePage);
	await waitFor(() => expect(screen.getByText(/there is nothing to do/)).toBeTruthy());
});

const ask = async (name: string) => {
	await waitFor(() => expect(screen.getByLabelText(/name on Hive Engine/)).toBeTruthy());
	await fireEvent.input(screen.getByLabelText(/name on Hive Engine/), { target: { value: name } });
	await fireEvent.click(screen.getByRole('button', { name: 'Find it' }));
};

it('looks a typed name up, and says who can move it', async () => {
	Object.assign(h, { username: 'tibfox', issued: { LEO: 'leofinance' } });
	render(MigratePage);
	await waitFor(() => expect(screen.getByText(/@tibfox has none. Connect the/)).toBeTruthy());
	expect(get(switchUserPanelOpen)).toBe(false);
	await fireEvent.click(screen.getByRole('button', { name: 'Connect another account' }));
	expect(get(switchUserPanelOpen)).toBe(true);
	await ask(' leo ');
	await waitFor(() => expect(screen.getByText('You cannot move LEO.')).toBeTruthy());
	expect(screen.getByText(/Only @leofinance, who issued this token/)).toBeTruthy();
	await ask('NOSUCH');
	await waitFor(() =>
		expect(screen.getByText('There is no token NOSUCH on Hive Engine.')).toBeTruthy()
	);
	expect(screen.queryByText('You cannot move LEO.')).toBeNull();
});

it('opens a typed name that this account can sign for, and goes back to the list', async () => {
	Object.assign(h, { username: 'tibfox', issued: { LEO: 'leofinance' }, step: 'request' });
	render(MigratePage);
	await ask('LEO');
	await waitFor(() => expect(screen.getByText('Move LEO to Magi')).toBeTruthy());
	expect(location.search).toBe('?token=LEO');
	// One button, no steps, and nothing that looks as if it were loading.
	expect(screen.queryByText(/^Step \d/)).toBeNull();
	expect(screen.getAllByRole('button', { name: /Migrate|Continue|contract|Sign/ })).toHaveLength(1);
	expect(screen.queryByRole('progressbar')).toBeNull();
	await fireEvent.click(screen.getByRole('button', { name: 'Another token' }));
	await waitFor(() => expect(screen.getByLabelText(/name on Hive Engine/)).toBeTruthy());
	expect(location.search).toBe('');
});

it('stays on the page with Back: from a token to the tokens, and forward again', async () => {
	const can = { NEW: { begun: false }, OTHER: { begun: false } };
	const issued = { NEW: 'tibfox', OTHER: 'tibfox' };
	Object.assign(h, { username: 'tibfox', issued, can, step: 'request' });
	render(Page);
	const both = ['NEW NEW coin', 'OTHER OTHER coin'];
	await waitFor(() => expect(listed()).toEqual(both));
	await fireEvent.click(screen.getByRole('button', { name: /NEW coin/ }));
	await waitFor(() => expect(screen.getByText('Move NEW to Magi')).toBeTruthy());
	history.back();
	await waitFor(() => expect(listed()).toEqual(both));
	expect(location.pathname + location.search).toBe('/migrate');
	history.forward();
	await waitFor(() => expect(screen.getByText('Move NEW to Magi')).toBeTruthy());
	expect(location.search).toBe('?token=NEW');
});

it('adds no step for a link that names the token, in any letters', async () => {
	Object.assign(h, { username: 'tibfox', issued: { NEW: 'tibfox' }, step: 'request' });
	history.replaceState(null, '', '/migrate?token=new');
	const before = history.length;
	render(Page);
	await waitFor(() => expect(screen.getByText('Move NEW to Magi')).toBeTruthy());
	expect(history.length).toBe(before);
});

const open = async (at: object = { step: 'request' }) => {
	Object.assign(h, { username: 'tibfox', issued: { NEW: 'tibfox' }, at });
	h.can = { NEW: { begun: false } };
	history.replaceState(null, '', '/migrate?token=NEW');
	const { container } = render(MigratePage);
	await waitFor(() => expect(container.querySelector('.which')).toBeTruthy());
};
const main = () =>
	screen
		.queryAllByRole('button')
		.map((b) => b.textContent?.trim())
		.filter((b) => !['Another token', '', '?'].includes(b ?? ''));
/** What the page's own clock does every six seconds. */
const later = () => vi.advanceTimersByTimeAsync(6500);

describe('one signature', () => {
	beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
	afterEach(() => vi.useRealTimers());

	it('is all there is: then the page only looks on, until the token is there', async () => {
		await open();
		const go = await screen.findByRole('button', { name: 'Migrate (20 HBD)' });
		expect(main()).toEqual(['Migrate (20 HBD)']);
		expect(screen.getByText('1,234')).toBeTruthy();
		expect(screen.getByText('The token, its staking and a trading pool')).toBeTruthy();
		await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.click(go);
		await waitFor(() => expect(h.signed).toHaveLength(1));
		expect(h.signed[0]).toEqual(['tibfox', 'new', 'new:new:36000:1', 2]);
		const stages = [
			[{ step: 'snapshot', block: 9 }, /Reading every balance/],
			[{ step: 'contracts', block: 9 }, /Creating the token/],
			[{ step: 'copying', batch: 3, batches: 140 }, /Giving everybody their tokens: 3 of 140/],
			[{ step: 'copying', batch: 1, batches: 2 }, /Giving everybody their tokens$/],
			[{ step: 'list_token' }, /Putting it on OsaSwap/],
			[{ step: 'pool' }, /Opening its pool/]
		] as const;
		for (const [at, said] of stages) {
			h.at = at;
			await later();
			await waitFor(() => expect(screen.getByText(said)).toBeTruthy());
			expect(screen.getByText('Moving NEW to Magi')).toBeTruthy();
			expect(screen.getByText(/You can close this page/)).toBeTruthy();
			expect(main()).toEqual([]);
		}
		h.at = { step: 'done' };
		await later();
		await waitFor(() => expect(screen.getByText('NEW is on Magi')).toBeTruthy());
		const add = screen.getByRole('link', { name: 'Add the first liquidity' });
		expect(add.getAttribute('href')).toBe('/pools?kind=custom&add=new');
		expect(h.signed).toHaveLength(1);
	});

	it('brings the logo from Hive Engine along, and asks for one only when there is none', async () => {
		logos.he = 'https://files/icons/new.png';
		await open();
		await waitFor(() => expect(screen.getByText('Its logo comes along.')).toBeTruthy());
		expect(document.querySelector('input[type=file]')).toBeNull();
		cleanup();
		logos.he = undefined;
		await open();
		await waitFor(() => expect(screen.getByText('Add a logo')).toBeTruthy());
		expect(screen.queryByText('Its logo comes along.')).toBeNull();
	});

	it('takes the button away until the chain shows it, also in a page opened again', async () => {
		await open();
		const go = await screen.findByRole('button', { name: /^Migrate/ });
		await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.click(go);
		await screen.findByText(/Signed. Waiting for Magi/);
		expect(main()).toEqual([]);
		cleanup();
		await open();
		await screen.findByText(/Signed. Waiting for Magi/);
		expect(main()).toEqual([]);
		// Another browser: the payment on Hive says it.
		cleanup();
		localStorage.clear();
		h.free = null;
		await open();
		await screen.findByText(/Signed. Waiting for Magi/);
		expect(main()).toEqual([]);
		expect(h.signed).toHaveLength(1);
	});

	it('signs nothing when it was paid somewhere else a moment ago', async () => {
		await open();
		const go = await screen.findByRole('button', { name: 'Migrate (20 HBD)' });
		await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
		h.free = null;
		await fireEvent.click(go);
		await screen.findByText(/Signed. Waiting for Magi/);
		expect(h.signed).toEqual([]);
	});

	it('stays where it is after a no in the wallet', async () => {
		h.wallet = async () => {
			throw new Error('user rejected');
		};
		await open();
		const go = await screen.findByRole('button', { name: /^Migrate/ });
		await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.click(go);
		await waitFor(() => expect(h.signed).toHaveLength(1));
		await waitFor(() =>
			expect(main().filter((b) => /Migrate|Try again/.test(b ?? ''))).not.toEqual([])
		);
		expect(screen.getByText('Move NEW to Magi')).toBeTruthy();
	});

	it('costs nothing more when Magi refused what was paid', async () => {
		await open();
		const go = await screen.findByRole('button', { name: /^Migrate/ });
		await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.click(go);
		await screen.findByText(/Signed. Waiting for Magi/);
		Object.assign(h, { free: 2, result: { state: 'failed', error: 'not enough RC' } });
		await later();
		await screen.findByText(/Your payment is not lost/);
		expect(main().some((b) => /HBD\)/.test(b ?? ''))).toBe(false);
	});
});

it.each([
	['voided', { step: 'request', voided: true }, null, /not get the same list/],
	['lapsed', { step: 'request', lapsed: true }, null, /more than a day old/],
	[
		'without an answer',
		{ step: 'snapshot', block: 9 },
		{ request: '9', code: 'old', left: 1 },
		/no quiet minute/
	]
])('asks for one more click, at no cost, when the last one was %s', async (_, at, status, why) => {
	Object.assign(h, { status, free: 2 });
	await open(at);
	expect(await screen.findByRole('button', { name: 'Migrate' })).toBeTruthy();
	expect(screen.getByText(why)).toBeTruthy();
	expect(screen.getByText(/costs nothing more/)).toBeTruthy();
});

it('takes no click before one counts again', async () => {
	const next = Date.now() / 1000 + 3600;
	h.status = { request: '9', code: 'often', left: 0, next };
	await open({ step: 'snapshot', block: 9 });
	const go = await screen.findByRole('button', { name: /^Migrate/ });
	await new Promise((r) => setTimeout(r, 20));
	expect((go as HTMLButtonElement).disabled).toBe(true);
});

it('asks magi.dao again after a no, and that is all', async () => {
	await open({ step: 'declined', why: 'No website.' });
	expect(await screen.findByText(/"No website."/)).toBeTruthy();
	await fireEvent.click(await screen.findByRole('button', { name: 'Ask again' }));
	await waitFor(() => expect(h.signed).toEqual([['tibfox', 'list_token']]));
});
