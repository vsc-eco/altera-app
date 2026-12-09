/**
 * The phone-wallet signer: starting the wallet layer, finding AppKit's
 * WalletConnect connector, getting the pairing code onto the screen, and
 * handing back a provider the ordinary send path can use.
 *
 * The relay, the QR and the phone are all out of reach here. What these pin is
 * the wiring that goes wrong SILENTLY, which is every failure this route has
 * actually had: not starting AppKit on the one login that needs it, reading a
 * connector that is registered asynchronously, losing the pairing code on its
 * way out of the connector, and resuming a session the phone has forgotten.
 * Each of those looks identical from the outside — a screen that says it is
 * opening a session, forever — so each one is pinned separately.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PhoneWalletProgress } from './phoneWallet';

type Handler = (payload: { type: string; data?: unknown }) => void;
type UriHandler = (uri: string) => void;
type Watcher = () => void;

const provider = { request: async () => null };
let connectors: unknown[] = [];
let wagmiConfig: unknown = { connectors: [] };
/** What `connect()` does before resolving — the real one emits the code. */
let onConnect: () => unknown = () => {};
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

/** A stand-in for WalletConnect's universal provider and its relayer. */
function makeUniversal(session?: unknown) {
	const handlers: UriHandler[] = [];
	const relay: ((err: { message?: string }) => void)[] = [];
	return {
		session,
		on: (_event: string, fn: UriHandler) => void handlers.push(fn),
		removeListener: (_event: string, fn: UriHandler) => {
			const i = handlers.indexOf(fn);
			if (i >= 0) handlers.splice(i, 1);
		},
		disconnect: async () => void 0,
		client: {
			core: {
				relayer: {
					on: (_e: string, fn: (err: { message?: string }) => void) => void relay.push(fn),
					off: (_e: string, fn: (err: { message?: string }) => void) => {
						const i = relay.indexOf(fn);
						if (i >= 0) relay.splice(i, 1);
					}
				}
			}
		},
		/** Drive the events the provider really emits mid-connect. */
		emitUri: (uri: string) => handlers.forEach((h) => h(uri)),
		failRelay: (message: string) => relay.forEach((h) => h({ message })),
		listenerCount: () => handlers.length,
		relayListenerCount: () => relay.length
	};
}
let universal: ReturnType<typeof makeUniversal> | undefined;

