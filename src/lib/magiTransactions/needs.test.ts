/** What is said before anything is signed: how much is missing, and the click that mends it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** What the two chains know of alice. */
const at = vi.hoisted(() => ({
	head: 1000,
	hiveHbd: 0,
	hive: 0,
	magiHbd: 0,
	rc: 0,
	rcLater: 0,
	mana: 0n,
	maxMana: 10n ** 13n,
	hiveDown: false,
	/** Used RC as the node writes them, and what the account can have at a height. */
	used: null as null | { debt: number; since: number; max: (h: number) => number },
	net: {} as { vests: string; bytes: string; time: string; share: number[] }
}));
/** The numbers of the two Hives on 2026-12-24 and 25. */
const MAINNET = {
	vests: '354477293790.379230 VESTS',
	bytes: '24297801523',
	time: '67334211861',
	share: [5114, 10000, 568, 1889, 2427]
};
const TESTNET = {
	vests: '650300.433128 VESTS',
	bytes: '27015968019',
	time: '69247884963',
	share: [7406, 10000, 291, 739, 1562]
};
vi.mock('./dhive', () => ({
	DHive: {
		database: {
			getAccounts: async () => {
				if (at.hiveDown) throw new Error('fetch failed');
				return [{ hbd_balance: `${at.hiveHbd} HBD`, balance: `${at.hive} HIVE` }];
			},
			getDynamicGlobalProperties: async () => {
				if (at.hiveDown) throw new Error('fetch failed');
				return {
					head_block_number: at.head,
					total_vesting_shares: at.net.vests,
					total_vesting_fund_hive: '221888970.426 HIVE'
				};
			}
		},
		call: async (_: string, method: string) => {
			if (at.hiveDown) throw new Error('fetch failed');
			if (method === 'get_resource_params')
				return {
					resource_names: [
						'resource_history_bytes',
						'resource_new_accounts',
						'resource_market_bytes',
						'resource_state_bytes',
						'resource_execution_time'
					],
					resource_params: {
						resource_history_bytes: {
							price_curve_params: {
								coeff_a: '10525659774662010880',
								coeff_b: '211332338',
								shift: 50
							}
						},
						resource_execution_time: {
							price_curve_params: {
								coeff_a: '14969827235074865152',
								coeff_b: '541062725',
								shift: 59
							}
						}
					}
				};
			if (method === 'get_resource_pool')
				return {
					resource_pool: {
						resource_history_bytes: { pool: at.net.bytes },
						resource_execution_time: { pool: at.net.time }
					}
				};
			if (method === 'get_rc_stats') return { rc_stats: { share: at.net.share } };
			return {
				rc_accounts: [
					{
						max_rc: String(at.maxMana),
						rc_manabar: { current_mana: String(at.mana), last_update_time: 4e9 }
					}
				]
			};
		}
	}
}));
/** go-vsc-node rc-system.go EffectiveFrozenBal */
function node(h: number) {
	const { debt, since, max } = at.used!;
	const m = Math.min(debt, max(h));
	const over = Math.min(144_000, Math.max(0, h - since));
	return { amount: max(h) - (m - Math.floor((m * over) / 144_000)), max_rcs: max(h) };
}
vi.mock('$lib/vscQuery', () => ({
	vscQuery: async (query: string, v: { h?: number }) => {
		if (query.includes('localNodeInfo'))
			return { localNodeInfo: { last_processed_block: at.head } };
		if (query.includes('RcOver')) {
			if (!at.used) throw new Error('The Magi node did not answer.');
			const heights = [...query.matchAll(/h(\d+): /g)].map((x) => +x[1]);
			expect(heights.length * 3).toBeLessThanOrEqual(100); // the node refuses more
			return Object.fromEntries(heights.map((h) => [`h${h}`, node(h)]));
		}
		return {
			getAccountRC: { amount: v.h && v.h > at.head ? at.rcLater : at.rc },
			getAccountBalance: { hbd: at.magiHbd * 1000 }
		};
	}
}));
vi.mock('../../client', () => ({
	getHbdAssetName: () => 'HBD',
	getHiveAssetName: () => 'HIVE'
}));

