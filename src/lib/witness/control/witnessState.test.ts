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
