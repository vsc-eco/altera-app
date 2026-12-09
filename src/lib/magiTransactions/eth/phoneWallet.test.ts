/**
 * The phone-wallet signer: starting the wallet layer, finding AppKit's
 * WalletConnect connector, surfacing its pairing URI, and handing back a
 * provider the ordinary send path can use.
 *
 * The relay, the QR and the phone are all out of reach here. What these pin is
 * the wiring that goes wrong silently: starting AppKit on a login that never
 * opened it, waiting for a connector that is registered asynchronously,
 * listening on the right event for the URI, taking the provider from the
 * connector rather than assuming one, and failing with a sentence a user can
 * act on — because the alternative is a Swap button that spins forever, or the
 * one that shipped: a dead end on the only login that needs this route.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Handler = (payload: { type: string; data?: unknown }) => void;
type Watcher = () => void;

const provider = { request: async () => null };
let connectors: unknown[] = [];
let wagmiConfig: unknown = { connectors: [] };
/** What `connect()` does before resolving — the real one emits the URI. */
let onConnect: () => void = () => {};
const connectSpy = vi.fn();
const disconnectSpy = vi.fn();
const initModalSpy = vi.fn();
const universalProviderSpy = vi.fn();
let connections: unknown[] = [];
let watchers: Watcher[] = [];
/** Let every pending microtask (both dynamic imports included) run. */
const settle = () => new Promise((r) => setTimeout(r, 0));
/** Fired by `watchConnectors`' subscribers, as wagmi does on a connector add. */
function announceConnectors() {
	for (const w of [...watchers]) w();
}

vi.mock('$lib/auth/reown', () => ({
	initModal: () => void initModalSpy(),
	get wagmiConfig() {
		return wagmiConfig;
	},
	get modal() {
		return { getUniversalProvider: async () => void universalProviderSpy() };
	}
}));
vi.mock('@wagmi/core', () => ({
	connect: async (...a: unknown[]) => {
		connectSpy(...a);
		onConnect();
	},
	getConnections: () => connections,
	disconnect: async (...a: unknown[]) => void disconnectSpy(...a),
	watchConnectors: (_cfg: unknown, { onChange }: { onChange: Watcher }) => {
		watchers.push(onChange);
		return () => {
			watchers = watchers.filter((w) => w !== onChange);
		};
	}
}));

const { connectPhoneWallet, cancelPhoneWallet, PHONE_WALLET_ID } = await import('./phoneWallet');

/** A stand-in for AppKit's WalletConnect connector. */
function wcConnector(opts: { provider?: unknown } = {}) {
	const handlers: Record<string, Handler[]> = {};
	return {
		id: PHONE_WALLET_ID,
		emitter: {
			on: (e: string, h: Handler) => void (handlers[e] ??= []).push(h),
			off: (e: string, h: Handler) => {
				handlers[e] = (handlers[e] ?? []).filter((x) => x !== h);
			}
		},
		getProvider: async () => ('provider' in opts ? opts.provider : provider),
		/** Drive the event the connector really emits mid-connect. */
		emit: (type: string, data?: unknown) => handlers['message']?.forEach((h) => h({ type, data })),
		listenerCount: () => (handlers['message'] ?? []).length
	};
}

beforeEach(() => {
	connectSpy.mockReset();
	disconnectSpy.mockReset();
	initModalSpy.mockReset();
	universalProviderSpy.mockReset();
	connections = [];
	onConnect = () => {};
	connectors = [];
	watchers = [];
	wagmiConfig = { connectors };
});

