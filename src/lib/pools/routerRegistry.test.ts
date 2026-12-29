/**
 * Tests for the router-registration check that gates swaps and Add liquidity.
 *
 * The distinction this encodes: a pool contract works when called DIRECTLY —
 * mainnet's HBD:LASSECASH pool was seeded that way and holds real funds — but
 * everything OsaSwap does goes through the DEX router, which can only reach
 * pools registered in its own state. So "the pool exists and has liquidity" is
 * no evidence at all that we can deposit into it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const queryOnceMock = vi.fn();
vi.mock('$lib/queryOnce', () => ({
	queryOnce: (...args: unknown[]) => queryOnceMock(...args)
}));
vi.mock('$houdini', () => ({
	GetStateByKeysStore: class {},
	SimulateContractCallsStore: class Simulate {}
}));
const vscQueryMock = vi.fn();
vi.mock('$lib/vscQuery', () => ({ vscQuery: (...args: unknown[]) => vscQueryMock(...args) }));
vi.mock('../../client', () => ({
	DEX_ROUTER_CONTRACT_ID: 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45'
}));

const { fetchRouterRegistrations, registrationHint, registrationLabel, routerPoolFor } =
	await import('./routerRegistry');

const ROUTER = 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45';
const HIVE_POOL = 'vsc1BoaniA5HW56GuQy6pVdoZfMcVaaDfnC8kp';
const LASSE_POOL = 'vsc1BrBFAwZ3Mr8L4ijRqT9RPEPvhK9FWDaYSr';

const HIVE_QUERY = { contractId: HIVE_POOL, symbols: ['hbd', 'hive'] as [string, string] };
const LASSE_QUERY = { contractId: LASSE_POOL, symbols: ['hbd', 'lassecash'] as [string, string] };

/** Mainnet's router state, 2026-09-09: natives registered, LASSECASH not. */
const MAINNET_STATE = {
	'asset-hbd': '{"chain":"HIVE","decimals":3}',
	'asset-hive': '{"chain":"HIVE","decimals":3}',
	'asset-lassecash': null,
	'pool-hbd-hive': HIVE_POOL,
	'pool-hbd-lassecash': null
};

function mockRouter(state: Record<string, string | null>) {
	queryOnceMock.mockResolvedValue({ data: { getStateByKeys: state } });
}

beforeEach(() => mockRouter(MAINNET_STATE));
afterEach(() => queryOnceMock.mockReset());

