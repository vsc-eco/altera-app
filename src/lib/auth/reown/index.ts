import { createAppKit } from '@reown/appkit';
import { mainnet } from '@reown/appkit/networks';
import { WagmiAdapter } from '@reown/appkit-adapter-wagmi';
import { BitcoinAdapter } from '@reown/appkit-adapter-bitcoin';
import { bitcoin, bitcoinTestnet, sepolia } from '@reown/appkit/networks';
import { isVscTestnet } from '../../../client';
import { DOMAIN } from '../url';
import { get } from 'svelte/store';
import { cleanUpLogout, loginRetry, loginError } from '../store';
import { isBtcTestnetAddress } from '$lib/stores/currentBalance';
import { connectedIdentity } from '../btcCaip';
import { sideWalletActive } from '../sideWallet';
import { takeBtcSideWalletMark } from '../btcSideMarker';
import { openConnect } from '../connectModal';

import { env as publicEnv } from '$env/dynamic/public';
import { getAddress } from 'viem';
import { ETH_CHAIN_ID } from '$lib/constants';
import { ethRpcUrlsFor } from '$lib/nodeSelection/env';

// 1. Get a project ID at https://cloud.reown.com
// APP-16: read from PUBLIC_REOWN_PROJECT_ID when set; fall back to a literal
// so the app still works without the env var configured.
//
// 🚨 The fallback must be a project that is CURRENT. The one before this
// (55a54e09…) outlived its owner's account, so nobody could reach its
// settings, and the ONE thing that breaks when a project goes stale is the
// hardest to notice: the relay refuses the websocket with code 3000
// ("Unauthorized: origin not allowed") for any domain not on its allowlist,
// and phone/QR signing then waits for a pairing code that never comes. Plain
// RPC reads are NOT origin-checked, so balances keep working and nothing else
// looks wrong. If this ever needs replacing again, add every domain —
// alterawallet.com, dev.alterawallet.com, localhost — on the NEW project
// before switching, and keep the project on an account the team shares.
export const projectId = publicEnv.PUBLIC_REOWN_PROJECT_ID || '1ce211a471be4f55974e64d25e573141';

/**
 * Where Ethereum reads go: a node of our own when one is configured
 * (PUBLIC_ETH_RPC_URL / _TESTNET — nodeSelection/env.ts says why), and
 * otherwise Reown's Blockchain API, exactly as AppKit would have used it. So
 * leaving the variable unset keeps today's behaviour.
 *
 * `customRpcUrls` goes to BOTH the wagmi adapter and AppKit itself, because
 * each builds its own transports. AppKit puts ours first in a viem
 * `fallback()` and keeps Reown's endpoint behind it.
 *
 * `ethReadUrl()` is for the one reader AppKit does not serve: the phone
 * wallet proposes its own WalletConnect session, and that session's `rpcMap`
 * is where its reads go (phoneWallet.ts).
 */
const ethRpcOverrides = ethRpcUrlsFor(isVscTestnet() ? 'vsc-testnet' : 'vsc-mainnet');

const customRpcUrls: Record<`eip155:${string}`, { url: string }[]> | undefined =
	ethRpcOverrides.length > 0
		? { [`eip155:${ETH_CHAIN_ID}`]: ethRpcOverrides.map((url) => ({ url })) }
		: undefined;

export function ethReadUrl(): string {
	return (
		ethRpcOverrides[0] ??
		`https://rpc.walletconnect.org/v1?chainId=eip155:${ETH_CHAIN_ID}&projectId=${projectId}`
	);
}

