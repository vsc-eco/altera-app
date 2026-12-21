/**
 * The exit-halt gate.
 *
 * The rule being pinned: a consensus bond is held while EITHER the witness is
 * electable OR there has been any announcement inside the window — including
 * the one that disables it. Everything here must fail CLOSED, because the cost
 * of a wrong "yes" is a refused transaction with the RC already spent, while
 * the cost of a wrong "no" is a line of text.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../client', () => ({
	GQL_PROXY_VSC: '/api/gql?service=vsc',
	gqlUpstreamHeaders: () => ({}),
	currentGqlUrl: 'https://example.invalid',
	vscNetworkId: 'vsc-mainnet'
}));

const { estimateExitHalt, unstakeBlockedReason, poaExitHaltBlocks, POA_EXIT_HALT_BLOCKS } =
	await import('./witnessState');

const WINDOW = POA_EXIT_HALT_BLOCKS;

const witness = (over: Partial<Record<string, unknown>> = {}) =>
	({
		account: 'tibfox.vsc',
		enabled: false,
		height: 100_000,
		registered: true,
		...over
	}) as never;

describe('estimateExitHalt', () => {
	it('counts from the last ANNOUNCEMENT, not from now', () => {
		const halt = estimateExitHalt({ height: 100_000 }, 100_000 + WINDOW - 400);
		expect(halt.blocksRemaining).toBe(400);
		expect(halt.windowElapsed).toBe(false);
	});

	it('is elapsed once a full window has passed with no announcement', () => {
		const halt = estimateExitHalt({ height: 100_000 }, 100_000 + WINDOW);
		expect(halt.blocksRemaining).toBe(0);
		expect(halt.windowElapsed).toBe(true);
	});

	it('never reports a negative remainder', () => {
		expect(estimateExitHalt({ height: 1 }, 10_000_000).blocksRemaining).toBe(0);
	});

	it('knows nothing when the head or the announce height is missing', () => {
		expect(estimateExitHalt({ height: null }, 100).windowElapsed).toBe(false);
		expect(estimateExitHalt({ height: 100 }, null).blocksRemaining).toBeNull();
		expect(estimateExitHalt(null, 100).silentUntil).toBeNull();
	});

	it('uses the mainnet window', () => {
		expect(poaExitHaltBlocks()).toBe(86_400);
	});
});

describe('unstakeBlockedReason', () => {
	const elapsed = { blocksRemaining: 0, silentUntil: null, windowElapsed: true };
	const waiting = { blocksRemaining: 500, silentUntil: null, windowElapsed: false };

	it('blocks while the witness is still enabled', () => {
		expect(unstakeBlockedReason(witness({ enabled: true }), elapsed)).toMatch(/still enabled/i);
	});

	it('blocks a disabled witness that announced too recently', () => {
		expect(unstakeBlockedReason(witness(), waiting)).toMatch(/announced too recently/i);
	});

	it('allows a disabled witness past the window', () => {
		expect(unstakeBlockedReason(witness(), elapsed)).toBeNull();
	});

	it('allows an account that never announced at all', () => {
		// No seat, so no exit halt — only the ordinary 5-epoch maturity.
		expect(
			unstakeBlockedReason(witness({ registered: false, enabled: null, height: null }), elapsed)
		).toBeNull();
	});

	it('fails CLOSED when the registration could not be read', () => {
		// The node itself holds the bond on an unreadable registry, so
		// promising the user otherwise would be a refused transaction.
		expect(unstakeBlockedReason(null, elapsed)).toMatch(/couldn't read/i);
	});

	it('treats an unknown enabled flag as still electable', () => {
		// `enabled: null` means the node answered without the field; the gate
		// must not read that as "disabled".
		expect(unstakeBlockedReason(witness({ enabled: null }), elapsed)).toMatch(/still enabled/i);
	});
});

describe('fetchWitnessState: the node errors for an account that never announced', () => {
	const ok = (data: unknown) => ({ ok: true, json: async () => ({ data }) });
	const internal = () => ({
		ok: true,
		json: async () => ({ data: { getWitness: null }, errors: [{ message: 'internal error' }] })
	});
	type Answer = ReturnType<typeof ok> | ReturnType<typeof internal> | Error;
	/** fetch that answers by query name; getWitness answers are consumed in order. */
	function stubNode(
		getWitness: Answer[],
		witnessNodes: Answer,
		head: Answer = ok({ localNodeInfo: { last_processed_block: 112_664_279 } })
	) {
		const calls: string[] = [];
		vi.stubGlobal('fetch', async (_u: string, init: { body: string }) => {
			const q = JSON.parse(init.body).query as string;
			const name = /query (\w+)/.exec(q)?.[1] ?? '';
			calls.push(name);
			const a =
				name === 'WitnessState'
					? getWitness.shift()!
					: name === 'RecentWitnesses'
						? witnessNodes
						: head;
			if (a instanceof Error) throw a;
			return a;
		});
		return calls;
	}
	const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

	it('reads as not registered when getWitness errors twice and the account is not among recent witnesses', async () => {
		const err = quiet();
		const { fetchWitnessState } = await import('./witnessState');
		const calls = stubNode(
			[internal(), internal()],
			ok({ witnessNodes: [{ account: 'okinoko' }] })
		);
		expect(await fetchWitnessState('lordbutterfly')).toEqual({
			account: 'lordbutterfly',
			enabled: null,
			height: null,
			registered: false
		});
		expect(calls).toEqual(['WitnessState', 'NodeHeadHeight', 'RecentWitnesses', 'WitnessState']);
		err.mockRestore();
	});

	it('a real witness reads normally, with no fallback queries', async () => {
		const { fetchWitnessState } = await import('./witnessState');
		const calls = stubNode(
			[ok({ getWitness: { account: 'tibfox', enabled: true, height: 94_701_326 } })],
			ok({ witnessNodes: [] })
		);
		expect(await fetchWitnessState('tibfox')).toMatchObject({
			registered: true,
			enabled: true,
			height: 94_701_326
		});
		expect(calls).toEqual(['WitnessState']);
	});

	it('stays a failed read (null) when the account IS among recent witnesses', async () => {
		const err = quiet();
		const { fetchWitnessState } = await import('./witnessState');
		stubNode([internal(), internal()], ok({ witnessNodes: [{ account: 'lordbutterfly' }] }));
		expect(await fetchWitnessState('lordbutterfly')).toBeNull();
		err.mockRestore();
	});

	it('stays a failed read (null) when witnessNodes fails too', async () => {
		const err = quiet();
		const { fetchWitnessState } = await import('./witnessState');
		stubNode([internal(), internal()], internal());
		expect(await fetchWitnessState('lordbutterfly')).toBeNull();
		err.mockRestore();
	});

	it('stays a failed read (null) when the head height cannot be read', async () => {
		const err = quiet();
		const { fetchWitnessState } = await import('./witnessState');
		stubNode([internal(), internal()], ok({ witnessNodes: [] }), new Error('network'));
		expect(await fetchWitnessState('lordbutterfly')).toBeNull();
		err.mockRestore();
	});

	it('uses the second read when it succeeds (a one-off outage, not a missing record)', async () => {
		const err = quiet();
		const { fetchWitnessState } = await import('./witnessState');
		stubNode(
			[
				internal(),
				ok({ getWitness: { account: 'quietwitness', enabled: false, height: 90_000_000 } })
			],
			ok({ witnessNodes: [] })
		);
		expect(await fetchWitnessState('quietwitness')).toMatchObject({
			registered: true,
			enabled: false
		});
		err.mockRestore();
	});
});
