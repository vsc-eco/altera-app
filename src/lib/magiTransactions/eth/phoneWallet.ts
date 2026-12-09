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

type Emitted = { type: string; data?: unknown };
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
 * Open a WalletConnect session and hand back its EIP-1193 provider.
 *
 * `onUri` is called with the pairing URI to render as a QR. It may never be
 * called: if a session is already live (the user scanned earlier in this
 * visit) the connector reuses it and returns at once, which is a feature — a
 * second swap does not ask for the phone again.
 *
 * The provider returned is the same shape the injected wallets give, so every
 * check and every send downstream is unchanged.
 */
export async function connectPhoneWallet(
	onUri: (uri: string) => void,
	opts: { timeoutMs?: number } = {}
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
	const connector = await phoneConnector(
		cfg,
		core,
		reown.modal,
		opts.timeoutMs ?? CONNECTOR_READY_MS
	);

	// The connector announces the pairing URI on its own emitter as
	// `message: { type: 'display_uri' }` (WalletConnectConnector.onDisplayUri).
	const onMessage = (payload: Emitted) => {
		if (payload?.type === 'display_uri' && typeof payload.data === 'string') onUri(payload.data);
	};
	connector.emitter?.on?.('message', onMessage as never);
	try {
		await core.connect(cfg, { connector });
	} finally {
		connector.emitter?.off?.('message', onMessage as never);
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
		if (!cfg) return;
		for (const c of core.getConnections(cfg)) {
			if (c.connector.id === PHONE_WALLET_ID) {
				await core.disconnect(cfg, { connector: c.connector }).catch(() => {});
			}
		}
	} catch {
		/* Cancelling is best-effort: nothing downstream depends on it. */
	}
}