// ONE Bitcoin network, the one OsaSwap is set to. Everything that reads a
// Bitcoin address picks its chain with `isVscTestnet()` — the mapping
// contract (constants.ts), the mempool links, the refund check a deposit
// makes — and `connectedIdentity` now refuses a login from the other one, in
// both directions. Offering a chain whose logins are refused can only waste
// a wallet prompt, and offering BOTH is how a session survived a network
// change: AppKit restores the stored active network when it is still on
// offer, so the wallet was asked to approve the old chain's account again.
//
// This drops a deliberate workaround: BTC used to be listed mainnet-first on
// both networks so Xverse, which defaults to Mainnet, was not handed a
// testnet chain it may not be configured for. On Magi testnet it now is. A
// wallet that cannot do Bitcoin testnet cannot log in to a testnet OsaSwap —
// which was already true, since the login is refused; it is just said at the
// wallet now instead of after.
//
// Sepolia only on testnet: the testnet EVM bridge watches it (ETH deposits).
export const networks = isVscTestnet() ? [mainnet, bitcoinTestnet, sepolia] : [mainnet, bitcoin];

export let wagmiConfig: WagmiAdapter['wagmiConfig'] | null = null;
export let modal: ReturnType<typeof createAppKit> | null = null;

let lastAddress: string | undefined;

/**
 * Turn a wallet away, and SAY SO.
 *
 * The message alone is not enough. By the time a refusal arrives the connect
 * dialog has closed — picking an option in it hands over to AppKit's own
 * modal and dismisses ours 100ms later — so `loginError` was being written
 * into a dialog nobody could see, and the whole thing read as the wallet
 * connecting and then nothing happening at all.
 *
 * So the dialog is brought back with the reason at the top of it, where the
 * other wallet options are also still sitting: the message says what to do,
 * and what to do next is right underneath it.
 */
async function refuse(message: string) {
	const { _reownAuthStore } = await import('../store');
	loginError.set(message);
	// AppKit considers this connection a success and may still have its own
	// modal up over ours. `disconnect()` below does not close the UI.
	modal?.close();
	await reownLogout();
	_reownAuthStore.set({ status: 'none' });
	openConnect();
}

