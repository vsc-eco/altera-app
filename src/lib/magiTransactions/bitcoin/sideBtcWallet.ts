/**
 * Connect a Bitcoin extension (Leather, Xverse, Unisat…) for ONE send,
 * beside a login that is not a Bitcoin wallet.
 *
 * A swap paid with Bitcoin needs BTC that is still on L1, and the deposit
 * address the mapping bot issues can be paid from anywhere — so a Hive user
 * was told to copy it and pay by hand. They have a wallet in the same
 * browser; it just was not their login, and only a login could send.
 *
 * It need not be. AppKit already runs a Bitcoin adapter for the Reown login,
 * and `sendBtcFromConnectedWallet` asks it for `getProvider('bip122')` — not
 * for whoever is signed in. So the wallet is connected, used, and
 * disconnected again, with `withSideWalletGuard` held open across all three
 * so the account handler in auth/reown cannot turn it into the login.
 *
 * NOT the same mechanism as the Ethereum side wallet: that one is wagmi's,
 * and `withSideWallet` sweeps wagmi connections and writes wagmi's
 * "disconnected" flag. Bitcoin is not wagmi — nothing there would see this
 * connection — so the teardown is AppKit's own `disconnect('bip122')`, and
 * the reload case is covered by a marker (auth/btcSideMarker.ts).
 */
import { clearBtcSideWallet, markBtcSideWallet } from '$lib/auth/btcSideMarker';
import { withSideWalletGuard } from '$lib/auth/sideWallet';

/** How long to wait for the user to pick a wallet and approve it. */
const CONNECT_TIMEOUT_MS = 180_000;
/** After the modal closes, how long to let a connection event still land. */
const SETTLE_MS = 300;

/**
 * Open AppKit's Bitcoin wallet list and resolve with the address connected.
 *
 * Rejects if the user closes the dialog without connecting, so the caller can
 * stay on the deposit screen with the address still copyable.
 */
export async function connectBtcSideWallet(): Promise<string> {
	const reown = await import('$lib/auth/reown');
	reown.initModal();
	const modal = reown.modal;
	if (!modal) throw new Error('The Bitcoin wallet connection could not be started.');

	// Already connected — a second login's wallet, or a send the user retried.
	const existing = modal.getAddress('bip122');
	if (existing) {
		markBtcSideWallet();
		return existing;
	}

	markBtcSideWallet();
	return await new Promise<string>((resolve, reject) => {
		let settled = false;
		let sawOpen = false;
		// Declared empty and filled in below, deliberately: AppKit calls a
		// fresh subscriber back with the CURRENT state, so the first
		// subscription can settle this promise before the second one exists.
		// `finish` has to be able to run against whatever is set so far, which
		// a `const` declared later could not survive.
		let offAccount: (() => void) | undefined = undefined;
		let offState: (() => void) | undefined = undefined;
		let timer: ReturnType<typeof setTimeout> | undefined = undefined;
		const finish = (run: () => void) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			offAccount?.();
			offState?.();
			run();
		};

		offAccount = modal.subscribeAccount((account) => {
			if (account.isConnected && account.address) {
				const address = account.address;
				finish(() => resolve(address));
			}
		}, 'bip122');

		// Closed without connecting. The account event can land in the same
		// tick as the close, so the address is checked once more before this
		// is called a refusal.
		offState = modal.subscribeState((state) => {
			if (state.open) {
				sawOpen = true;
				return;
			}
			if (!sawOpen || settled) return;
			setTimeout(() => {
				const address = modal.getAddress('bip122');
				if (address) finish(() => resolve(address));
				else
					finish(() => {
						clearBtcSideWallet();
						reject(new Error('No Bitcoin wallet was connected.'));
					});
			}, SETTLE_MS);
		});

		timer = setTimeout(
			() =>
				finish(() => {
					clearBtcSideWallet();
					reject(new Error('The Bitcoin wallet did not connect in time.'));
				}),
			CONNECT_TIMEOUT_MS
		);

		reown.openModal('bip122');
	});
}

/**
 * Put it back the way it was: the wallet signed one transfer and is done.
 *
 * Best effort — a wallet that will not let go must not turn a sent payment
 * into an error — but the marker is cleared either way, because by now the
 * send is over and a reload has nothing left to rescue.
 */
export async function disconnectBtcSideWallet(): Promise<void> {
	try {
		const reown = await import('$lib/auth/reown');
		await reown.modal?.disconnect('bip122');
	} catch (err) {
		console.warn('could not disconnect the Bitcoin side wallet', err);
	} finally {
		clearBtcSideWallet();
	}
}

/** What the screen says while this runs. */
export type BtcSideWalletStage = 'connecting' | 'approving';

/**
 * The whole thing: connect a Bitcoin wallet, pay `recipient`, disconnect.
 *
 * One function because two screens offer it — the swap review's deposit step
 * and the QuickSwap card's — and the ORDER is the part that must not differ
 * between them: the guard has to be open before the wallet connects, not just
 * before it signs, or the connection becomes the login in the window while
 * the user is choosing a wallet.
 *
 * Returns the Bitcoin transaction id.
 */
export async function sendBtcFromSideWallet(params: {
	amountSats: string | number;
	recipient: string;
	/** Progress, for a screen that wants to say which wait this is. */
	onStage?: (stage: BtcSideWalletStage) => void;
	/** As `sendBtcFromConnectedWallet`: an address paid more than once. */
	reusableAddress?: boolean;
}): Promise<string> {
	return await withSideWalletGuard(async () => {
		params.onStage?.('connecting');
		const from = await connectBtcSideWallet();
		try {
			params.onStage?.('approving');
			const { sendBtcFromConnectedWallet } = await import('./walletSend');
			return await sendBtcFromConnectedWallet({
				amountSats: params.amountSats,
				recipient: params.recipient,
				fallbackAddress: from,
				reusableAddress: params.reusableAddress
			});
		} finally {
			await disconnectBtcSideWallet();
		}
	});
}