describe('fetchRouterRegistrations', () => {
	it('reproduces mainnet: the native pool routes, the custom one does not', async () => {
		const regs = await fetchRouterRegistrations([HIVE_QUERY, LASSE_QUERY]);
		expect(regs.get(HIVE_POOL)?.registered).toBe(true);
		expect(regs.get(LASSE_POOL)?.registered).toBe(false);
		expect(regs.get(LASSE_POOL)?.missing).toBe('register_token');
	});

	it('reads every pool in one batched call', async () => {
		await fetchRouterRegistrations([HIVE_QUERY, LASSE_QUERY]);
		expect(queryOnceMock).toHaveBeenCalledTimes(1);
		const vars = queryOnceMock.mock.calls[0][1].variables;
		expect(vars.contractId).toBe(ROUTER);
		// Deduplicated: `asset-hbd` is shared by both pairs.
		expect(vars.keys).toEqual([
			'asset-hbd',
			'asset-hive',
			'pool-hbd-hive',
			'asset-lassecash',
			'pool-hbd-lassecash',
			'lst-tok-lassecash'
		]);
	});

	it('reports register_pool when the assets are known but the pool is not', async () => {
		mockRouter({ ...MAINNET_STATE, 'asset-lassecash': '{"chain":"MAGI","decimals":8}' });
		const regs = await fetchRouterRegistrations([LASSE_QUERY]);
		expect(regs.get(LASSE_POOL)).toEqual({ registered: false, missing: 'register_pool' });
	});

	it('rejects a pool the router routes elsewhere for the same pair', async () => {
		mockRouter({
			...MAINNET_STATE,
			'asset-lassecash': '{"chain":"MAGI","decimals":8}',
			'pool-hbd-lassecash': 'vsc1BdifferentPoolEntirely'
		});
		const regs = await fetchRouterRegistrations([LASSE_QUERY]);
		expect(regs.get(LASSE_POOL)).toEqual({ registered: false, missing: 'pool_mismatch' });
	});

	it('treats every pool as unroutable when the read fails', async () => {
		queryOnceMock.mockRejectedValue(new Error('node down'));
		const regs = await fetchRouterRegistrations([HIVE_QUERY, LASSE_QUERY]);
		expect(regs.get(HIVE_POOL)?.registered).toBe(false);
		expect(regs.get(LASSE_POOL)?.registered).toBe(false);
	});

	// The bug this pins: a node that cannot serve contract state answers the
	// query without throwing, so the failure used to arrive as `{}` — every key
	// merely absent — and pools that ARE registered on mainnet were reported as
	// needing `register_token`. The UI then stated that as a fact about the
	// chain and told the user to wait for the Magi team.
	it('reports unreadable, NOT register_token, when the node answers with null', async () => {
		queryOnceMock.mockResolvedValue({ data: { getStateByKeys: null } });
		const regs = await fetchRouterRegistrations([HIVE_QUERY, LASSE_QUERY]);
		for (const pool of [HIVE_POOL, LASSE_POOL]) {
			expect(regs.get(pool)).toEqual({ registered: false, missing: 'unreadable' });
		}
	});

	it('reports unreadable when the node returns GraphQL errors', async () => {
		queryOnceMock.mockResolvedValue({
			data: null,
			errors: [{ message: 'invalid cid: cid too short' }]
		});
		const regs = await fetchRouterRegistrations([HIVE_QUERY]);
		expect(regs.get(HIVE_POOL)?.missing).toBe('unreadable');
	});

	// The other half of the distinction: a node that DOES answer, with a null
	// for a key it genuinely does not hold, is a real answer about the chain —
	// that one really is `register_token`, and the test above must not have
	// made every absence look like a connection problem.
	it('still calls a per-key null what it is: a missing registration', async () => {
		const regs = await fetchRouterRegistrations([LASSE_QUERY]);
		expect(regs.get(LASSE_POOL)?.missing).toBe('register_token');
	});

	it('does not mistake an empty router for an unreadable one', async () => {
		// A router with no registrations at all answers `{}` — legitimately, on
		// a fresh chain. Only a null/absent TOP-LEVEL result is a failed read.
		queryOnceMock.mockResolvedValue({ data: { getStateByKeys: {} } });
		const regs = await fetchRouterRegistrations([HIVE_QUERY]);
		expect(regs.get(HIVE_POOL)?.missing).toBe('register_token');
	});

	it('makes no call for an empty list', async () => {
		expect((await fetchRouterRegistrations([])).size).toBe(0);
		expect(queryOnceMock).not.toHaveBeenCalled();
	});
});