export function initModal() {
	if (modal) return;

	// 2. Set up Wagmi adapter
	const wagmiAdapter = new WagmiAdapter({
		projectId,
		networks,
		customRpcUrls
	});

	wagmiConfig = wagmiAdapter.wagmiConfig;

	const bitcoinAdapter = new BitcoinAdapter({ projectId });

	// 3. Configure the metadata
	const metadata = {
		name: 'VSC Frontend',
		description: '',
		url: `https://${DOMAIN}`, // origin must match your domain & subdomain
		icons: ['https://avatars.githubusercontent.com/u/133249767']
	};

	modal = createAppKit({
		adapters: [wagmiAdapter, bitcoinAdapter],
		networks: networks as [(typeof networks)[number], ...(typeof networks)[number][]],
		metadata,
		projectId,
		customRpcUrls,
		/**
		 * Do not interrupt a wallet over the chain it happens to be parked on.
		 * AppKit otherwise throws up "This app doesn't support your current
		 * network" the moment it syncs an eip155 account whose chain is not in
		 * `networks` — and it syncs EVERY wagmi connection, including the side
		 * wallet a Hive login uses to pay for a swap. That wallet is not the
		 * login and its network is none of AppKit's business. Reported from a
		 * real browser: MetaMask already had the deposit on screen, correctly on
		 * Ethereum, with this modal sitting over OsaSwap behind it.
		 * `withSideWallet` sweeps that connection away, but AppKit syncs it on
		 * the connect event — a race the sweep cannot win.
		 *
		 * OsaSwap never reads the chain off AppKit: every send names
		 * `chainId: ETH_CHAIN_ID` and switches the wallet itself at the moment it
		 * matters — `switchChain` on the Reown route (bridgeDeposit.ts),
		 * `requireChain` for an injected or phone wallet (magiDeposit.ts). That
		 * is also the better place to ask: one wallet, one transaction, and a
		 * reason the user can see.
		 */
		allowUnsupportedChain: true,
		features: {
			analytics: false, // Optional - defaults to your Cloud configuration
			// Wallets only. `connectMethodsOrder` merely ORDERS what is on offer,
			// so email and social were still reachable — and they are not a login
			// OsaSwap can use: each mints a Reown EMBEDDED wallet, whose key the
			// user does not hold, and every one of those counts a monthly active
			// user against the Reown plan (self-custodial wallet connects do
			// not). Every OsaSwap login is a wallet signature — Hive through
			// aioha, EVM/BTC through a wallet — so both are off.
			email: false,
			socials: false,
			connectMethodsOrder: ['wallet']
		}
	});

	modal.subscribeAccount(async (value) => {
		try {
			// A wallet asked for accounts by a deposit (not a login) must not change
			// the login (sideWallet.ts).
			if (sideWalletActive()) return;
			// The same thing, one page load later. A Bitcoin wallet connected to
			// pay for a swap is disconnected when the send ends — but a reload
			// in the middle of it skips that, and AppKit restores the
			// connection itself, which would arrive here and sign the user in
			// as their Bitcoin address instead of the Hive account they are
			// using. The mark is spent by reading it, so this refuses once and
			// never stands in the way of a Bitcoin login the user does want.
			if (value.isConnected && value.caipAddress?.startsWith('bip122:')) {
				if (takeBtcSideWalletMark()) {
					await modal?.disconnect('bip122').catch(() => {});
					return;
				}
			}
			if (value.isConnected && value.address === lastAddress) return;
			lastAddress = value.isConnected ? value.address : undefined;

			const { _reownAuthStore, loginRetry } = await import('../store');

			if (value.isConnected) {
				// What this wallet can log in as — Taproot refusal included.
				// Decided in one pure place (connectedIdentity) because the ways
				// this went wrong were silent: a bc1p address logged a warning
				// and vanished, and a Bitcoin address that arrived before
				// `caipAddress` settled was handed to viem's getAddress, which
				// throws on every Bitcoin form. That throw landed in this
				// function's catch-all, so the store was never set and the user
				// saw a connected wallet with nothing on screen.
				const identity = connectedIdentity({
					address: value.address,
					caipAddress: value.caipAddress,
					btcTestnet: isBtcTestnetAddress(value.address ?? ''),
					appTestnet: isVscTestnet()
				});
				if (identity.kind === 'reject') {
					await refuse(identity.message);
					return;
				}
				let did: string;
				if (identity.kind === 'bip122') {
					did = identity.did;
				} else {
					try {
						did = `did:pkh:eip155:1:${getAddress(identity.address)}`;
					} catch {
						// Cannot happen for an EVM-shaped address, but a throw here
						// is exactly the silent failure above: say so instead.
						await refuse('That wallet gave an Ethereum address OsaSwap could not read.');
						return;
					}
				}
				loginError.set(undefined);
				_reownAuthStore.set({
					status: 'authenticated',
					value: {
						address: value.address!,
						logout: reownLogout,
						provider: 'reown',
						did,
						openSettings: () => modal!.open()
					}
				});
				if (get(loginRetry) !== 'logout') {
					loginRetry.set('retry');
				}
			} else if (value.status == 'connecting' || value.status == 'reconnecting') {
				_reownAuthStore.set({
					status: 'pending'
				});
			} else {
				_reownAuthStore.set({
					status: 'none'
				});
			}
		} catch (e) {
			/* transient AppKit account-callback errors are non-fatal, but they
			   are not invisible any more: this catch silently ate a login. */
			console.warn('reown account callback failed', e);
		}
	});
}

export function openModal(namespace?: 'eip155' | 'bip122') {
	initModal();
	modal!.open(namespace ? { namespace } : undefined);
}

