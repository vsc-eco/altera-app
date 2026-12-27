/**
 * ALTERA-SINGLE-NODE-DEPOSIT-DEST-1: the vault every ETH/USDC deposit and
 * ETH-paid swap goes to is used only when current nodes of two operators name
 * it alike. One node, lying or hijacked, can at most make a deposit refuse.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAddress } from 'viem';

const VAULT = '0x88161a75f8519d0d333c83012df78ada5fff796a';
const OLD_VAULT = '0x1111111111111111111111111111111111111111';
const OTHER_VAULT = '0xa0Ee7A142d267C1f36714E4a8F75612F20a79720';
const HEAD = 112_350_413;

type Reply = { block: number; vault: string | null } | 'down' | 'error';
const replies = new Map<string, Reply | Reply[]>();
const calls: string[] = [];
/** What every Hive node reports as its head (the yardstick for "current");
 *  null: no Hive node answers. */
let hiveHead: number | null = HEAD;
const hiveOverride = new Map<string, number | 'down'>();

function answer(node: string): Reply {
	const r = replies.get(node) ?? 'down';
	if (!Array.isArray(r)) return r;
	return r.length > 1 ? (r.shift() as Reply) : r[0];
}

beforeEach(() => {
	replies.clear();
	calls.length = 0;
	hiveHead = HEAD;
	hiveOverride.clear();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
			if (url !== '/api/gql?service=vsc') {
				expect(JSON.parse(init.body).method).toBe('condenser_api.get_dynamic_global_properties');
				const h = hiveOverride.get(url) ?? hiveHead;
				if (h === null || h === 'down') throw new TypeError('fetch failed');
				return new Response(JSON.stringify({ result: { head_block_number: h } }));
			}
			const node = init.headers['x-gql-upstream'];
			calls.push(node);
			const body = JSON.parse(init.body);
			expect(body.variables.input.calls[0].action).toBe('vaultInfo');
			const r = answer(node);
			if (r === 'down') throw new TypeError('fetch failed');
			if (r === 'error')
				return new Response(
					JSON.stringify({
						data: {
							localNodeInfo: { last_processed_block: 110_833_015 },
							simulateContractCalls: [
								{ success: false, err_msg: 'mongo: no documents in result', ret: null }
							]
						}
					})
				);
			const ret = JSON.stringify({
				active: 3,
				generations: [
					{ generation: 2, address: OLD_VAULT },
					...(r.vault ? [{ generation: 3, address: r.vault }] : [])
				]
			});
			return new Response(
				JSON.stringify({
					data: {
						localNodeInfo: { last_processed_block: r.block },
						simulateContractCalls: [{ success: true, ret }]
					}
				})
			);
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

const { fetchActiveVaultAddress } = await import('./bridgeDeposit');
const { agreedValue, agreedReadTiming, operatorOf } = await import('$lib/nodeSelection/agreedRead');
agreedReadTiming.gapMs = 1;

const OKI = 'https://api.okinoko.io';
const TCX = 'https://vsc.techcoderx.com';
const MILO = 'https://magi.milohpr.com';
const DID = 'hive:alice';

describe('fetchActiveVaultAddress: two operators must agree', () => {
	it('asks every listed node through the proxy and uses the vault two current operators name', async () => {
		replies.set(OKI, { block: HEAD, vault: VAULT });
		replies.set(MILO, { block: HEAD - 2, vault: VAULT });
		replies.set(TCX, 'error'); // resyncing on 12-08: its dry runs fail
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
		expect(new Set(calls)).toEqual(new Set([OKI, TCX, MILO]));
	});

	it('one node naming another vault: refused, never its vault', async () => {
		replies.set(OKI, { block: HEAD, vault: VAULT });
		replies.set(MILO, { block: HEAD, vault: VAULT });
		replies.set(TCX, { block: HEAD, vault: OTHER_VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
		expect(calls.length).toBe(3 * agreedReadTiming.attempts); // retried, then refused
	});

	it('a node claiming a far-ahead height with its own vault: left out, never its vault', async () => {
		replies.set(OKI, { block: HEAD, vault: VAULT });
		replies.set(MILO, { block: HEAD, vault: VAULT });
		replies.set(TCX, { block: 9_000_000_000_000, vault: OTHER_VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});

	it('two operators at a far-ahead height name one vault: refused', async () => {
		replies.set(OKI, { block: HEAD + 1_000_000, vault: OTHER_VAULT });
		replies.set(MILO, { block: HEAD + 1_000_000, vault: OTHER_VAULT });
		replies.set(TCX, { block: HEAD, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});

	it('two operators at the Hive head naming another vault than the third: refused', async () => {
		replies.set(OKI, { block: HEAD + 3, vault: OTHER_VAULT });
		replies.set(MILO, { block: HEAD + 3, vault: OTHER_VAULT });
		replies.set(TCX, { block: HEAD - 2, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});

	it('one Hive node reporting a far-ahead head does not move the yardstick', async () => {
		hiveOverride.set('https://api.hive.blog', 9_000_000_000_000);
		replies.set(OKI, { block: 9_000_000_000_000, vault: OTHER_VAULT });
		replies.set(MILO, { block: 9_000_000_000_000, vault: OTHER_VAULT });
		replies.set(TCX, { block: HEAD, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});

	it('two of the four Hive nodes reporting a far-low head, two operators at that height: refused', async () => {
		// The lower median of 4 answers was the low one: the current node looked
		// ahead of it and was left out.
		const low = HEAD - 1_000_000;
		hiveOverride.set('https://api.hive.blog', low);
		hiveOverride.set('https://api.openhive.network', low);
		replies.set(OKI, { block: low, vault: OTHER_VAULT });
		replies.set(MILO, { block: low, vault: OTHER_VAULT });
		replies.set(TCX, { block: HEAD, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});

	it('no Hive head readable: every answer counts (a stale node naming an old vault refuses)', async () => {
		hiveHead = null;
		replies.set(OKI, { block: HEAD, vault: VAULT });
		replies.set(MILO, { block: HEAD, vault: VAULT });
		replies.set(TCX, { block: HEAD - 1_500_000, vault: OLD_VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
		replies.set(TCX, { block: HEAD - 1_500_000, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});

	it('a stale node naming an old vault is left out when two current operators agree', async () => {
		replies.set(OKI, { block: HEAD, vault: VAULT });
		replies.set(MILO, { block: HEAD, vault: VAULT });
		replies.set(TCX, { block: HEAD - 1_500_000, vault: OLD_VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});

	it('a lag every node shares (all 40 blocks behind the Hive head): the vault they name', async () => {
		// Mainnet 25.12: all three nodes stood 10 blocks behind the head at once.
		replies.set(OKI, { block: HEAD - 40, vault: VAULT });
		replies.set(MILO, { block: HEAD - 40, vault: VAULT });
		replies.set(TCX, { block: HEAD - 39, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});

	it('all behind together, a third a further 21 behind naming an old vault: left out', async () => {
		replies.set(OKI, { block: HEAD - 40, vault: VAULT });
		replies.set(MILO, { block: HEAD - 40, vault: VAULT });
		replies.set(TCX, { block: HEAD - 61, vault: OLD_VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});

	it('two operators just above the Hive head naming another vault, the third node 18 behind: refused', async () => {
		replies.set(MILO, { block: HEAD + 3, vault: OTHER_VAULT });
		replies.set(TCX, { block: HEAD + 3, vault: OTHER_VAULT });
		replies.set(OKI, { block: HEAD - 18, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});

	it('the Hive nodes stuck behind (every Magi node above their head): the vault they agree on', async () => {
		replies.set(OKI, { block: HEAD + 12, vault: VAULT });
		replies.set(MILO, { block: HEAD + 11, vault: VAULT });
		replies.set(TCX, { block: HEAD + 12, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});

	it('the Hive nodes 5 behind, the Magi nodes split across the margin: the vault they agree on', async () => {
		replies.set(OKI, { block: HEAD + 5, vault: VAULT });
		replies.set(MILO, { block: HEAD + 2, vault: VAULT });
		replies.set(TCX, { block: HEAD + 6, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});

	it('the Hive nodes behind, and a third node far behind naming an old vault: left out, the vault of the two', async () => {
		replies.set(OKI, { block: HEAD + 2, vault: VAULT });
		replies.set(MILO, { block: HEAD + 6, vault: VAULT });
		replies.set(TCX, { block: HEAD - 1_500_000, vault: OLD_VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});

	it('one node far above the head naming another vault, two current agreeing: theirs', async () => {
		replies.set(MILO, { block: HEAD + 500, vault: OTHER_VAULT });
		replies.set(OKI, { block: HEAD - 2, vault: VAULT });
		replies.set(TCX, { block: HEAD - 3, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});

	it('one node far above the head naming another vault, one current node besides: refused', async () => {
		replies.set(MILO, { block: HEAD + 500, vault: OTHER_VAULT });
		replies.set(OKI, { block: HEAD - 2, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});

	it('two operators far above the head naming another vault, the third node current: refused', async () => {
		replies.set(MILO, { block: HEAD + 500, vault: OTHER_VAULT });
		replies.set(TCX, { block: HEAD + 500, vault: OTHER_VAULT });
		replies.set(OKI, { block: HEAD - 18, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});

	it('every Magi node above the Hive head, two naming another vault: refused', async () => {
		replies.set(MILO, { block: HEAD + 40, vault: OTHER_VAULT });
		replies.set(TCX, { block: HEAD + 40, vault: OTHER_VAULT });
		replies.set(OKI, { block: HEAD + 12, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});

	it('only one operator answers: refused at once (no retry)', async () => {
		replies.set(OKI, { block: HEAD, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
		expect(calls.length).toBe(3);
	});

	it('only a stale second operator besides one current node: refused (it is not current)', async () => {
		replies.set(MILO, { block: HEAD, vault: VAULT });
		replies.set(TCX, { block: HEAD - 1_500_000, vault: VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});

	it('a rotation seen a few blocks apart: retried, then the vault both name', async () => {
		replies.set(OKI, { block: HEAD, vault: VAULT });
		replies.set(MILO, [
			{ block: HEAD - 1, vault: OLD_VAULT },
			{ block: HEAD + 1, vault: VAULT }
		]);
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});

	it('no active vault on two operators: refused', async () => {
		replies.set(OKI, { block: HEAD, vault: null });
		replies.set(MILO, { block: HEAD, vault: null });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});
});

describe('agreedValue', () => {
	it('two nodes of one operator are one operator', () => {
		expect(operatorOf('https://api.okinoko.io')).toBe(operatorOf('https://api-testnet.okinoko.io'));
		expect(
			agreedValue(
				[
					{ node: 'https://api.okinoko.io', block: HEAD, value: OTHER_VAULT },
					{ node: 'https://api-testnet.okinoko.io', block: HEAD, value: OTHER_VAULT }
				],
				HEAD
			)
		).toEqual({ error: 'fewer than two operators answered' });
	});

	it('the same vault in another letter case is the same vault', async () => {
		replies.set(OKI, { block: HEAD, vault: VAULT });
		replies.set(MILO, { block: HEAD, vault: getAddress(VAULT) });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});
});
