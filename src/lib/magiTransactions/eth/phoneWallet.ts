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
 * this drives the universal provider AppKit already built: one client, one
 * store.
 *
 * ## Ask for Ethereum, and ONLY Ethereum
 *
 * This is the whole reason the connection is opened here rather than through
 * AppKit's wagmi connector. That connector proposes the session AppKit's
 * config implies, and the config lists Bitcoin beside Ethereum because Reown
 * is also the Bitcoin login — so `WcHelpersUtil.createNamespaces` emits a
 * `bip122` namespace alongside `eip155`. MetaMask Mobile is EVM-only: handed a
 * proposal mentioning Bitcoin it scans the code, shows "Connecting with
 * MetaMask…", and never settles. Observed on a real phone, 2026-12-09.
 *
 * `optionalNamespaces` carrying eip155 alone is what every EVM wallet expects,
 * and the provider handed back is the SAME object the wagmi connector would
 * have returned (`connector.getProvider()` is that provider), so nothing
 * downstream of this function changes.
 *
 * ## Both ways the wait can be a lie
 *
 * A pairing that produces no code and a session silently resumed look
 * identical from outside — a screen that says it is opening a session, with no
 * end — so `onProgress` distinguishes them, a relay that refuses the site is
 * reported the moment it happens, and a connect with nothing to show gives up.
 *
 * ## It must not become the login
 *
 * Connecting over Reown's own provider is how a wallet becomes the Reown
 * login, which `sideWallet.ts` exists to stop. The CALLER wraps the connect
 * AND the signing in one `withSideWallet(PHONE_WALLET_ID, …)`, so suppression
 * spans the whole scan window — which, with a phone involved, is however long
 * the user takes to find it. Starting AppKit from inside that guard is
 * deliberate: the account subscription it installs checks `sideWalletActive()`
 * first, so a session restored on start-up cannot replace the login.
 */
import { ETH_CHAIN_ID } from '$lib/constants';
import type { Eip1193 } from './magiDeposit';

/** Keyed on this for `withSideWallet`, as AppKit's connector id still is. */
export const PHONE_WALLET_ID = 'walletConnect';

/** What the user sees named on the button and in the signing line. */
export const PHONE_WALLET_LABEL = 'Phone wallet';

/**
 * How long to wait for a pairing code once the connect has started.
 *
 * Only runs while there is nothing to show: once a code is up, the wait
 * belongs to the user and is not timed.
 */
const PAIRING_CODE_MS = 25_000;

/**
 * The EVM methods to ask for, as AppKit asks for them
 * (`WalletConnectUtil.DEFAULT_METHODS.eip155`). Copied rather than imported:
 * it lives in a package this app does not depend on directly.
 */
const EVM_METHODS = [
	'eth_accounts',
	'eth_requestAccounts',
	'eth_sendRawTransaction',
	'eth_sign',
	'eth_signTransaction',
	'eth_signTypedData',
	'eth_signTypedData_v3',
	'eth_signTypedData_v4',
	'eth_sendTransaction',
	'personal_sign',
	'wallet_switchEthereumChain',
	'wallet_addEthereumChain',
	'wallet_getPermissions',
	'wallet_requestPermissions',
	'wallet_registerOnboarding',
	'wallet_watchAsset',
	'wallet_scanQRCode'
];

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
	| { stage: 'resuming' }
	/** Paired. The phone now has to approve the transfer itself. */
	| { stage: 'approve' };

type RelayFailure = { message?: string };
type RelayEvents = {
	on?: (event: 'relayer_error', fn: (err: RelayFailure) => void) => void;
	off?: (event: 'relayer_error', fn: (err: RelayFailure) => void) => void;
	removeListener?: (event: 'relayer_error', fn: (err: RelayFailure) => void) => void;
};

type WcNamespace = {
	chains: string[];
	methods: string[];
	events: string[];
	rpcMap?: Record<string, string>;
};

/** The slice of WalletConnect's universal provider used here. */
type PhoneProvider = {
	on?: (event: 'display_uri', fn: (uri: string) => void) => void;
	removeListener?: (event: 'display_uri', fn: (uri: string) => void) => void;
	session?: { namespaces?: Record<string, { accounts?: string[] }> };
	/** SignClient → Core → Relayer, where socket failures are announced. */
	client?: { core?: { relayer?: RelayEvents } };
	connect?: (opts: { optionalNamespaces: Record<string, WcNamespace> }) => Promise<unknown>;
	disconnect?: () => Promise<void>;
	setDefaultChain?: (caipChainId: string) => void;
	request?: Eip1193['request'];
};

type Reown = typeof import('$lib/auth/reown');

/** The CAIP id of the one chain a swap paid from Ethereum ever uses. */
const EVM_CHAIN = `eip155:${ETH_CHAIN_ID}`;

/**
 * The session to propose: Ethereum, and nothing else.
 *
 * `rpcMap` matters more than it looks. The signing path makes a dozen READS —
 * balance, code, gas price, receipts — and the provider sends to the wallet
 * only what the session declares; everything else it fetches over HTTP from
 * this map. Without it those reads have nowhere to go. It points at the same
 * endpoint AppKit would have used.
 */
function evmOnlyNamespace(projectId: string): Record<string, WcNamespace> {
	return {
		eip155: {
			chains: [EVM_CHAIN],
			methods: EVM_METHODS,
			events: ['accountsChanged', 'chainChanged'],
			rpcMap: {
				[ETH_CHAIN_ID]: `https://rpc.walletconnect.org/v1?chainId=${EVM_CHAIN}&projectId=${projectId}`
			}
		}
	};
}