/**
 * `openModal`, asked again until the dialog has actually stayed open.
 *
 * Where the page has not built AppKit yet (a Hive login never needs it), the
 * first call builds it and AppKit restores any stored session. When that
 * session is one the wallet no longer allows, AppKit opens the dialog and
 * closes it again on its own about a tenth of a second later (Chrome, 17.12:
 * open at +0.4 s, closed at +0.52 s), and the user sees nothing. So an open
 * that lasts under half a second is not counted, and the open is asked again,
 * on AppKit reporting itself ready and once a second as a backstop, for up to
 * 15 seconds. A dialog that stayed open is never reopened: closing it is the
 * user's answer.
 */
export function openModalUntilShown(namespace?: 'eip155' | 'bip122') {
	openModal(namespace);
	const ask = () => modal!.open(namespace ? { namespace } : undefined);
	let shown = false;
	let openedAt: number | undefined = modal?.getState().open ? Date.now() : undefined;
	const unsub = modal!.subscribeState((state) => {
		if (shown) return;
		if (state.open) {
			openedAt ??= Date.now();
		} else if (openedAt !== undefined) {
			if (Date.now() - openedAt >= 500) shown = true;
			openedAt = undefined;
		} else if (state.initialized && !state.loading) {
			ask();
		}
	});
	const started = Date.now();
	const timer = setInterval(() => {
		if (openedAt !== undefined && Date.now() - openedAt >= 500) shown = true;
		if (shown || Date.now() - started > 15_000) {
			clearInterval(timer);
			unsub();
			return;
		}
		if (openedAt === undefined) ask();
	}, 1000);
}

/**
 * Run `fn` every time the wallet dialog closes after being open. Returns a
 * canceller.
 *
 * For a decision that must wait until the user is done with the dialog. While
 * it is open, AppKit can report an account that is not a connection the user
 * made: opening it restores a stored session, "connected" for a moment and
 * then dropped when the wallet does not confirm it. Read at close, the account
 * is what the user actually ended up with. Every close, not just the first:
 * AppKit also opens and closes the dialog by itself while that session fails
 * (see `openModalUntilShown`), and the close that matters is the user's.
 */
export function onModalClose(fn: () => void): () => void {
	initModal();
	let open = !!modal?.getState().open;
	let cancelled = false;
	const unsub = modal!.subscribeState((state) => {
		if (cancelled) return;
		if (state.open) {
			open = true;
		} else if (open) {
			open = false;
			fn();
		}
	});
	return () => {
		cancelled = true;
		unsub();
	};
}

/**
 * Drop the wallet session because the Magi network changed under it.
 *
 * A wallet login belongs to one chain: a Bitcoin DID carries that chain's
 * CAIP, and a Bitcoin address is valid on one network only. Left in place
 * across a switch, AppKit restores it on the next load and the wallet is
 * asked to approve an account the new network cannot use — which is what it
 * looks like from outside: "I changed to mainnet and it asked me to sign in
 * with my tb1… account again."
 *
 * `last_connection` is what starts that silent reconnect (see
 * `(authed)/+layout.ts`), so clearing it is the part that must not fail. The
 * disconnect is best effort, and possible at all only if this page already
 * built the modal. Should AppKit's own cached session outlive both, the login
 * it restores is refused by `connectedIdentity`, with a message.
 *
 * Not `reownLogout`: that one navigates (`cleanUpLogout` → `goto('/')`), and
 * the caller is on its way to reloading the page itself.
 */
export async function dropWalletSessionForNetworkChange() {
	if (typeof localStorage !== 'undefined' && localStorage.getItem('last_connection') === 'reown') {
		localStorage.removeItem('last_connection');
	}
	try {
		// Bounded: the caller reloads the page straight after this, and a
		// wallet that never answers must not be what stops it. Without
		// `last_connection` the session is not restored on the way back in
		// anyway.
		await Promise.race([
			modal?.disconnect() ?? Promise.resolve(),
			new Promise((resolve) => setTimeout(resolve, 1500))
		]);
	} catch (e) {
		console.warn('could not disconnect the wallet before the network change', e);
	}
}

export async function reownLogout() {
	loginRetry.set('logout');
	await modal?.disconnect();
	cleanUpLogout();
}
