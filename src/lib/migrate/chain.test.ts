/**
 * The site against what the contracts really store. The fixture is written by the
 * contracts themselves (he-migration, test/site_test.go), with every key the site
 * asks for: a key it does not hold fails the test.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import chain from './fixture/chain.json';

type Stage = {
	step: string;
	state: Record<string, Record<string, string | null>>;
	contracts: Array<{ id: string; code: string; owner: string }>;
};
let now: Stage;

vi.mock('$lib/queryOnce', () => ({
	queryOnce: async (store: object, { variables: v }: { variables: Record<string, never> }) => {
		if (store.constructor.name === 'State') {
			const of = now.state[v.contractId];
			if (!of || Object.values(of).every((x) => x === null))
				return {
					data: { getStateByKeys: null },
					errors: [{ message: 'invalid cid: cid too short' }]
				};
			const read = (k: string) => {
				if (!(k in of)) throw new Error(`the fixture has no ${k}`);
				if (of[k] === null) return null;
				return v.encoding === 'hex' ? of[k] : Buffer.from(of[k], 'hex').toString();
			};
			return {
				data: {
					getStateByKeys: Object.fromEntries((v.keys as string[]).map((k) => [k, read(k)]))
				}
			};
		}
		if (store.constructor.name !== 'Contracts') throw new Error('not expected');
		const rows = now.contracts.filter((c) => (v.id ? c.id === v.id : c.code === v.code));
		return {
			data: {
				findContract: rows.length ? rows : null,
				localNodeInfo: { epoch: 7, last_processed_block: 1001 }
			}
		};
	}
}));
vi.mock('$houdini', () => ({
	GetStateByKeysStore: class State {},
	ContractsByStore: class Contracts {},
	SimulateContractCallsStore: class Simulate {}
}));
vi.mock('../../client', async () => ({
	DEX_ROUTER_CONTRACT_ID: (await import('./fixture/chain.json')).default.router,
	vscNetworkId: 'testnet',
	getHbdAssetName: () => 'TBD',
	isVscTestnet: () => true
}));
vi.mock('$lib/tokens/customTokens', async () => ({
	fetchTokenRegistry: async () => [
		{
			contractId: (await import('./fixture/chain.json')).default.token,
			label: 'LEO',
			decimals: 3
		}
	]
}));
vi.mock('./files', async () => {
	const { builds } = (await import('./fixture/chain.json')).default;
	return {
		filesOpen: () => true,
		fetchBuilds: async () => ({
			epoch: 7,
			builds: Object.fromEntries(
				Object.entries(builds).map(([k, code]) => [k, { code, proof: '' }])
			)
		})
	};
});

vi.mock('$lib/magiTransactions/dhive', () => ({ DHive: { call: async () => [] } }));

const { hasStaking, readMigration } = await import('./state');
const { ownTokens, readNewToken } = await import('$lib/newToken/state');
const { fetchListingStates, fetchTokenFacts, parseListing } = await import('$lib/pools/listing');
const { fetchLiquid, parseStake, totalStaked } = await import('$lib/staking/staking');
const { fetchRewards } = await import('$lib/staking/rewards');

beforeEach(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} }));

const text = (hex: string | null) =>
	hex === null ? undefined : Buffer.from(hex, 'hex').toString();

describe('the migration page', () => {
	it.each(chain.leo as unknown as Stage[])('is at $step when the contracts are', async (s) => {
		now = s;
		const m = await readMigration('LEO', 'leo.tokens');
		// Suspending stops trading. The migration itself is over.
		expect(m.step).toBe(s.step === 'suspended' ? 'done' : s.step);
		if (s.step !== 'request') expect(m.block).toBe(1000);
		if (s.step === 'done') expect(m.token).toBe(chain.token);
	});
	it('counts the batches of both lists', async () => {
		const seen = [];
		for (now of (chain.leo as unknown as Stage[]).filter((s) => s.step === 'copying')) {
			const { batch, batches } = await readMigration('LEO', 'leo.tokens');
			seen.push(`${batch} of ${batches}`);
		}
		expect(seen).toEqual(['0 of 2', '0 of 2', '0 of 2', '1 of 2', '2 of 2']);
	});
});

describe('the new-token page', () => {
	it.each(chain.newcoin as unknown as Stage[])('is at $step when the contracts are', async (s) => {
		now = s;
		const [own] = await ownTokens('hive:leo.tokens');
		if (own) expect(own).toEqual({ id: chain.token, symbol: 'NEWCOIN' });
		const t = await readNewToken(own ?? null, 'hive:leo.tokens');
		expect(t.step).toBe(s.step);
		expect(t.why).toBe(s.step === 'declined' ? 'No website.' : undefined);
	});
});

describe('what the site shows', () => {
	const leo = chain.leo as unknown as Stage[];
	const at = (step: string) => (now = leo.find((s) => s.step === step)!);
	const listing = () => parseListing(text(now.state[chain.router]['lst-tok-leo']));

	it('knows a listed token from a suspended one', async () => {
		at('approval');
		expect(listing()).toBeNull();
		at('done');
		expect(listing()).toEqual({ live: true, token: chain.token, pool: chain.pool });
		at('suspended');
		expect(listing()?.live).toBe(false);
		expect(await fetchListingStates([{ symbol: 'LEO', listing: listing()! }])).toEqual([
			{ blocked: 'suspended' }
		]);
	});
	it('reads the token', async () => {
		at('done');
		expect(await fetchTokenFacts(chain.token)).toEqual({
			owner: 'leo.tokens',
			migrated: true,
			supply: 1_000_000n,
			mintable: 4_000_000n,
			decimals: 3
		});
		expect(await fetchLiquid(chain.token, 'hive:alice')).toEqual({
			liquid: 100_000n,
			owner: 'hive:leo.tokens'
		});
	});
	it('reads a stake with everything on its way at once', () => {
		at('done');
		const rows = Object.fromEntries(
			Object.entries(now.state[chain.stake]).map(([k, v]) => [k, text(v)])
		);
		const carol = parseStake(rows, 'carol');
		expect(carol).toEqual({
			own: 50_000n,
			received: 0n,
			delegated: [{ to: 'alice', amount: 40_000n }],
			unstaking: [{ id: '0001', left: 90_000n, parts: 3, next: 1797987600, period: 172_800 }],
			returning: [{ id: '0001', amount: 20_000n, at: 1798070400 }]
		});
		expect(totalStaked(carol)).toBe(110_000n); // and 90,000 on the way out
		expect(parseStake(rows, 'alice')).toMatchObject({ own: 200_000n, received: 40_000n });
	});
	it('knows that a token has staking before the indexer does', async () => {
		at('done');
		expect(await hasStaking(chain.token, 'hive:leo.tokens')).toBe(true);
		expect(await hasStaking(chain.token, 'hive:alice')).toBe(false);
		expect(await hasStaking(chain.pool, 'hive:leo.tokens')).toBe(false);
	});
	it.each(['alice', 'carol'] as const)('says what %s can collect, to the unit', async (who) => {
		now = chain.rewards.at as unknown as Stage;
		const staking = { contract: chain.stake, token: chain.token } as never;
		const [r] = await fetchRewards(staking, `hive:${who}`, chain.rewards.now);
		expect(r).toMatchObject({ units: 4000n, hours: 1, label: 'LEO' });
		expect(r.owed).toBe(BigInt(chain.rewards.owed[who]));
	});
});
