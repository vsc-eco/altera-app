/** Who may answer for magi.dao, what is waiting, and what is signed. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const chain = vi.hoisted(() => ({
	router: {} as Record<string, string>,
	rows: [] as object[],
	down: false,
	facts: null as null | { migrated: boolean },
	reserved: '',
	auths: { weight_threshold: 2, account_auths: [] as Array<[string, number]> },
	paid: null as null | { block: number; orders?: Record<string, number> }
}));
vi.mock('$lib/migrate/files', () => ({
	fetchPaid: async () => {
		if (!chain.paid) throw new Error('away');
		return chain.paid;
	}
}));
vi.mock('$lib/indexer/query', () => ({
	hasuraQueryRaw: async () =>
		chain.down
			? { data: null, errors: [{ message: '502' }] }
			: { data: { dex_listings: chain.rows }, errors: null }
}));
vi.mock('$lib/magiTransactions/dhive', () => ({
	DHive: { database: { getAccounts: async () => [{ active: chain.auths }] } }
}));
vi.mock('$lib/migrate/state', () => ({
	contracts: async () => ({ rows: [{ id: 'router', owner: 'hive:magi.dao' }] }),
	readState: async (id: string, keys: string[]) =>
		id === 'router'
			? Object.fromEntries(keys.map((k) => [k, chain.router[k]]))
			: id === 'list'
				? { [keys[0]]: chain.reserved }
				: { token_name: 'My coin' }
}));
vi.mock('$lib/pools/listing', async (real) => ({
	...(await real<typeof import('$lib/pools/listing')>()),
	fetchTokenFacts: async () => chain.facts
}));
vi.mock('$houdini', () => ({
	GetStateByKeysStore: class {},
	SimulateContractCallsStore: class {}
}));
vi.mock('$lib/queryOnce', () => ({ queryOnce: vi.fn() }));
vi.mock('$lib/vscQuery', () => ({ vscQuery: vi.fn() }));
vi.mock('../../client', () => ({
	DEX_ROUTER_CONTRACT_ID: 'router',
	vscNetworkId: 'vsc-mainnet',
	getHbdAssetName: () => 'HBD',
	getHiveAssetName: () => 'HIVE'
}));
const tried = vi.hoisted(() => ({ refused: [''], have: 50_000 }));
const sign = vi.hoisted(() => vi.fn());
vi.mock('$lib/magiTransactions/contractCalls', async (real) => ({
	...(await real<typeof import('$lib/magiTransactions/contractCalls')>()),
	tryOut: async () => ({ used: [1000], need: [1301], block: 1, ...tried }),
	signHive: sign
}));
vi.mock('$lib/magiTransactions/needs', () => ({
	enoughRc: async () => {},
	enoughHiveRoom: async () => {},
	nodeIsCurrent: async () => {}
}));

const { answer, approve, decline, deskOf, fetchAsked, fetchOne, notYet, reasonProblem, suspend } =
	await import('./approvals');
const keychain = { getCurrentProvider: () => 'keychain' } as never;
const coin = { name: 'mycoin', token: 'vscT' } as never;

beforeEach(() => {
	chain.router = {};
	[chain.down, chain.facts, chain.paid] = [false, null, null];
	chain.auths = {
		weight_threshold: 2,
		account_auths: [
			['lordbutterfly', 1],
			['milo-hpr', 1],
			['tibfox.vsc', 1]
		]
	};
	Object.assign(tried, { refused: [''], have: 50_000 });
	sign.mockReset().mockResolvedValue('tx1');
});

describe('who answers', () => {
	it('knows the account itself, a member, and everybody else', async () => {
		expect(await deskOf('magi.dao')).toMatchObject({ mine: 'alone', others: [] });
		expect(await deskOf('milo-hpr')).toEqual({
			owner: 'magi.dao',
			mine: 'shared',
			others: ['lordbutterfly', 'tibfox.vsc']
		});
		expect((await deskOf('mallory')).mine).toBe('no');
		expect((await deskOf(undefined)).mine).toBe('no');
		chain.auths.weight_threshold = 1;
		expect((await deskOf('milo-hpr')).mine).toBe('alone');
	});
});

describe('what is waiting', () => {
	it('shows some, says how many more there are, and finds the others by name', async () => {
		chain.rows = Array.from({ length: 50 }, (_, i) => ({
			name: `coin${i}`,
			token_contract_id: 'T',
			state: 'live'
		}));
		chain.router = Object.fromEntries(chain.rows.map((_, i) => [`lst-tok-coin${i}`, '1|T|P']));
		const all = await fetchAsked();
		expect([all.rows.length, all.more]).toEqual([40, 10]);
		const one = await fetchAsked(' COIN49');
		expect([one.rows.map((r) => r.name), one.more]).toEqual([['coin49'], 0]);
	});

	it('knows a token by its symbol on Hive Engine, with the dot our names lack', async () => {
		chain.router = { 'lst-he': 'list' };
		expect((await fetchOne('leo', 'T')).heSymbol).toBeUndefined();
		[chain.facts, chain.reserved] = [{ migrated: true }, 'leo.tokens'];
		expect(await fetchOne('leo', 'T')).toMatchObject({ title: 'My coin', heSymbol: 'LEO' });
		chain.reserved = 'alice|UTOPIS.COIN';
		expect((await fetchOne('utopiscoin', 'T')).heSymbol).toBe('UTOPIS.COIN');
	});
	it('comes from the router, whatever the indexer says, waiting ones first', async () => {
		const row = (name: string, state: string) => ({ name, token_contract_id: `T${name}`, state });
		chain.rows = [
			row('live', 'live'),
			row('done', 'pending'), // approved a moment ago
			row('new', 'pending'),
			row('btc', 'pending'),
			row('no', 'declined'),
			row('gone', 'pending') // another token got the name
		];
		chain.router = {
			'lst-tok-live': '1|Tlive|P',
			'lst-tok-done': '1|Tdone|',
			'lst-pend-new-Tnew': '1',
			'lst-pend-btc-Tbtc': '1',
			'lst-block-btc': '1',
			'lst-no-no-Tno': 'No website.',
			'lst-pend-gone-Tgone': '1',
			'lst-tok-gone': '1|Tother|'
		};
		const { rows, more } = await fetchAsked();
		expect(rows.map((r) => [r.name, r.state, r.bigCoin])).toEqual([
			['done', 'live', false],
			['new', 'pending', false],
			['btc', 'pending', true],
			['live', 'live', false],
			['no', 'declined', false]
		]);
		expect(rows[4].reason).toBe('No website.');
		expect(more).toBe(0);
		chain.down = true; // is not "nothing is waiting"
		await expect(fetchAsked()).rejects.toThrow('The indexer did not answer.');
	});
});

describe('a new token that is made after a yes', () => {
	const ask = 'hive:alice:3:1000000:250000:28:4:My coin: the best';
	const memo = `New token mycoin ${ask}`;
	const one = (token = ask) => fetchOne('mycoin', token);

	it('shows what was asked for, and a yes only once it is paid', async () => {
		chain.router = { [`lst-pend-mycoin-${ask}`]: '1' };
		const a = await one();
		expect(a).toMatchObject({
			state: 'pending',
			title: 'My coin: the best',
			facts: { owner: 'alice', migrated: false, supply: 250000n, mintable: 750000n, decimals: 3 },
			wish: { wanted: { days: 28, parts: 4 }, paid: null }
		});
		expect(notYet(a)).toContain('cannot be read');
		chain.paid = { block: 9 }; // of a mover that does not know new tokens yet
		expect(notYet(await one())).toContain('not paid');
		chain.paid = { block: 9, orders: { [memo]: 20_000 } }; // enough only without staking
		expect(notYet(await one())).toContain('not paid');
		chain.paid = { block: 9, orders: { [memo]: 30_000 } };
		expect(notYet(await one())).toBe('');
		expect(JSON.parse(approve(await one()).payload)).toEqual({ name: 'mycoin', contract: ask });
	});

	it('knows where it stands after the answer', async () => {
		chain.router = { [`lst-no-mycoin-${ask}`]: 'No website.' };
		expect(await one()).toMatchObject({ state: 'declined', reason: 'No website.' });
		chain.router = { 'lst-yes-mycoin': ask };
		expect((await one()).state).toBe('making');
		// Another one was faster.
		chain.router = { 'lst-yes-mycoin': 'hive:bob:0:1:1:0:0:B', [`lst-pend-mycoin-${ask}`]: '1' };
		expect((await one()).state).toBe('taken');
		chain.router = { 'lst-tok-mycoin': '1|vscT|', [`lst-pend-mycoin-${ask}`]: '1' };
		expect((await one()).state).toBe('taken');
	});

	it('does not offer a yes to what cannot be made', async () => {
		const odd = 'hive:alice:99:1:2:0:0:X';
		chain.router = { [`lst-pend-mycoin-${odd}`]: '1' };
		chain.paid = { block: 9, orders: { [`New token mycoin ${odd}`]: 30_000 } };
		expect(notYet(await one(odd))).toContain('Decline it');
	});

	it('stands in the list with the others', async () => {
		chain.rows = [
			{ name: 'mycoin', token_contract_id: ask, state: 'pending' },
			{ name: 'old', token_contract_id: 'T', state: 'live' }
		];
		chain.router = { [`lst-pend-mycoin-${ask}`]: '1', 'lst-tok-old': '1|T|P' };
		chain.paid = { block: 9, orders: { [memo]: 30_000 } };
		const { rows } = await fetchAsked();
		expect(rows.map((r) => [r.name, r.state, r.wish?.paid])).toEqual([
			['mycoin', 'pending', 30_000],
			['old', 'live', undefined]
		]);
	});
});

describe('the answer', () => {
	const alone = { owner: 'magi.dao', mine: 'alone' as const, others: [] };
	const shared = { owner: 'magi.dao', mine: 'shared' as const, others: ['milo-hpr'] };
	const signed = () => {
		const [[, op]] = sign.mock.lastCall![1];
		return { auths: op.required_auths, ...JSON.parse(op.json) };
	};

	it('is a call of the owner, whoever signs first', async () => {
		expect(await answer(keychain, 'magi.dao', alone, approve(coin))).toBe('tx1');
		expect(signed()).toMatchObject({
			auths: ['magi.dao'],
			caller: 'hive:magi.dao',
			contract_id: 'router',
			action: 'approve_listing',
			payload: '{"name":"mycoin","contract":"vscT"}'
		});
		sign.mockResolvedValue(undefined); // Keychain passed it on, there is no transaction yet
		const no = decline(coin, '  No website.\nWrite to us. ');
		expect(await answer(keychain, 'lordbutterfly', shared, no)).toBeUndefined();
		expect(signed()).toMatchObject({ auths: ['magi.dao'], action: 'decline_listing' });
		expect(JSON.parse(signed().payload).reason).toBe('No website. Write to us.');
		expect(suspend(coin, true).payload).toBe('{"name":"mycoin","suspended":true}');
	});

	it('is not signed when the router would refuse, or magi.dao has no RC', async () => {
		tried.refused = ['no pending listing for mycoin by this contract'];
		await expect(answer(keychain, 'magi.dao', alone, approve(coin))).rejects.toHaveProperty(
			'title'
		);
		Object.assign(tried, { refused: [''], have: 1400 });
		await expect(answer(keychain, 'milo-hpr', shared, approve(coin))).rejects.toMatchObject({
			title: '@magi.dao has 1,400 RC on Magi, and this needs 1,401.',
			fix: { kind: 'open', href: '/transfer' }
		});
		expect(sign).not.toHaveBeenCalled();
	});

	it('says how to switch on what two signatures need', async () => {
		const other = { getCurrentProvider: () => 'hiveauth' } as never;
		await expect(answer(other, 'milo-hpr', shared, approve(coin))).rejects.toMatchObject({
			title: expect.stringContaining('Hive Keychain only')
		});
		sign.mockRejectedValue(new Error('missing required active authority:Missing Active Authority'));
		await expect(answer(keychain, 'lordbutterfly', shared, approve(coin))).rejects.toMatchObject({
			message: expect.stringContaining('Settings, then Multisig')
		});
	});

	it('takes a reason the router takes', () => {
		expect(reasonProblem('No website.')).toBe('');
		expect(reasonProblem('  ')).not.toBe('');
		expect(reasonProblem('a|b')).toContain('"|"');
		expect(reasonProblem('ž')).toContain('"ž"');
		expect(reasonProblem('x'.repeat(280))).toBe('');
		expect(reasonProblem('x'.repeat(281))).toContain('281');
	});
});