const {
	enoughHbd,
	enoughHiveRoom,
	enoughRc,
	hbdMore,
	hiveRoom,
	neverTaken,
	nodeIsCurrent,
	onDay,
	rcEnoughAt
} = await import('./needs');
const alice = 'hive:alice';
const batch = (bytes: number) => [['custom_json', { json: 'x'.repeat(bytes) }]] as never;

beforeEach(() => {
	Object.assign(at, { head: 1000, hiveHbd: 0, hive: 0, magiHbd: 0, rc: 0, rcLater: 0 });
	at.used = null;
	Object.assign(at, { mana: 10n ** 13n, maxMana: 10n ** 13n, hiveDown: false, net: MAINNET });
});

describe('RC on Magi', () => {
	it('counts the 100 that Magi takes aside', async () => {
		await enoughRc(alice, [500, 400], 1000);
		await expect(enoughRc(alice, [500, 401], 1000)).rejects.toThrow(
			'needs 1,001 RC, and you have 1,000.'
		);
	});

	it('puts in what this step needs, or all of it when the wallet has that much', async () => {
		at.hiveHbd = 3;
		await expect(enoughRc(alice, [2400], 1000, 9000)).rejects.toMatchObject({
			fix: { kind: 'topUp', hbd: 2, needRc: 2500 }
		});
		at.hiveHbd = 8;
		await expect(enoughRc(alice, [2400], 1000, 9000)).rejects.toMatchObject({
			message: expect.stringContaining(
				'8 HBD more on Magi are enough for all that is left here. They stay yours'
			),
			fix: { kind: 'topUp', hbd: 8, needRc: 2500 }
		});
	});

	it('leads somewhere when the wallet is empty, and for an account that is not on Hive', async () => {
		await expect(enoughRc(alice, [2400], 1000)).rejects.toMatchObject({
			message: expect.stringContaining(
				'That takes 2 HBD more on Magi, and your Hive wallet has 0.000'
			),
			fix: { kind: 'open', href: '/swap' }
		});
		await expect(enoughRc('did:pkh:eip155:1:0xabc', [2400], 0)).rejects.toMatchObject({
			fix: { kind: 'open', href: '/swap', label: 'Swap to HBD on Magi' }
		});
	});

	it('says when they are back by themselves, and nothing when they never are', async () => {
		Object.assign(at, { rc: 1000, rcLater: 11_000 });
		const then = (await rcEnoughAt(alice, 3000))!.getTime() - Date.now();
		expect(then / 86_400_000).toBeCloseTo(1, 1); // a fifth of what comes back in five days
		expect(await rcEnoughAt(alice, 11_001)).toBeNull();
		at.hiveHbd = 100;
		await expect(enoughRc(alice, [2900], 1000)).rejects.toThrow(/Or wait: it is enough on /);
		await expect(enoughRc(alice, [12_000], 1000)).rejects.not.toThrow(/Or wait/);
	});
});