/** A token its owner listed. The router answers for itself, in a dry run. */
describe('self-listed tokens', () => {
	const LEO_POOL = 'vsc1LeoPool';
	const LEO = { contractId: LEO_POOL, symbols: ['hbd', 'leo'] as [string, string] };
	const state = (row: string) => ({
		'asset-hbd': '{}',
		'asset-leo': '{}',
		'pool-hbd-leo': LEO_POOL,
		'lst-tok-leo': row
	});
	/** Answers by store, in the shapes the node gives. */
	function chain(row: string, refusal: string | null | Error, queued: string[] = []) {
		queryOnceMock.mockImplementation(async (store: object) => {
			if (store.constructor.name === 'Simulate') {
				if (refusal instanceof Error) throw refusal;
				return { data: { simulateContractCalls: [{ err_msg: refusal }] } };
			}
			return { data: { getStateByKeys: state(row) } };
		});
		vscQueryMock.mockResolvedValue({
			findPendingContractUpdates: queued.map((activation_ts) => ({ activation_ts }))
		});
	}
	const ask = async () => (await fetchRouterRegistrations([LEO])).get(LEO_POOL);
	const listing = { live: true, token: 'vsc1Leo', pool: LEO_POOL };

	it('is open when the router says nothing about the listing', async () => {
		// The dry run has no HBD to spend, so it fails anyway: later, elsewhere.
		chain(`1|vsc1Leo|${LEO_POOL}`, 'error pre-funding asset to dex: insufficient balance');
		expect(await ask()).toEqual({ registered: true, missing: undefined, from: undefined, listing });
	});

	it('is stopped, with the date, once other code is queued', async () => {
		chain(
			`1|vsc1Leo|${LEO_POOL}`,
			'token contract vsc1Leo has code that is not approved, running, past or queued',
			['2026-12-25T10:00:00']
		);
		const reg = await ask();
		expect(reg).toEqual({
			registered: false,
			missing: 'other_code',
			from: '2026-12-25T10:00:00',
			listing
		});
		expect(registrationLabel(reg)).toBe('new code');
		expect(registrationHint(reg, 'LEO:HBD')).toMatch(/take it out before then/);
	});

	it('names no date when the code runs already', async () => {
		chain(`1|vsc1Leo|${LEO_POOL}`, 'pool contract x has code that is not approved, running');
		const reg = await ask();
		expect(reg?.missing).toBe('other_code');
		expect(registrationHint(reg, 'LEO:HBD')).not.toMatch(/before then|starts running/);
	});

	it('shows a suspended token as such, without asking', async () => {
		chain(`0|vsc1Leo|${LEO_POOL}`, new Error('must not be asked'));
		const reg = await ask();
		expect(reg?.missing).toBe('suspended');
		expect(registrationHint(reg, 'LEO:HBD')).toContain('still take your liquidity out');
	});

	it('claims nothing when the router cannot be asked', async () => {
		chain(`1|vsc1Leo|${LEO_POOL}`, new Error('node down'));
		expect((await ask())?.missing).toBe('unreadable');
	});

	/** `n` listed tokens. All run the same two builds, but for what `other` has. */
	function many(n: number, other: Record<string, string[]> = {}, builds = true) {
		const list = Array.from({ length: n }, (_, i) => `t${i}`);
		const rows: Record<string, string> = { 'asset-hbd': '{}' };
		for (const t of list)
			Object.assign(rows, {
				[`asset-${t}`]: '{}',
				[`pool-hbd-${t}`]: `pool-${t}`,
				[`lst-tok-${t}`]: `1|tok-${t}|pool-${t}`
			});
		const asked: string[] = [];
		let most = 0;
		queryOnceMock.mockImplementation(async (store: object, { variables: v }) => {
			if (store.constructor.name === 'Simulate') {
				const t = JSON.parse(v.input.calls[0].payload).asset_out;
				asked.push(t);
				const err_msg = other[`tok-${t}`] ? 'token contract has code that is not approved' : null;
				return { data: { simulateContractCalls: [{ err_msg }] } };
			}
			most = Math.max(most, v.keys.length);
			return {
				data: { getStateByKeys: Object.fromEntries(v.keys.map((k: string) => [k, rows[k]])) }
			};
		});
		vscQueryMock.mockImplementation(async (query: string, v: Record<string, string>) => {
			if (query.includes('QueuedCode')) return { findPendingContractUpdates: [] };
			if (!builds) throw new Error('node down');
			const ids = Object.entries(v);
			most = Math.max(most, ids.length * 2);
			return Object.fromEntries(
				ids.map(([i, id]) => [
					i.replace('i', 'c'),
					(other[id] ?? [id.startsWith('tok') ? 'token1' : 'pool1']).map((code) => ({ code }))
				])
			);
		});
		const pools = list.map((t) => ({
			contractId: `pool-${t}`,
			symbols: ['hbd', t] as [string, string]
		}));
		return { asked, most: () => most, run: () => fetchRouterRegistrations(pools) };
	}

	it('asks once for all that run the same code, and never more than a node takes', async () => {
		const m = many(120);
		const regs = await m.run();
		expect([...regs.values()].every((r) => r.registered)).toBe(true);
		expect(regs.size).toBe(120);
		expect(m.asked).toHaveLength(1);
		expect(m.most()).toBeLessThanOrEqual(100);
	});

	it('asks by itself for one that ever had other code, and stops only that one', async () => {
		const m = many(60, { 'tok-t7': ['token1', 'strange'] });
		const regs = await m.run();
		expect(m.asked.sort()).toEqual(['t0', 't7']);
		const stopped = [...regs].filter(([, r]) => !r.registered);
		expect(stopped.map(([id, r]) => [id, r.missing])).toEqual([['pool-t7', 'other_code']]);
	});

	it('asks for each when the builds cannot be read', async () => {
		const m = many(3, {}, false);
		await m.run();
		expect(m.asked.sort()).toEqual(['t0', 't1', 't2']);
	});

	it('asks nothing for a token the router owner registered', async () => {
		mockRouter({ 'asset-hbd': '{}', 'asset-leo': '{}', 'pool-hbd-leo': LEO_POOL });
		expect(await ask()).toEqual({ registered: true });
		expect(queryOnceMock).toHaveBeenCalledTimes(1);
	});
});