vi.mock('$lib/auth/reown', () => ({
	initModal: () => void initModalSpy(),
	get wagmiConfig() {
		return wagmiConfig;
	},
	get modal() {
		return {
			getUniversalProvider: async () => {
				universalProviderSpy();
				return universal;
			}
		};
	}
}));
vi.mock('@wagmi/core', () => ({
	connect: async (...a: unknown[]) => {
		connectSpy(...a);
		await onConnect();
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

/** Collect the progress a caller would render. */
function recorder() {
	const seen: PhoneWalletProgress[] = [];
	return {
		seen,
		track: (p: PhoneWalletProgress) => void seen.push(p),
		stages: () => seen.map((p) => p.stage),
		uris: () => seen.flatMap((p) => (p.stage === 'scan' ? [p.uri] : []))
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
	universal = makeUniversal();
	wagmiConfig = { connectors };
});

describe('connectPhoneWallet', () => {
	it('returns the connector’s provider, and reports the pairing code on the way', async () => {
		const c = wcConnector();
		connectors.push(c);
		const r = recorder();
		onConnect = () => c.emit('display_uri', 'wc:deadbeef@2?relay-protocol=irn');

		const got = await connectPhoneWallet(r.track);

		expect(got).toBe(provider);
		expect(r.stages()).toEqual(['starting', 'scan']);
		expect(r.uris()).toEqual(['wc:deadbeef@2?relay-protocol=irn']);
		expect(connectSpy).toHaveBeenCalledTimes(1);
	});

	/**
	 * The bug this route shipped with. `wagmiConfig` is built by `initModal()`
	 * on demand, and a Hive login — the one login that cannot sign on Ethereum
	 * itself, so the only login that needs a phone — never opens the Reown
	 * modal. Reading the config without starting it reported "not ready yet"
	 * and no code was ever drawn.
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

	/**
	 * The code is taken from BOTH the connector's emitter and the provider that
	 * emits it in the first place. AppKit's forwarding is conditional on state
	 * a previous aborted connect can leave set, and a code that never arrives
	 * is a screen that waits for a scan that cannot happen.
	 */
	it('takes the code from the provider when the connector does not forward it', async () => {
		connectors.push(wcConnector());
		const r = recorder();
		onConnect = () => universal?.emitUri('wc:fromtheprovider@2');

		await connectPhoneWallet(r.track);

		expect(r.uris()).toEqual(['wc:fromtheprovider@2']);
	});

	/** Both sources carry the same code; the user must not see it twice. */
	it('reports one code once, however many sources announce it', async () => {
		const c = wcConnector();
		connectors.push(c);
		const r = recorder();
		onConnect = () => {
			c.emit('display_uri', 'wc:same@2');
			universal?.emitUri('wc:same@2');
		};

		await connectPhoneWallet(r.track);

		expect(r.uris()).toEqual(['wc:same@2']);
	});

	/**
	 * A live session needs no scan: the connector reuses it and returns. That
	 * is a feature — a second swap does not ask for the phone again — but the
	 * screen was still asking for a code that was never coming.
	 */
	it('says it is resuming when a session already exists, and shows no code', async () => {
		universal = makeUniversal({ topic: 'already-paired' });
		connectors.push(wcConnector());
		const r = recorder();

		const got = await connectPhoneWallet(r.track);

		expect(got).toBe(provider);
		expect(r.stages()).toEqual(['starting', 'resuming']);
		expect(r.uris()).toEqual([]);
	});

	/** The listeners are attached for the connect and taken off after it,
	 *  whatever happened — a leaked one fires on the NEXT swap's pairing. */
	it('unsubscribes from both sources afterwards, on success and on failure', async () => {
		const ok = wcConnector();
		connectors.push(ok);
		await connectPhoneWallet(() => {});
		expect(ok.listenerCount()).toBe(0);
		expect(universal?.listenerCount()).toBe(0);

		connectors.length = 0;
		const bad = wcConnector();
		connectors.push(bad);
		onConnect = () => {
			throw new Error('user rejected');
		};
		await expect(connectPhoneWallet(() => {})).rejects.toThrow('user rejected');
		expect(bad.listenerCount()).toBe(0);
		expect(universal?.listenerCount()).toBe(0);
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

	it('other event types are not mistaken for the code', async () => {
		const c = wcConnector();
		connectors.push(c);
		const r = recorder();
		onConnect = () => {
			c.emit('connecting');
			c.emit('display_uri', 42); // not a string: not a URI
		};
		await connectPhoneWallet(r.track);
		expect(r.uris()).toEqual([]);
	});

	it('gives up with a way forward when the connector never arrives', async () => {
		await expect(connectPhoneWallet(() => {}, { timeoutMs: 5 })).rejects.toThrow(
			/WalletConnect did not start up/
		);
		expect(watchers).toEqual([]);
	});

	/** Connecting without ever producing a code, and without a session to
	 *  resume, is the hang the user cannot see into. */
	it('gives up when no code and no session turn up', async () => {
		connectors.push(wcConnector());
		onConnect = () => new Promise(() => {});
		await expect(connectPhoneWallet(() => {}, { codeTimeoutMs: 5 })).rejects.toThrow(
			/never handed back a code/
		);
	});

	/** Once a code is up the wait is the user walking to find their phone,
	 *  and timing THAT out would cancel a connection about to succeed. */
	it('does not time out a connection that has a code on screen', async () => {
		const c = wcConnector();
		connectors.push(c);
		let approve: (() => void) | undefined;
		onConnect = () => {
			c.emit('display_uri', 'wc:slowscan@2');
			return new Promise<void>((r) => (approve = r));
		};

		const pending = connectPhoneWallet(() => {});
		await settle();
		await new Promise((r) => setTimeout(r, 20));
		approve?.();

		await expect(pending).resolves.toBe(provider);
	});

	/**
	 * The failure this route actually had in the wild, and the one with no
	 * other symptom: the relay closes with 3000 "Unauthorized: origin not
	 * allowed" because the site is not on the WalletConnect project's
	 * allowed-domains list. No code, no error, no end — just a screen saying
	 * it is opening a session.
	 */
	it('names a relay that refuses this site, instead of waiting it out', async () => {
		connectors.push(wcConnector());
		onConnect = () => {
			universal?.failRelay(
				'WebSocket connection closed abnormally with code: 3000 (Unauthorized: origin not allowed)'
			);
			return new Promise(() => {});
		};
		await expect(connectPhoneWallet(() => {}, { codeTimeoutMs: 10_000 })).rejects.toThrow(
			/not set up for this site/
		);
	});

	it('reports any other relay failure as a relay failure', async () => {
		connectors.push(wcConnector());
		onConnect = () => {
			universal?.failRelay('socket hang up');
			return new Promise(() => {});
		};
		await expect(connectPhoneWallet(() => {}, { codeTimeoutMs: 10_000 })).rejects.toThrow(
			/could not reach its relay/
		);
	});

	/** A socket that drops while the user is mid-scan may still recover, and
	 *  failing then would cancel a pairing they are about to approve. */
	it('a relay wobble after the code is up does not cancel the pairing', async () => {
		const c = wcConnector();
		connectors.push(c);
		let approve: (() => void) | undefined;
		onConnect = () => {
			c.emit('display_uri', 'wc:midscan@2');
			universal?.failRelay('WebSocket connection closed abnormally with code: 1006');
			return new Promise<void>((r) => (approve = r));
		};

		const pending = connectPhoneWallet(() => {}, { codeTimeoutMs: 10_000 });
		await settle();
		approve?.();

		await expect(pending).resolves.toBe(provider);
	});

	it('stops listening to the relay afterwards', async () => {
		connectors.push(wcConnector());
		await connectPhoneWallet(() => {});
		expect(universal?.relayListenerCount()).toBe(0);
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

	/**
	 * The session outlives the wagmi connection, and it is what a later attempt
	 * silently RESUMES — so cancelling has to reach it, or a session the phone
	 * has forgotten is resumed forever with no way out.
	 */
	it('drops the underlying session too', async () => {
		universal = makeUniversal({ topic: 'stale' });
		const dropped = vi.fn();
		universal.disconnect = async () => void dropped();
		await cancelPhoneWallet();
		expect(dropped).toHaveBeenCalledTimes(1);
	});

	it('is quiet when there is nothing to cancel', async () => {
		await cancelPhoneWallet();
		expect(disconnectSpy).not.toHaveBeenCalled();
	});
});
