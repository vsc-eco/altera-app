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
 * ## It must not become the login
 *
 * The connector is a wagmi connector, so connecting it would otherwise make
 * that wallet the Reown login — exactly what `sideWallet.ts` exists to stop,
 * and it stops this too: its sweep disconnects any wagmi connection the send
 * created, whatever kind. The CALLER is responsible for wrapping the connect
 * AND the signing in one `withSideWallet(PHONE_WALLET_ID, …)`, so that
 * suppression spans the whole scan window — which, with a phone involved, is
 * however long the user takes to find it, not the two seconds an extension
 * takes to prompt.
 */
import type { Eip1193 } from './magiDeposit';

/** The wagmi connector id, which is also what `withSideWallet` is keyed on. */
export const PHONE_WALLET_ID = 'walletConnect';

/** What the user sees named on the button and in the signing line. */
export const PHONE_WALLET_LABEL = 'Phone wallet';

type Emitted = { type: string; data?: unknown };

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
export async function connectPhoneWallet(onUri: (uri: string) => void): Promise<Eip1193> {
	const reown = await import('$lib/auth/reown');
	const core = await import('@wagmi/core');
	const cfg = reown.wagmiConfig;
	if (!cfg) {
		throw new Error('The wallet connector is not ready yet. Reload the page and try again.');
	}
	const connector = cfg.connectors.find((c) => c.id === PHONE_WALLET_ID);
	if (!connector) {
		throw new Error(
			'WalletConnect is not available in this build, so a phone wallet cannot sign here.'
		);
	}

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