describe('RC that were used before their HBD left', () => {
	/** magi.contracts on the testnet, 2026-12-25: 20.5 HBD went out 20 blocks after the last use. */
	const real = () => {
		at.head = 9_378_600;
		at.used = {
			debt: 17_509,
			since: 9_377_930,
			max: (h) => (h < 9_377_950 ? 30_984 : h < 9_378_300 ? 10_484 : 12_274)
		};
		return node(at.head).amount;
	};
	/** What the node gives once so many HBD more are there. */
	const then = (hbd: number) => {
		const { debt, since, max } = at.used!;
		const more = max(at.head) + hbd * 1000;
		const m = Math.min(debt, more);
		return more - (m - Math.floor((m * (at.head - since)) / 144_000));
	};

	it('are covered first, and the page says so', async () => {
		const have = real();
		expect(have).toBe(57);
		expect(await hbdMore(alice, [1057, 60_000], have)).toEqual([7, 66]);
		expect(then(1)).toBeLessThan(100); // what the plain difference would have brought
		expect(then(6)).toBeLessThan(1057);
		expect(then(7)).toBeGreaterThanOrEqual(1057);
		expect(then(65)).toBeLessThan(60_000);
		expect(then(66)).toBeGreaterThanOrEqual(60_000);
		at.hiveHbd = 10;
		await expect(enoughRc(alice, [957], have)).rejects.toMatchObject({
			message: expect.stringContaining('7 HBD more on Magi are enough.'),
			why: expect.stringContaining('Why 7 HBD and not 1: '),
			fix: { kind: 'topUp', hbd: 7, needRc: 1057 }
		});
	});

	it('are right for every debt, age and need', async () => {
		at.head = 5_000_003;
		for (const debt of [150, 9_000, 10_000, 40_000, 900_000])
			for (const age of [3, 13, 1_003, 71_993, 143_993])
				for (const now of [500, 10_000, 25_000]) {
					const since = at.head - age;
					at.used = { debt, since, max: (h) => (h < since + 10 ? Math.max(debt, now) : now) };
					if (since + 10 > at.head) at.used.max = () => Math.max(debt, now);
					const have = node(at.head).amount;
					for (const more of [1, 1_000, 15_000, 700_000]) {
						const [hbd] = await hbdMore(alice, [have + more], have);
						expect(then(hbd) + 1, `${debt} ${age} ${now} ${more}`).toBeGreaterThanOrEqual(
							have + more
						);
						expect(then(hbd - 1), `${debt} ${age} ${now} ${more}`).toBeLessThan(have + more);
					}
				}
	});

	it('change nothing for whoever has used none, or little, or when the node does not say', async () => {
		at.used = { debt: 0, since: 0, max: () => 10_000 };
		expect(await hbdMore(alice, [12_500], 10_000)).toEqual([3]);
		at.used = { debt: 4_000, since: 990, max: () => 10_000 };
		expect(await hbdMore(alice, [9_000], 6_000)).toEqual([3]);
		at.used = null;
		expect(await hbdMore(alice, [9_000, 100], 6_000)).toEqual([3, 0]);
	});
});

describe('a fee from the Hive wallet', () => {
	it('is enough, or comes over from Magi with a warning about its RC', async () => {
		at.hiveHbd = 10;
		await enoughHbd('alice', 10, 'the contract');
		Object.assign(at, { hiveHbd: 4.5, magiHbd: 5.5, rc: 7000 });
		await expect(enoughHbd('alice', 10, 'the contract')).rejects.toMatchObject({
			title: 'Your Hive wallet has 4.500 HBD. The fee for the contract is 10.000.',
			message: expect.stringContaining('their RC go with them, and 1,300 are left'),
			fix: { kind: 'toHive', hbd: 5.5, needHbd: 10 }
		});
		// What comes after needs less than what is left.
		const plain = await enoughHbd('alice', 10, 'the contract', 1000).catch((e) => e.message);
		expect(plain).toMatch(/One click brings 5.500 HBD over, which takes some minutes\.$/);
		at.rc = 30_000;
		await expect(enoughHbd('alice', 10, 'the contract')).rejects.not.toThrow(/Careful/);
		at.magiHbd = 5.499;
		await expect(enoughHbd('alice', 10, 'the contract')).rejects.toMatchObject({
			message: expect.stringContaining(
				'With the 5.499 HBD you have on Magi, 0.001 HBD are missing'
			),
			fix: { kind: 'open' }
		});
		at.hiveDown = true; // stops nobody
		await enoughHbd('alice', 10, 'the contract');
	});
});

