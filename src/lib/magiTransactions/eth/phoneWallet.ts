/**
 * Sign an Ethereum transfer with a wallet that is on the user's PHONE, from a
 * desktop browser that has no Ethereum extension — WalletConnect's QR, scanned
 * by MetaMask Mobile, Rabby Mobile, Trust and the rest.
 *
 * Why this exists: a swap paid from Ethereum carries its instruction in the
 * calldata of a transfer the depositor signs, so unlike Bitcoin there is no
 * address anyone else can pay on the user's behalf — the sender must sign. A
 * Hive user on a desktop with no extension could therefore select ETH on
 * Ethereum as a source and then not be able to complete it. The phone is the
 * missing signer.
 *
 * ## One WalletConnect client, not two
 *
 * The obvious implementation — construct `@walletconnect/ethereum-provider`
 * here — would be a SECOND WalletConnect client in the page, sharing
 * localStorage (`wc@2:…`) with the one AppKit already runs for Reown logins.
 * Two clients over one session store is how a login gets silently dropped. So
 * this reuses the connector AppKit's wagmi adapter already registered
 * (`walletConnect`, built on its universal provider): one client, one store.
 *
 * ## AppKit is not running yet, and its connector arrives late
 *
 * Both halves of that cost a session if assumed away, and the first one did:
 *
 *  - `wagmiConfig` is built by `initModal()`, ON DEMAND. A Hive login never
 *    opens the Reown modal, so on the one login that needs this route most
 *    there was no config at all and the route died on "the wallet connector is
 *    not ready yet" before a QR was ever drawn. `initModal()` is called here,
 *    and is safe to call repeatedly.
 *  - Even then the `walletConnect` connector is NOT in `cfg.connectors` when
 *    `initModal()` returns. AppKit registers it from
 *    `WagmiAdapter.setUniversalProvider`, which runs only once its
 *    UniversalProvider has initialised — a trip to the relay. Reading the list
 *    once reports "WalletConnect is not available in this build" for what is
 *    really a wallet layer two seconds from ready, so this WAITS for it.
 *
 * ## Where the pairing code comes from, twice over
 *
 * AppKit forwards the provider's `display_uri` onto the wagmi connector's
 * emitter (`message: { type: 'display_uri' }`), and that forwarding is
 * conditional on bookkeeping inside the connector that a previous aborted
 * connect can leave in the wrong state. The SAME universal provider emits the
 * event itself, so both are listened to and the first one through wins. A
 * dropped code is indistinguishable from a wallet layer that is simply slow —
 * the screen reads "opening a session" either way, forever — so this also
 * gives up, loudly, if no code and no existing session appear in time.
 *
 * ## It must not become the login
 *
 * The connector is a wagmi connector, so connecting it would otherwise make
 * that wallet the Reown login — exactly what `sideWallet.ts` exists to stop,
 * and it stops this too: its sweep disconnects any wagmi connection the send
 * created, whatever kind. The CALLER is responsible for wrapping the connect
 * AND the signing in one `withSideWallet(PHONE_WALLET_ID, …)`, so that
 * suppression spans the whole scan window — which, with a phone involved, is
 * however long the user takes to find it, not the two seconds an extension
 * takes to prompt. Starting AppKit from inside that guard is deliberate: the
 * account subscription it installs checks `sideWalletActive()` first, so a
 * stale session restored on start-up cannot replace the login.
 */
import type { Eip1193 } from './magiDeposit';

/** The wagmi connector id, which is also what `withSideWallet` is keyed on. */
export const PHONE_WALLET_ID = 'walletConnect';

/** What the user sees named on the button and in the signing line. */
export const PHONE_WALLET_LABEL = 'Phone wallet';

/**
 * How long to wait for AppKit to register the connector before giving up.
 *
 * Generous on purpose: this is relay set-up on whatever connection the user
 * has, and the alternative to waiting is telling someone with a perfectly
 * good phone that their wallet does not exist.
 */
const CONNECTOR_READY_MS = 20_000;

/**
 * How long to wait for a pairing code once the connect has started.
 *
 * Only runs while there is nothing to show: once a code is up, or a session is
 * being resumed, the wait belongs to the user and is not timed.
 */
const PAIRING_CODE_MS = 25_000;

/**
 * Where the connection has got to, so the screen can say which of the three
 * very different waits the user is in rather than one sentence for all of
 * them.
 */
export type PhoneWalletProgress =
	/** Waiting on the wallet layer; nothing to show yet. */
	| { stage: 'starting' }
	/** A pairing code is live: show it. */
	| { stage: 'scan'; uri: string }
	/** A session approved earlier is being reused — NO code is coming. */
	| { stage: 'resuming' };

type Emitted = { type: string; data?: unknown };