/** Whether a live session can already sign on Ethereum. */
function hasEvmSession(provider: PhoneProvider | undefined): boolean {
	return (provider?.session?.namespaces?.['eip155']?.accounts?.length ?? 0) > 0;
}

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
 * The caller only acts on it while there is nothing on screen yet: once a code
 * is up a dropped socket may still recover, and failing then would cancel a
 * pairing the user is in the middle of approving.
 */
function watchRelay(
	provider: PhoneProvider | undefined,
	onFailure: (detail: string) => void
): () => void {
	const relayer = provider?.client?.core?.relayer;
	if (!relayer?.on) return () => {};
	const handler = (err: RelayFailure) =>
		onFailure(err?.message ?? 'the relay closed the connection');
	relayer.on('relayer_error', handler);
	return () => {
		// Called AS A METHOD, both of them. `Relayer.off` is
		// `off(t,s){this.events.off(t,s)}` — pulled off the object first, as
		// `(relayer.off ?? relayer.removeListener)?.(…)` does, `this` is
		// undefined and it throws "can't access property events". That throw
		// landed in this cleanup, which runs the moment the pairing settles, so
		// a session the phone had just approved died on the spot and the error
		// the user saw named none of it.
		if (relayer.off) relayer.off('relayer_error', handler);
		else relayer.removeListener?.('relayer_error', handler);
	};
}

/**
 * Resolve `work`, unless nothing to show has turned up by the deadline.
 *
 * `showing` is asked only when the timer fires: a code that arrived in time
 * excuses the wait entirely, because from then on it is the user walking to
 * find their phone.
 */
function withPairingDeadline<T>(work: Promise<T>, showing: () => boolean, ms: number): Promise<T> {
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
async function phoneProvider(modal: Reown['modal']): Promise<PhoneProvider | undefined> {
	try {
		return (await modal?.getUniversalProvider?.()) as PhoneProvider | undefined;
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
	opts: { codeTimeoutMs?: number } = {}
): Promise<Eip1193> {
	const reown = await import('$lib/auth/reown');
	// Builds the AppKit instance if this visit has not needed it yet, which on
	// a Hive login it has not. Read the bindings OFF THE NAMESPACE afterwards:
	// destructuring above this line would capture the nulls it replaces.
	reown.initModal();
	onProgress({ stage: 'starting' });

	// Awaits WalletConnect's own init — the relay round trip that used to be
	// mistaken for "WalletConnect is not in this build".
	const provider = await phoneProvider(reown.modal);
	if (!provider?.connect) {
		throw new Error('The wallet connector could not be started. Reload the page and try again.');
	}

	let code: string | null = null;
	const report = (uri: unknown) => {
		if (typeof uri !== 'string' || !uri || uri === code) return;
		code = uri;
		onProgress({ stage: 'scan', uri });
	};
	provider.on?.('display_uri', report);

	let refuse: ((err: Error) => void) | undefined;
	const refused = new Promise<never>((_, reject) => {
		refuse = reject;
	});
	const stopRelayWatch = watchRelay(provider, (detail) => {
		if (code !== null) return;
		console.error('WalletConnect relay closed the connection:', detail);
		refuse?.(new Error(relayRefusal(detail)));
	});

	try {
		if (hasEvmSession(provider)) {
			// Approved earlier and still good for Ethereum: no code is coming.
			onProgress({ stage: 'resuming' });
		} else {
			// A session that cannot sign on Ethereum (a Bitcoin login's, say) is
			// worse than none: it would be reused and then refuse every request.
			if (provider.session) await provider.disconnect?.().catch(() => {});
			await withPairingDeadline(
				Promise.race([
					provider.connect({ optionalNamespaces: evmOnlyNamespace(reown.projectId) }),
					refused
				]),
				() => code !== null,
				opts.codeTimeoutMs ?? PAIRING_CODE_MS
			);
		}
	} finally {
		stopRelayWatch();
		provider.removeListener?.('display_uri', report);
	}

	// Route this provider's requests to Ethereum; it serves every namespace the
	// session has, and the default is whatever was set last.
	provider.setDefaultChain?.(EVM_CHAIN);

	if (typeof provider.request !== 'function') {
		throw new Error('The phone wallet connected but returned no provider to sign with.');
	}
	// Chains and namespaces only — never the account. Enough to tell a session
	// that settled from one that did not, which is the question every failure
	// on this route has turned on.
	console.info(
		'WalletConnect session ready:',
		Object.entries(provider.session?.namespaces ?? {})
			.map(([ns, v]) => `${ns}(${v.accounts?.length ?? 0})`)
			.join(' ') || 'no namespaces'
	);
	onProgress({ stage: 'approve' });
	return provider as Eip1193;
}

/**
 * Drop the WalletConnect session.
 *
 * `withSideWallet`'s sweep already disconnects anything that reached wagmi, so
 * this is for the user backing out of the QR before scanning: without it the
 * pairing stays open and the next attempt silently resumes a session the user
 * thinks they cancelled.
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
		// The session outlives any wagmi connection, and it is what a later
		// attempt RESUMES. If the phone has since forgotten it, resuming is a
		// wait with no end, so cancelling has to reach the session itself.
		//
		// Safe: the phone route is offered only to logins that cannot sign on
		// Ethereum themselves (`needsEvmWallet`), which excludes every Reown
		// login — so this session is never the one holding the login.
		const provider = await phoneProvider(reown.modal);
		if (provider?.session) await provider.disconnect?.().catch(() => {});
	} catch {
		/* Cancelling is best-effort: nothing downstream depends on it. */
	}
}
