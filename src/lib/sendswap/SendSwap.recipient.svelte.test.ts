/**
 * The swap page must not choose who gets paid. SwapOptions owns
 * `txState.toUsername` (the router's recipient): the typed address, or the
 * signed-in account when none is chosen.
 *
 * SendSwap also wrote the Hive username into it on every change of the login
 * state. Picking ETH on Ethereum as a Hive login starts the wallet module for
 * the gas estimate, the login state changes, and the address the user typed
 * was replaced by their Hive name: the card read "To 0xF434…", the wallet was
 * asked to sign recipient "lordbutterfly" with destination_chain ETH, and the
 * swap aborted ("'to' address: invalid address length") or went back to Hive.
 * Seen driving the app 12-16, live dev and this branch alike.
 */
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { flushSync } from 'svelte';

const h = vi.hoisted(() => ({
	auth: null as unknown as { value: Record<string, unknown> }
}));

vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () => h.auth.value
}));
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/') } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/tokens/customTokens', () => ({
	fetchCustomTokens: async () => [],
	customTokenCoin: vi.fn()
}));
vi.mock('$lib/sendswap/utils/sendUtils', () => ({ scanForBalance: vi.fn() }));
vi.mock('$lib/sendswap/StepsMachine.svelte', async () => ({
	default: (await import('$lib/sendswap/testing/TxStateProbe.svelte')).default
}));
vi.mock('$lib/sendswap/stages/TransferSidebar.svelte', async () => ({
	default: (await import('$lib/sendswap/testing/StubStage.svelte')).default
}));

const { default: SendSwap } = await import('$lib/sendswap/SendSwap.svelte');
const { txStateProbe } = await import('$lib/sendswap/testing/txStateProbe');

const hiveLogin = () => ({
	status: 'authenticated',
	value: {
		did: 'hive:lordbutterfly',
		username: 'lordbutterfly',
		provider: 'aioha',
		address: 'lordbutterfly'
	}
});

describe("SendSwap: the recipient is the card's", () => {
	it('a typed address survives a change of the login state', () => {
		const auth = $state({ value: hiveLogin() });
		h.auth = auth;
		render(SendSwap, { txType: 'swap' });
		const st = txStateProbe.state!;
		expect(st).toBeTruthy();

		// The card's part: Send to address, 0x typed.
		st.toUsername = '0xF434fb109Fb6467e4FC37345c48A8b23F11d329B';
		flushSync();

		// The login state is replaced with the same login (what starting the
		// wallet module did): nobody changed who is paid.
		h.auth.value = hiveLogin();
		flushSync();

		expect(st.toUsername).toBe('0xF434fb109Fb6467e4FC37345c48A8b23F11d329B');
	});
});
