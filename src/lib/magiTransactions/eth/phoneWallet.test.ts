/**
 * The phone-wallet signer: starting the wallet layer, proposing a session a
 * phone wallet can actually approve, getting the pairing code onto the screen,
 * and handing back a provider the ordinary send path can use.
 *
 * The relay, the QR and the phone are all out of reach here. What these pin is
 * the wiring that goes wrong SILENTLY, which is every failure this route has
 * actually had: not starting AppKit on the one login that needs it, asking a
 * phone for a chain it has never heard of, losing the pairing code, resuming a
 * session the phone has forgotten, and a relay that refuses the site. Each of
 * those looks identical from outside — a screen that says it is opening a
 * session, forever — so each one is pinned separately.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PhoneWalletProgress } from './phoneWallet';

type UriHandler = (uri: string) => void;
type RelayHandler = (err: { message?: string }) => void;
type Namespaces = Record<string, { chains: string[]; methods: string[]; rpcMap?: object }>;

const disconnectSpy = vi.fn();
const initModalSpy = vi.fn();
const universalProviderSpy = vi.fn();
let connections: unknown[] = [];

/** Let every pending microtask (the dynamic imports included) run. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/** A stand-in for WalletConnect's universal provider. */
function makeProvider(session?: { namespaces?: Record<string, { accounts?: string[] }> }) {
	const uriHandlers: UriHandler[] = [];
	const relay: RelayHandler[] = [];
	const provider = {
		session,
		proposed: null as Namespaces | null,
		defaultChain: null as string | null,
		connectCalls: 0,
		dropped: 0,
		/** What `connect()` does before resolving — the real one emits a code. */
		onConnect: (() => {}) as () => unknown,
		request: async () => null,
		on: (_e: string, fn: UriHandler) => void uriHandlers.push(fn),
		removeListener: (_e: string, fn: UriHandler) => {
			const i = uriHandlers.indexOf(fn);
			if (i >= 0) uriHandlers.splice(i, 1);
		},
		connect: async (opts: { optionalNamespaces: Namespaces }) => {
			provider.connectCalls += 1;
			provider.proposed = opts.optionalNamespaces;
			return provider.onConnect();
		},
		disconnect: async () => {
			provider.dropped += 1;
		},
		setDefaultChain: (c: string) => {
			provider.defaultChain = c;
		},
		client: {
			core: {
				relayer: {
					// Deliberately `function`, and deliberately reading `this`:
					// WalletConnect's own is `off(t,s){this.events.off(t,s)}`, so a
					// call that pulls it off the object first throws. That is the
					// bug this shape exists to catch.
					on: function (this: unknown, _e: string, fn: RelayHandler) {
						if (!this) throw new Error('relayer.on called detached');
						relay.push(fn);
					},
					off: function (this: unknown, _e: string, fn: RelayHandler) {
						if (!this) throw new Error('relayer.off called detached');
						const i = relay.indexOf(fn);
						if (i >= 0) relay.splice(i, 1);
					}
				}
			}
		},
		/** Drive the events the provider really emits mid-connect. */
		emitUri: (uri: string) => uriHandlers.forEach((h) => h(uri)),
		failRelay: (message: string) => relay.forEach((h) => h({ message })),
		uriListenerCount: () => uriHandlers.length,
		relayListenerCount: () => relay.length
	};
	return provider;
}
let provider: ReturnType<typeof makeProvider> | undefined;

vi.mock('$lib/auth/reown', () => ({
	initModal: () => void initModalSpy(),
	projectId: 'test-project',
	ethReadUrl: () => 'https://rpc.test/eth',
	get wagmiConfig() {
		return { connectors: [] };
	},
	get modal() {
		return {
			getUniversalProvider: async () => {
				universalProviderSpy();
				return provider;
			}
		};
	}
}));
vi.mock('@wagmi/core', () => ({
	getConnections: () => connections,
	disconnect: async (...a: unknown[]) => void disconnectSpy(...a)
}));

const { connectPhoneWallet, cancelPhoneWallet, PHONE_WALLET_ID } = await import('./phoneWallet');

/** A session that can sign on Ethereum. */
const EVM_SESSION = { namespaces: { eip155: { accounts: ['eip155:1:0xabc'] } } };

/** Collect the progress a caller would render. */
function recorder() {
	const seen: PhoneWalletProgress[] = [];
	return {
		track: (p: PhoneWalletProgress) => void seen.push(p),
		stages: () => seen.map((p) => p.stage),
		uris: () => seen.flatMap((p) => (p.stage === 'scan' ? [p.uri] : []))
	};
}