describe('connectPhoneWallet', () => {
	it('returns the connector’s provider, and reports the pairing URI on the way', async () => {
		const c = wcConnector();
		connectors.push(c);
		const seen: string[] = [];
		onConnect = () => c.emit('display_uri', 'wc:deadbeef@2?relay-protocol=irn');

		const got = await connectPhoneWallet((uri) => seen.push(uri));

		expect(got).toBe(provider);
		expect(seen).toEqual(['wc:deadbeef@2?relay-protocol=irn']);
		expect(connectSpy).toHaveBeenCalledTimes(1);
	});

	/**
	 * The bug this route shipped with. `wagmiConfig` is built by `initModal()`
	 * on demand, and a Hive login — the one login that cannot sign on Ethereum
	 * itself, so the only login that needs a phone — never opens the Reown
	 * modal. Reading the config without starting it reported "not ready yet"
	 * and no QR was ever drawn.
	 */
	it('starts the wallet layer, which a Hive login has never opened', async () => {
		connectors.push(wcConnector());
		await connectPhoneWallet(() => {});
		expect(initModalSpy).toHaveBeenCalled();
	});

	/**
	 * AppKit adds the connector from `setUniversalProvider`, after its relay
	 * init resolves — so it is absent on the first read and arrives later.
	 * Reading once called that "not available in this build".
	 */
	it('waits for the connector AppKit registers asynchronously', async () => {
		const pending = connectPhoneWallet(() => {});
		await settle();
		expect(connectSpy).not.toHaveBeenCalled();
		expect(universalProviderSpy).toHaveBeenCalled();

		connectors.push(wcConnector());
		announceConnectors();

		await expect(pending).resolves.toBe(provider);
	});

	/** A live session needs no scan: the connector returns without emitting,
	 *  and a second swap in the same visit must not demand the phone again. */
	it('no URI is emitted when a session already exists', async () => {
		connectors.push(wcConnector());
		const seen: string[] = [];
		const got = await connectPhoneWallet((uri) => seen.push(uri));
		expect(got).toBe(provider);
		expect(seen).toEqual([]);
	});

	/** The listener is attached for the connect and taken off after it,
	 *  whatever happened — a leaked one fires on the NEXT swap's pairing. */
	it('unsubscribes afterwards, on success and on failure', async () => {
		const ok = wcConnector();
		connectors.push(ok);
		await connectPhoneWallet(() => {});
		expect(ok.listenerCount()).toBe(0);

		connectors.length = 0;
		const bad = wcConnector();
		connectors.push(bad);
		onConnect = () => {
			throw new Error('user rejected');
		};
		await expect(connectPhoneWallet(() => {})).rejects.toThrow('user rejected');
		expect(bad.listenerCount()).toBe(0);
	});

	/** The connector watch is a subscription: left running it fires on every
	 *  later connector change for the life of the page. */
	it('stops watching once it has the connector', async () => {
		const pending = connectPhoneWallet(() => {});
		await settle();
		connectors.push(wcConnector());
		announceConnectors();
		await pending;
		expect(watchers).toEqual([]);
	});

	it('other event types are not mistaken for the URI', async () => {
		const c = wcConnector();
		connectors.push(c);
		const seen: string[] = [];
		onConnect = () => {
			c.emit('connecting');
			c.emit('display_uri', 42); // not a string: not a URI
		};
		await connectPhoneWallet((uri) => seen.push(uri));
		expect(seen).toEqual([]);
	});

	it('gives up with a way forward when the connector never arrives', async () => {
		await expect(connectPhoneWallet(() => {}, { timeoutMs: 5 })).rejects.toThrow(
			/WalletConnect did not start up/
		);
		expect(watchers).toEqual([]);
	});

	it('says so when the wallet layer cannot be started at all', async () => {
		wagmiConfig = null;
		await expect(connectPhoneWallet(() => {})).rejects.toThrow(/could not be started/);
	});

	/** Connecting but handing back nothing to sign with is the failure that
	 *  would otherwise surface as "cannot read property request of undefined". */
	it('says so when the session yields no provider', async () => {
		connectors.push(wcConnector({ provider: undefined }));
		await expect(connectPhoneWallet(() => {})).rejects.toThrow(/no provider to sign with/);
	});
});

describe('cancelPhoneWallet', () => {
	it('disconnects only the WalletConnect session', async () => {
		const wc = { connector: { id: PHONE_WALLET_ID } };
		const injected = { connector: { id: 'io.metamask' } };
		connections = [injected, wc];
		await cancelPhoneWallet();
		expect(disconnectSpy).toHaveBeenCalledTimes(1);
		expect(disconnectSpy.mock.calls[0][1]).toEqual({ connector: wc.connector });
	});

	it('is quiet when there is nothing to cancel', async () => {
		await expect(cancelPhoneWallet()).resolves.toBeUndefined();
		expect(disconnectSpy).not.toHaveBeenCalled();
	});
});