describe('registrationHint', () => {
	it('is empty for a routable pool', () => {
		expect(registrationHint({ registered: true }, 'HBD:HIVE')).toBe('');
		expect(registrationHint(undefined, 'HBD:HIVE')).toBe('');
	});

	it('names the pair and the missing step', () => {
		const hint = registrationHint(
			{ registered: false, missing: 'register_token' },
			'HBD:LASSECASH'
		);
		expect(hint).toContain('HBD:LASSECASH');
		expect(hint).toContain('register_token');
	});

	it('explains a mismatch differently from a plain omission', () => {
		const hint = registrationHint({ registered: false, missing: 'pool_mismatch' }, 'HBD:LASSECASH');
		expect(hint).toContain('not the pool the DEX routes');
	});

	it('closes every hint by saying who resolves it', () => {
		for (const missing of ['register_token', 'register_pool', 'pool_mismatch'] as const) {
			expect(registrationHint({ registered: false, missing }, 'HBD:LASSECASH')).toMatch(
				/The Magi team will take care for that\.$/
			);
		}
	});

	// Waiting for the Magi team is the one thing that cannot help when the
	// problem is this device's connection to a node.
	it('does not promise an operator fix for a read that failed locally', () => {
		const hint = registrationHint({ registered: false, missing: 'unreadable' }, 'HBD:HIVE');
		expect(hint).not.toContain('Magi team');
		expect(hint).toContain('HBD:HIVE');
		expect(hint).toContain('could not reach');
		expect(hint).toMatch(/not\s+a problem with the pool/);
	});
});

describe('registrationLabel', () => {
	it('claims nothing about the chain when the router could not be read', () => {
		expect(registrationLabel({ registered: false, missing: 'unreadable' })).toBe('unverified');
	});

	it('says "not on dex" only for what the router actually answered', () => {
		for (const missing of ['register_token', 'register_pool', 'pool_mismatch'] as const) {
			expect(registrationLabel({ registered: false, missing })).toBe('not on dex');
		}
	});
});

/**
 * Pricing asks for one pool key per pair, and a wallet holding three custom
 * tokens asked for three single keys of the same contract a millisecond apart.
 */
describe('routerPoolFor', () => {
	beforeEach(() => queryOnceMock.mockReset());

	it('pairs asked for in the same turn go out as ONE read', async () => {
		queryOnceMock.mockResolvedValue({
			data: {
				getStateByKeys: {
					'pool-hbd-lassecash': LASSE_POOL,
					'pool-3sp-hbd': HIVE_POOL,
					'pool-hbd-starpro': '   ' // registered empty: no pool
				}
			}
		});
		const [lasse, sp3, starpro] = await Promise.all([
			routerPoolFor('hbd', 'lassecash'),
			routerPoolFor('3sp', 'hbd'),
			routerPoolFor('starpro', 'hbd')
		]);
		expect(queryOnceMock).toHaveBeenCalledTimes(1);
		expect(queryOnceMock.mock.calls[0][1].variables.keys.sort()).toEqual([
			'pool-3sp-hbd',
			'pool-hbd-lassecash',
			'pool-hbd-starpro'
		]);
		expect(lasse).toBe(LASSE_POOL);
		expect(sp3).toBe(HIVE_POOL);
		expect(starpro).toBeNull();
	});

	it('the same pair twice is asked once and answered twice', async () => {
		queryOnceMock.mockResolvedValue({
			data: { getStateByKeys: { 'pool-hbd-lassecash': LASSE_POOL } }
		});
		const both = await Promise.all([
			routerPoolFor('hbd', 'lassecash'),
			routerPoolFor('lassecash', 'hbd') // same pair, written the other way
		]);
		expect(queryOnceMock).toHaveBeenCalledTimes(1);
		expect(both).toEqual([LASSE_POOL, LASSE_POOL]);
	});

	it('a later call is a new read: nothing is cached', async () => {
		queryOnceMock.mockResolvedValue({
			data: { getStateByKeys: { 'pool-hbd-lassecash': LASSE_POOL } }
		});
		await routerPoolFor('hbd', 'lassecash');
		await routerPoolFor('hbd', 'lassecash');
		expect(queryOnceMock).toHaveBeenCalledTimes(2);
	});

	it('a read that failed is undefined for every waiter, not "no pool"', async () => {
		// `null` would read as "the router cannot swap this pair" and stop a
		// swap that is perfectly fine; `undefined` means "could not be read".
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		queryOnceMock.mockRejectedValue(new Error('node down'));
		const both = await Promise.all([
			routerPoolFor('hbd', 'lassecash'),
			routerPoolFor('3sp', 'hbd')
		]);
		expect(both).toEqual([undefined, undefined]);
		warn.mockRestore();
	});

	it('a value that is no text is no pool, and holds up nobody else in the batch', async () => {
		queryOnceMock.mockResolvedValue({
			data: { getStateByKeys: { 'pool-3sp-hbd': 7, 'pool-hbd-lassecash': LASSE_POOL } }
		});
		const got = await Promise.all([routerPoolFor('3sp', 'hbd'), routerPoolFor('hbd', 'lassecash')]);
		expect(got).toEqual([null, LASSE_POOL]);
	});

	it('a key the router does not hold is null, not undefined', async () => {
		queryOnceMock.mockResolvedValue({ data: { getStateByKeys: {} } });
		expect(await routerPoolFor('hbd', 'nosuch')).toBeNull();
	});
});