describe("Hive's own credits", () => {
	it('prices a full batch as Hive does: about 4 bn, which is 3 HIVE of power', async () => {
		const { need, perHive } = await hiveRoom('alice', batch(8000));
		expect(Number(need)).toBeGreaterThan(3.9e9);
		expect(Number(need)).toBeLessThan(4.6e9);
		expect(Number(need) / perHive).toBeGreaterThan(2);
		expect(Number(need) / perHive).toBeLessThan(3.5);
	});

	it('asks for a little more than the testnet has charged for the same', async () => {
		at.net = TESTNET;
		vi.resetModules(); // the prices are read once
		const fresh = await import('./needs');
		const of = async (bytes: number) => {
			const json = JSON.stringify('x'.repeat(bytes));
			const op = { required_auths: ['magi.contracts'], required_posting_auths: [], id: 'he-fill' };
			return Number(
				(await fresh.hiveRoom('alice', [['custom_json', { ...op, json }]] as never)).need
			);
		};
		// 5251fbd2c668364c6706742f066a0d411b779d56 and 1ce8c7775cdfc32a1bfe49d8196b8ff4f19f7325
		for (const [bytes, charged, most] of [
			[7000, 8189, 1.2],
			[200, 383, 1.6]
		]) {
			expect(await of(bytes)).toBeGreaterThan(charged);
			expect(await of(bytes)).toBeLessThan(charged * most);
		}
	});

	it('waits for what comes back, and powers up what never would', async () => {
		at.mana = 0n;
		await expect(enoughHiveRoom('alice', batch(8000))).rejects.toMatchObject({
			message: expect.stringMatching(/room again (today|on) /),
			fix: { kind: 'again' }
		});
		at.maxMana = 10n ** 9n; // less than one HIVE of power
		await expect(enoughHiveRoom('alice', batch(8000))).rejects.toMatchObject({
			fix: { kind: 'open', label: 'Get HIVE' }
		});
		at.hive = 20;
		await expect(enoughHiveRoom('alice', batch(8000))).rejects.toMatchObject({
			fix: { kind: 'powerUp', hive: expect.any(Number) }
		});
		at.hiveDown = true; // Hive decides
		await enoughHiveRoom('alice', batch(8000));
	});
});

it('does not trust a node that is behind, and is not stopped by one that says nothing', async () => {
	await nodeIsCurrent(940);
	await expect(nodeIsCurrent(939)).rejects.toMatchObject({ title: /3 minutes behind/ });
	at.head = 200_000;
	await expect(nodeIsCurrent(20_000)).rejects.toMatchObject({ title: /150 hours behind/ });
	await nodeIsCurrent(0);
	at.hiveDown = true;
	await nodeIsCurrent(1);
});

it('gives a signature up only when Magi has read what Hive took since', async () => {
	const early = Date.now() - 5 * 60_000;
	const old = Date.now() - 7 * 60_000;
	const unseen = { state: 'pending', unseenAt: 940 } as const;
	expect(await neverTaken(early, unseen)).toBe(false);
	expect(await neverTaken(old, unseen)).toBe(true);
	expect(await neverTaken(old, { state: 'pending' })).toBe(false); // read, not carried out
	expect(await neverTaken(old, { state: 'unknown', reason: '' })).toBe(false);
	expect(await neverTaken(old, { state: 'confirmed', status: 'CONFIRMED' })).toBe(false);
	await expect(neverTaken(old, { state: 'pending', unseenAt: 939 })).rejects.toMatchObject({
		message: expect.stringContaining('Do not sign it again')
	});
	at.hiveDown = true;
	expect(await neverTaken(old, unseen)).toBe(false);
});

it('names a day the way people do', () => {
	expect(onDay(new Date())).toMatch(/^today at /);
	expect(onDay(new Date(Date.now() + 3 * 86_400_000))).toMatch(/^on .* at /);
});
