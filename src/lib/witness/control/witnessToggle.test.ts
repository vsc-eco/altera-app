/**
 * The witness enable/disable op.
 *
 * The thing these tests exist to stop is a PARTIAL announcement. The node's
 * ingest requires `did_keys` with its BLS proof-of-possession, the peer id and
 * its proof, the gateway key and its proof, and `services: ["vsc.network"]`.
 * An `account_update` REPLACES `json_metadata` wholesale, so an op built from
 * a local model of the announcement rather than from the live one de-registers
 * the node instead of disabling it — with the active key already spent and the
 * operator's seat gone.
 *
 * The fixture below is a real mainnet announcement (`tibfox.vsc`, read
 * 2026-12-06) with the key material shortened.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const getHiveAccountsMock = vi.fn();
vi.mock('$lib/auth/hive/getHiveAccounts', () => ({
	getHiveAccounts: (...args: unknown[]) => getHiveAccountsMock(...args)
}));

const { fetchWitnessAccountMetadata, getWitnessToggleOp, withWitnessEnabled, WitnessToggleError } =
	await import('./witnessToggle');

const ANNOUNCEMENT = {
	did_keys: [
		{ t: 'consensus', ct: 'DID-BLS', key: 'did:key:z3tEG5eYqX8', pop: 't39bWhxfu0I25RYmd7H9' }
	],
	vsc_node: {
		net_id: 'vsc-mainnet',
		peer_id: '12D3KooWGp9iVguNNQADRXvL2upjAavTARHgrUfjVZbwzRtFqAU4',
		peer_addrs: ['/ip4/65.108.51.87/tcp/10720', '/ip6/2a01:4f9:c012:eb6::1/tcp/10720'],
		ts: '2026-12-05T20:41:03Z',
		version_id: 'go-v0.1.0',
		git_commit: '9b44f2bdc0083f03e56affc151b2332be88c5be4',
		version_major: 0,
		protocol_version: 18,
		version_non_consensus: 0,
		gateway_key: 'STM8Qx1X6seaEjA4MGn1b1iBAityznDNktEBQCt1BZ9R1J7KHAyGq',
		gateway_key_pop: '1f9048b1fb017172585a4b0436ae89b4',
		peer_id_pop: 'b26e577434b5fcb181845cced1a7fb61',
		witness: { enabled: true },
		delegation_mode: 'deactivated'
	},
	services: ['vsc.network']
};
const MEMO_KEY = 'STM5fjnuMtjpwgwV6RW6DRX8KXyn7kbkqpwgm8ePdbe6CqsXqniMB';

function account(overrides: Record<string, unknown> = {}) {
	return {
		result: [
			{
				name: 'tibfox.vsc',
				memo_key: MEMO_KEY,
				json_metadata: JSON.stringify(ANNOUNCEMENT),
				...overrides
			}
		]
	};
}

beforeEach(() => {
	getHiveAccountsMock.mockReset();
	getHiveAccountsMock.mockResolvedValue(account());
});

describe('withWitnessEnabled', () => {
	it('changes the flag and NOTHING else', () => {
		const out = withWitnessEnabled(ANNOUNCEMENT as never, false);
		expect((out.vsc_node as Record<string, unknown>).witness).toEqual({ enabled: false });
		// Every other field, byte for byte.
		expect({
			...out,
			vsc_node: { ...(out.vsc_node as object), witness: { enabled: true } }
		}).toEqual(ANNOUNCEMENT);
	});

	it('keeps the proofs the node ingest requires', () => {
		const node = withWitnessEnabled(ANNOUNCEMENT as never, false).vsc_node as Record<
			string,
			unknown
		>;
		expect(node.peer_id_pop).toBe(ANNOUNCEMENT.vsc_node.peer_id_pop);
		expect(node.gateway_key_pop).toBe(ANNOUNCEMENT.vsc_node.gateway_key_pop);
		expect(node.gateway_key).toBe(ANNOUNCEMENT.vsc_node.gateway_key);
		expect(node.peer_addrs).toEqual(ANNOUNCEMENT.vsc_node.peer_addrs);
		expect(node.delegation_mode).toBe('deactivated');
	});

	it('keeps did_keys with its proof-of-possession', () => {
		const out = withWitnessEnabled(ANNOUNCEMENT as never, false);
		expect(out.did_keys).toEqual(ANNOUNCEMENT.did_keys);
		expect((out.did_keys as Array<{ pop: string }>)[0].pop).toBeTruthy();
	});

	it('keeps the vsc.network service tag — without it the op is ignored', () => {
		expect(withWitnessEnabled(ANNOUNCEMENT as never, false).services).toEqual(['vsc.network']);
	});

	it('does not mutate the announcement it was given', () => {
		const before = JSON.stringify(ANNOUNCEMENT);
		withWitnessEnabled(ANNOUNCEMENT as never, false);
		expect(JSON.stringify(ANNOUNCEMENT)).toBe(before);
	});

	it('adds the witness block when the announcement has none', () => {
		const bare = { services: ['vsc.network'], vsc_node: { net_id: 'vsc-mainnet' } };
		const out = withWitnessEnabled(bare as never, true);
		expect((out.vsc_node as Record<string, unknown>).witness).toEqual({ enabled: true });
		expect((out.vsc_node as Record<string, unknown>).net_id).toBe('vsc-mainnet');
	});
});

describe('getWitnessToggleOp', () => {
	it('is an account_update with exactly three fields', () => {
		const [type, payload] = getWitnessToggleOp(
			'tibfox.vsc',
			ANNOUNCEMENT as never,
			MEMO_KEY,
			false
		) as [string, Record<string, unknown>];
		expect(type).toBe('account_update');
		// Not a custom_json, and no authority fields: sending `owner`, `active`
		// or `posting` here would REPLACE that authority.
		expect(Object.keys(payload).sort()).toEqual(['account', 'json_metadata', 'memo_key']);
		expect(payload.account).toBe('tibfox.vsc');
		expect(payload.memo_key).toBe(MEMO_KEY);
	});

	it('serialises the whole announcement, with only the flag changed', () => {
		const [, payload] = getWitnessToggleOp(
			'tibfox.vsc',
			ANNOUNCEMENT as never,
			MEMO_KEY,
			false
		) as [string, Record<string, string>];
		const sent = JSON.parse(payload.json_metadata);
		expect(sent.vsc_node.witness.enabled).toBe(false);
		expect(sent).toEqual({
			...ANNOUNCEMENT,
			vsc_node: { ...ANNOUNCEMENT.vsc_node, witness: { enabled: false } }
		});
	});
});

describe('fetchWitnessAccountMetadata', () => {
	it('reads the live announcement and its flag', async () => {
		const read = await fetchWitnessAccountMetadata('tibfox.vsc');
		expect(read.enabled).toBe(true);
		expect(read.memoKey).toBe(MEMO_KEY);
		expect(read.metadata).toEqual(ANNOUNCEMENT);
	});

	it('reports a disabled witness as disabled', async () => {
		getHiveAccountsMock.mockResolvedValue(
			account({
				json_metadata: JSON.stringify({
					...ANNOUNCEMENT,
					vsc_node: { ...ANNOUNCEMENT.vsc_node, witness: { enabled: false } }
				})
			})
		);
		expect((await fetchWitnessAccountMetadata('tibfox.vsc')).enabled).toBe(false);
	});

	it('refuses an account with no VSC announcement', async () => {
		getHiveAccountsMock.mockResolvedValue(
			account({ json_metadata: JSON.stringify({ profile: { name: 'someone' } }) })
		);
		await expect(fetchWitnessAccountMetadata('alice')).rejects.toBeInstanceOf(WitnessToggleError);
	});

	it('refuses metadata that is not valid JSON rather than replacing it', async () => {
		getHiveAccountsMock.mockResolvedValue(account({ json_metadata: '{not json' }));
		await expect(fetchWitnessAccountMetadata('tibfox.vsc')).rejects.toBeInstanceOf(
			WitnessToggleError
		);
	});

	it('refuses when the account has no memo key — the op would blank it', async () => {
		getHiveAccountsMock.mockResolvedValue(account({ memo_key: '' }));
		await expect(fetchWitnessAccountMetadata('tibfox.vsc')).rejects.toBeInstanceOf(
			WitnessToggleError
		);
	});

	it('refuses an account that does not exist', async () => {
		getHiveAccountsMock.mockResolvedValue({ result: [] });
		await expect(fetchWitnessAccountMetadata('nope')).rejects.toBeInstanceOf(WitnessToggleError);
	});

	it('refuses an announcement whose services tag is missing', async () => {
		getHiveAccountsMock.mockResolvedValue(
			account({ json_metadata: JSON.stringify({ ...ANNOUNCEMENT, services: ['other'] }) })
		);
		await expect(fetchWitnessAccountMetadata('tibfox.vsc')).rejects.toBeInstanceOf(
			WitnessToggleError
		);
	});
});
