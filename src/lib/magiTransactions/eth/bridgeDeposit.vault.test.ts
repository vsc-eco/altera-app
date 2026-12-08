/**
 * ALTERA-SINGLE-NODE-DEPOSIT-DEST-1: the vault every ETH/USDC deposit and
 * ETH-paid swap goes to is used only when current nodes of two operators name
 * it alike. One node, lying or hijacked, can at most make a deposit refuse.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAddress } from 'viem';

const VAULT = '0x88161a75f8519d0d333c83012df78ada5fff796a';
const OLD_VAULT = '0x1111111111111111111111111111111111111111';
const ATTACKER = '0xa0Ee7A142d267C1f36714E4a8F75612F20a79720';
const HEAD = 112_350_413;

type Reply = { block: number; vault: string | null } | 'down' | 'error';
const replies = new Map<string, Reply | Reply[]>();
const calls: string[] = [];

function answer(node: string): Reply {
	const r = replies.get(node) ?? 'down';
	if (!Array.isArray(r)) return r;
	return r.length > 1 ? (r.shift() as Reply) : r[0];
}

beforeEach(() => {
	replies.clear();
	calls.length = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
			expect(url).toBe('/api/gql?service=vsc');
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
		replies.set(TCX, { block: HEAD, vault: ATTACKER });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
		expect(calls.length).toBe(3 * agreedReadTiming.attempts); // retried, then refused
	});

	it('a node claiming a far-ahead height with its own vault: refused, never its vault', async () => {
		replies.set(OKI, { block: HEAD, vault: VAULT });
		replies.set(MILO, { block: HEAD, vault: VAULT });
		replies.set(TCX, { block: 9_000_000_000_000, vault: ATTACKER });
		expect(await fetchActiveVaultAddress(DID)).toBeNull();
	});

	it('a stale node naming an old vault is left out when two current operators agree', async () => {
		replies.set(OKI, { block: HEAD, vault: VAULT });
		replies.set(MILO, { block: HEAD, vault: VAULT });
		replies.set(TCX, { block: HEAD - 1_500_000, vault: OLD_VAULT });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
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
			agreedValue([
				{ node: 'https://api.okinoko.io', block: HEAD, value: ATTACKER },
				{ node: 'https://api-testnet.okinoko.io', block: HEAD, value: ATTACKER }
			])
		).toEqual({ error: 'fewer than two operators answered' });
	});

	it('the same vault in another letter case is the same vault', async () => {
		replies.set(OKI, { block: HEAD, vault: VAULT });
		replies.set(MILO, { block: HEAD, vault: getAddress(VAULT) });
		expect(await fetchActiveVaultAddress(DID)).toBe(getAddress(VAULT));
	});
});