/** The slice of WalletConnect's universal provider used here. */
type UriSource = {
	on?: (event: 'display_uri', fn: (uri: string) => void) => void;
	removeListener?: (event: 'display_uri', fn: (uri: string) => void) => void;
	session?: unknown;
	/** SignClient → Core → Relayer, where socket failures are announced. */
	client?: { core?: { relayer?: RelayEvents } };
};

type RelayFailure = { message?: string };
type RelayEvents = {
	on?: (event: 'relayer_error', fn: (err: RelayFailure) => void) => void;
	off?: (event: 'relayer_error', fn: (err: RelayFailure) => void) => void;
	removeListener?: (event: 'relayer_error', fn: (err: RelayFailure) => void) => void;
};

/**
 * What to tell the user about a relay that closed on us.
 *
 * The one worth naming is a project whose allowed-domains list does not
 * include the site: the relay closes with code 3000, "Unauthorized: origin not
 * allowed", and NOTHING else happens — no code, no error, no end. Nobody using
 * the site can fix that, so the sentence sends them to the route that works
 * and the detail goes to the console for whoever runs it.
 */
function relayRefusal(detail: string): string {
	return /origin not allowed|unauthorized/i.test(detail)
		? 'Phone signing is not set up for this site: WalletConnect refused a connection from this domain. Use a wallet in this browser instead.'
		: 'WalletConnect could not reach its relay, so there is no code to scan. Try again, or use a wallet in this browser.';
}

/**
 * Watch for the socket failure that would otherwise be an endless wait.
 *
 * Only while there is nothing on screen yet: once a code is up a dropped
 * socket may still recover, and failing then would cancel a pairing the user
 * is in the middle of approving.
 */
function watchRelay(source: UriSource | undefined, onFailure: (detail: string) => void): () => void {
	const relayer = source?.client?.core?.relayer;
	if (!relayer?.on) return () => {};
	const handler = (err: RelayFailure) => onFailure(err?.message ?? 'the relay closed the connection');
	relayer.on('relayer_error', handler);
	return () => {
		(relayer.off ?? relayer.removeListener)?.('relayer_error', handler);
	};
}
type WagmiCore = typeof import('@wagmi/core');
type Reown = typeof import('$lib/auth/reown');
type WagmiCfg = NonNullable<Reown['wagmiConfig']>;
type WcConnector = WagmiCfg['connectors'][number];

/**
 * The `walletConnect` connector, once AppKit has registered it.
 *
 * Resolves at once when it is already there — a second swap in the same visit
 * never waits.
 */
async function phoneConnector(
	cfg: WagmiCfg,
	core: WagmiCore,
	modal: Reown['modal'],
	timeoutMs: number
): Promise<WcConnector> {
	const find = () => cfg.connectors.find((c) => c.id === PHONE_WALLET_ID);
	const ready = find();
	if (ready) return ready;

	// Asking for the universal provider starts its initialisation if nothing
	// else has. It is not what tells us the connector landed — the adapter adds
	// that afterwards — so the watch below is still what resolves this.
	void Promise.resolve(modal?.getUniversalProvider?.()).catch(() => {});

	return await new Promise<WcConnector>((resolve, reject) => {
		let settled = false;
		// Replaced below by the real unsubscribe. `finish` can only run after
		// that, so the placeholder is never the one called — it is here so the
		// timer and the watch can refer to each other.
		let unwatch: () => void = () => {};
		const finish = (act: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			unwatch();
			act();
		};
		const timer = setTimeout(
			() =>
				finish(() =>
					reject(
						new Error(
							'WalletConnect did not start up, so the QR could not be opened. Check your connection and try again, or use a wallet in this browser.'
						)
					)
				),
			timeoutMs
		);
		unwatch = core.watchConnectors(cfg, {
			onChange: () => {
				const c = find();
				if (c) finish(() => resolve(c));
			}
		});
		// One more look: it may have been registered between the first read and
		// the subscription, and that gap is exactly where a wait hangs forever.
		const late = find();
		if (late) finish(() => resolve(late));
	});
}

/**
 * Resolve `work`, unless nothing to show has turned up by the deadline.
 *
 * `showing` is asked only when the timer fires: a code that arrived in time
 * excuses the wait entirely, because from then on it is the user walking to
 * find their phone.
 */
function withPairingDeadline<T>(
	work: Promise<T>,
	showing: () => boolean,
	ms: number
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => {
			if (showing()) return;
			reject(
				new Error(
					'WalletConnect never handed back a code to scan. Try again, or use a wallet in this browser.'
				)
			);
		}, ms);
		work.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(err) => {
				clearTimeout(timer);
				reject(err);
			}
		);
	});
}

/** AppKit's universal provider, if it can be had; never throws. */
async function uriSource(modal: Reown['modal']): Promise<UriSource | undefined> {
	try {
		return (await modal?.getUniversalProvider?.()) as UriSource | undefined;
	} catch {
		return undefined;
	}
}