beforeEach(() => {
	disconnectSpy.mockReset();
	initModalSpy.mockReset();
	universalProviderSpy.mockReset();
	connections = [];
	provider = makeProvider();
});

describe('connectPhoneWallet', () => {
	/**
	 * THE bug this file exists for. AppKit's wagmi connector proposes the
	 * session its config implies, and the config lists Bitcoin beside Ethereum
	 * because Reown is also the Bitcoin login — so the proposal carried a
	 * `bip122` namespace. MetaMask Mobile is EVM-only: it scanned the code,
	 * said "Connecting with MetaMask…" and never settled. Seen on a real
	 * phone, 2026-12-09.
	 */
	it('asks the phone for Ethereum and nothing else', async () => {
		provider!.onConnect = () => {
			provider!.session = EVM_SESSION;
		};
		await connectPhoneWallet(() => {});

		expect(Object.keys(provider!.proposed!)).toEqual(['eip155']);
		expect(provider!.proposed!['eip155'].chains).toEqual(['eip155:1']);
	});

	/** The signing path makes a dozen reads the wallet never sees; without a
	 *  map they have no endpoint to go to. It must be the endpoint the rest of
	 *  the app reads through, so configuring one covers this session too. */
	it('gives the EVM namespace an RPC endpoint for its reads', async () => {
		await connectPhoneWallet(() => {});
		expect(provider!.proposed!['eip155'].rpcMap).toEqual({ 1: 'https://rpc.test/eth' });
		expect(provider!.proposed!['eip155'].methods).toContain('eth_sendTransaction');
	});

	it('returns the provider, and reports the pairing code on the way', async () => {
		const r = recorder();
		provider!.onConnect = () => provider!.emitUri('wc:deadbeef@2?relay-protocol=irn');

		const got = await connectPhoneWallet(r.track);

		expect(got).toBe(provider);
		// 'approve' last: paired, and the phone still has to sign.
		expect(r.stages()).toEqual(['starting', 'scan', 'approve']);
		expect(r.uris()).toEqual(['wc:deadbeef@2?relay-protocol=irn']);
	});

	/** Requests go to whatever chain was set last, and the session may carry
	 *  more than one. */
	it('points the provider at Ethereum before handing it over', async () => {
		await connectPhoneWallet(() => {});
		expect(provider!.defaultChain).toBe('eip155:1');
	});

	/**
	 * `wagmiConfig` is built by `initModal()` on demand, and a Hive login — the
	 * one login that cannot sign on Ethereum itself, so the only login that
	 * needs a phone — never opens the Reown modal.
	 */
	it('starts the wallet layer, which a Hive login has never opened', async () => {
		await connectPhoneWallet(() => {});
		expect(initModalSpy).toHaveBeenCalled();
		expect(universalProviderSpy).toHaveBeenCalled();
	});

	/**
	 * A live session needs no scan: it is reused and returns at once. That is a
	 * feature — a second swap does not ask for the phone again — but the screen
	 * was still asking for a code that was never coming.
	 */
	it('says it is resuming an Ethereum session, and opens no new one', async () => {
		provider = makeProvider(EVM_SESSION);
		const r = recorder();

		const got = await connectPhoneWallet(r.track);

		expect(got).toBe(provider);
		expect(r.stages()).toEqual(['starting', 'resuming', 'approve']);
		expect(provider.connectCalls).toBe(0);
	});

	/** A Bitcoin login's session would be resumed and then refuse every
	 *  request: worse than having none. */
	it('drops a session that cannot sign on Ethereum, and pairs again', async () => {
		provider = makeProvider({ namespaces: { bip122: { accounts: ['bip122:x:bc1q'] } } });
		await connectPhoneWallet(() => {});
		expect(provider.dropped).toBe(1);
		expect(provider.connectCalls).toBe(1);
	});

	/** Listeners are attached for the connect and taken off after it, whatever
	 *  happened — a leaked one fires on the NEXT swap's pairing. */
	it('unsubscribes afterwards, on success and on failure', async () => {
		await connectPhoneWallet(() => {});
		expect(provider!.uriListenerCount()).toBe(0);
		expect(provider!.relayListenerCount()).toBe(0);

		provider = makeProvider();
		provider.onConnect = () => {
			throw new Error('user rejected');
		};
		await expect(connectPhoneWallet(() => {})).rejects.toThrow('user rejected');
		expect(provider.uriListenerCount()).toBe(0);
		expect(provider.relayListenerCount()).toBe(0);
	});

	/**
	 * Reported from a real browser, 2026-12-09: "can't access property
	 * 'events', this is undefined", seconds into the swap page. The relay
	 * unsubscribe was written `(relayer.off ?? relayer.removeListener)?.(…)`,
	 * which calls it DETACHED — and WalletConnect's is
	 * `off(t,s){this.events.off(t,s)}`. It threw from the cleanup that runs the
	 * instant the pairing settles, so a session the phone had just approved
	 * died there and the error named none of it.
	 */
	it('unsubscribes from the relay as a method, not detached', async () => {
		provider!.onConnect = () => {
			provider!.session = EVM_SESSION;
		};
		await expect(connectPhoneWallet(() => {})).resolves.toBe(provider);
		expect(provider!.relayListenerCount()).toBe(0);
	});

	it('other values are not mistaken for a code', async () => {
		const r = recorder();
		provider!.onConnect = () => provider!.emitUri(42 as unknown as string);
		await connectPhoneWallet(r.track);
		expect(r.uris()).toEqual([]);
	});

	/** Connecting without ever producing a code is the hang the user cannot
	 *  see into. */
	it('gives up when no code turns up', async () => {
		provider!.onConnect = () => new Promise(() => {});
		await expect(connectPhoneWallet(() => {}, { codeTimeoutMs: 5 })).rejects.toThrow(
			/never handed back a code/
		);
	});

	/** Once a code is up the wait is the user walking to find their phone,
	 *  and timing THAT out would cancel a connection about to succeed. */
	it('does not time out a connection that has a code on screen', async () => {
		let approve: (() => void) | undefined;
		provider!.onConnect = () => {
			provider!.emitUri('wc:slowscan@2');
			return new Promise<void>((r) => (approve = r));
		};

		const pending = connectPhoneWallet(() => {});
		await settle();
		await new Promise((r) => setTimeout(r, 20));
		approve?.();

		await expect(pending).resolves.toBe(provider);
	});

	/**
	 * The relay closes with 3000 "Unauthorized: origin not allowed" when the
	 * site is not on the WalletConnect project's allowed-domains list. No code,
	 * no error, no end.
	 */
	it('names a relay that refuses this site, instead of waiting it out', async () => {
		provider!.onConnect = () => {
			provider!.failRelay(
				'WebSocket connection closed abnormally with code: 3000 (Unauthorized: origin not allowed)'
			);
			return new Promise(() => {});
		};
		await expect(connectPhoneWallet(() => {}, { codeTimeoutMs: 10_000 })).rejects.toThrow(
			/not set up for this site/
		);
	});

	it('reports any other relay failure as a relay failure', async () => {
		provider!.onConnect = () => {
			provider!.failRelay('socket hang up');
			return new Promise(() => {});
		};
		await expect(connectPhoneWallet(() => {}, { codeTimeoutMs: 10_000 })).rejects.toThrow(
			/could not reach its relay/
		);
	});

	/** A socket that drops while the user is mid-scan may still recover, and
	 *  failing then would cancel a pairing they are about to approve. */
	it('a relay wobble after the code is up does not cancel the pairing', async () => {
		let approve: (() => void) | undefined;
		provider!.onConnect = () => {
			provider!.emitUri('wc:midscan@2');
			provider!.failRelay('WebSocket connection closed abnormally with code: 1006');
			return new Promise<void>((r) => (approve = r));
		};

		const pending = connectPhoneWallet(() => {}, { codeTimeoutMs: 10_000 });
		await settle();
		approve?.();

		await expect(pending).resolves.toBe(provider);
	});

	it('says so when the wallet layer cannot be started at all', async () => {
		provider = undefined;
		await expect(connectPhoneWallet(() => {})).rejects.toThrow(/could not be started/);
	});
});

describe('cancelPhoneWallet', () => {
	it('disconnects a WalletConnect connection that reached wagmi', async () => {
		const wc = { connector: { id: PHONE_WALLET_ID } };
		connections = [{ connector: { id: 'io.metamask' } }, wc];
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
		provider = makeProvider(EVM_SESSION);
		await cancelPhoneWallet();
		expect(provider.dropped).toBe(1);
	});

	it('is quiet when there is nothing to cancel', async () => {
		await cancelPhoneWallet();
		expect(disconnectSpy).not.toHaveBeenCalled();
		expect(provider!.dropped).toBe(0);
	});
});
