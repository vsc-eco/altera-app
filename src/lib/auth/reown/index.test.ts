/**
 * What AppKit is CONFIGURED with.
 *
 * This file has no behaviour of its own worth testing — it is a pile of
 * options — but two of those options have broken a real browser, silently
 * and in ways nothing else showed: a stale project id whose relay refused
 * the origin (phone pairing hung, balances kept working), and AppKit's
 * unsupported-network modal interrupting a wallet that is not the login.
 * Each one here is a decision with a reason, so each one is pinned.
 */
import { describe, it, expect, vi } from 'vitest';

type AppKitOptions = {
	allowUnsupportedChain?: boolean;
	customRpcUrls?: Record<string, { url: string }[]>;
	features?: { email?: boolean; socials?: boolean | unknown[]; analytics?: boolean };
};

const createAppKit = vi.fn((_options: AppKitOptions) => ({ subscribeAccount: () => {} }));
const wagmiAdapter = vi.fn((_options: AppKitOptions) => {});
vi.mock('@reown/appkit', () => ({ createAppKit: (o: AppKitOptions) => createAppKit(o) }));
vi.mock('@reown/appkit-adapter-wagmi', () => ({
	WagmiAdapter: class {
		wagmiConfig = { connectors: [] };
		constructor(o: AppKitOptions) {
			wagmiAdapter(o);
		}
	}
}));
vi.mock('@reown/appkit-adapter-bitcoin', () => ({ BitcoinAdapter: class {} }));

const { initModal, projectId, ethReadUrl } = await import('./index');

initModal();
const [options] = createAppKit.mock.calls[0];

describe('the AppKit configuration', () => {
	/**
	 * AppKit syncs EVERY wagmi connection, including the side wallet a Hive
	 * login uses to pay for a swap, and demands a network switch when that
	 * wallet is parked on a chain OsaSwap does not list. The wallet is not the
	 * login; OsaSwap switches the chain itself at send time on both routes.
	 */
	it('never demands a network switch of its own', () => {
		expect(options.allowUnsupportedChain).toBe(true);
	});

	/**
	 * Email and social mint a Reown EMBEDDED wallet, whose key the user does
	 * not hold — unusable as an OsaSwap login, and counted against the plan's
	 * monthly actives. `connectMethodsOrder` only ORDERS what is offered, so
	 * it is not what turns them off.
	 */
	it('offers wallets only', () => {
		expect(options.features?.email).toBe(false);
		expect(options.features?.socials).toBe(false);
	});

	/** A project id that nobody can reach is a relay that refuses the origin,
	 *  which breaks phone pairing and nothing else. */
	it('always has a project id', () => {
		expect(projectId).toMatch(/^[0-9a-f]{32}$/);
	});

	/** Reads need an endpoint whether or not one is configured; unset must
	 *  mean Reown's own, not an empty string handed to viem. */
	it('reads Ethereum through a real endpoint either way', () => {
		expect(ethReadUrl()).toMatch(/^https:\/\/.+/);
		// Whatever it is, the wagmi adapter and AppKit must agree on it.
		const [adapterOptions] = wagmiAdapter.mock.calls[0];
		expect(adapterOptions.customRpcUrls).toEqual(options.customRpcUrls);
	});
});