/**
 * Open a WalletConnect session and hand back its EIP-1193 provider.
 *
 * `onProgress` is called as the connection moves: `starting`, then either a
 * `scan` carrying the pairing URI to render as a QR, or `resuming` when a
 * session approved earlier in this visit is reused — which is a feature (a
 * second swap does not ask for the phone again) but produces NO code, so the
 * screen must stop asking for a scan.
 *
 * The provider returned is the same shape the injected wallets give, so every
 * check and every send downstream is unchanged.
 */
export async function connectPhoneWallet(
	onProgress: (progress: PhoneWalletProgress) => void,
	opts: { timeoutMs?: number; codeTimeoutMs?: number } = {}
): Promise<Eip1193> {
	const reown = await import('$lib/auth/reown');
	const core = await import('@wagmi/core');
	// Builds `wagmiConfig` and the AppKit instance if this visit has not needed
	// them yet, which on a Hive login it has not. Read the bindings OFF THE
	// NAMESPACE afterwards: destructuring above this line would capture the
	// nulls it is here to replace.
	reown.initModal();
	const cfg = reown.wagmiConfig;
	if (!cfg) {
		throw new Error('The wallet connector could not be started. Reload the page and try again.');
	}
	onProgress({ stage: 'starting' });
	const connector = await phoneConnector(
		cfg,
		core,
		reown.modal,
		opts.timeoutMs ?? CONNECTOR_READY_MS
	);

	let code: string | null = null;
	const report = (uri: unknown) => {
		if (typeof uri !== 'string' || !uri || uri === code) return;
		code = uri;
		onProgress({ stage: 'scan', uri });
	};
	// The connector announces the pairing URI on its own emitter as
	// `message: { type: 'display_uri' }` (WalletConnectConnector.onDisplayUri).
	const onMessage = (payload: Emitted) => {
		if (payload?.type === 'display_uri') report(payload.data);
	};
	connector.emitter?.on?.('message', onMessage as never);
	// And the provider it is built on announces it directly. Both, because the
	// forwarding above has conditions attached to it and a lost code leaves the
	// screen waiting for a scan that can never happen.
	const announcer = await uriSource(reown.modal);
	announcer?.on?.('display_uri', report);

	// A session already approved is reused without a new code.
	const resuming = !!announcer?.session;
	if (resuming) onProgress({ stage: 'resuming' });

	let refuse: ((err: Error) => void) | undefined;
	const refused = new Promise<never>((_, reject) => {
		refuse = reject;
	});
	const stopRelayWatch = watchRelay(announcer, (detail) => {
		if (code !== null || resuming) return;
		console.error('WalletConnect relay closed the connection:', detail);
		refuse?.(new Error(relayRefusal(detail)));
	});

	try {
		await withPairingDeadline(
			Promise.race([core.connect(cfg, { connector }), refused]),
			() => code !== null || resuming,
			opts.codeTimeoutMs ?? PAIRING_CODE_MS
		);
	} finally {
		stopRelayWatch();
		connector.emitter?.off?.('message', onMessage as never);
		announcer?.removeListener?.('display_uri', report);
	}

	const provider = (await connector.getProvider()) as Eip1193 | undefined;
	if (!provider || typeof provider.request !== 'function') {
		throw new Error('The phone wallet connected but returned no provider to sign with.');
	}
	return provider;
}

/**
 * Drop the WalletConnect session.
 *
 * `withSideWallet`'s sweep already disconnects it after a send, so this is for
 * the user backing out of the QR before scanning: without it the pairing stays
 * open and the next attempt silently reuses a session the user thinks they
 * cancelled.
 */
export async function cancelPhoneWallet(): Promise<void> {
	try {
		const reown = await import('$lib/auth/reown');
		const core = await import('@wagmi/core');
		const cfg = reown.wagmiConfig;
		if (cfg) {
			for (const c of core.getConnections(cfg)) {
				if (c.connector.id === PHONE_WALLET_ID) {
					await core.disconnect(cfg, { connector: c.connector }).catch(() => {});
				}
			}
		}
		// The WalletConnect session outlives the wagmi connection that opened
		// it, and it is what a later attempt silently RESUMES. If the phone has
		// since forgotten it, resuming is a wait with no end and no code, so
		// cancelling has to reach the session itself or there is no way out.
		//
		// Safe: the phone route is offered only to logins that cannot sign on
		// Ethereum themselves (`needsEvmWallet`), which excludes every Reown
		// login — so this session is never the one holding the login.
		const provider = (await reown.modal?.getUniversalProvider?.()) as
			| { session?: unknown; disconnect?: () => Promise<void> }
			| undefined;
		if (provider?.session) await provider.disconnect?.().catch(() => {});
	} catch {
		/* Cancelling is best-effort: nothing downstream depends on it. */
	}
}
