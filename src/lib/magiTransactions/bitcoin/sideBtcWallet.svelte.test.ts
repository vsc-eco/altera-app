/**
 * A Bitcoin wallet borrowed for one send.
 *
 * What is pinned here is ORDER, because order is the whole safety argument:
 * the guard that stops AppKit turning a connection into the login has to be
 * open BEFORE the wallet connects — not merely before it signs — since the
 * user may spend a minute choosing a wallet, and the account event arrives
 * the moment they approve it. And the wallet has to be let go afterwards
 * whether the send worked or not, or it is still there on the next load,
 * waiting to be adopted as the login.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const events: string[] = [];

const subscribeAccount = vi.fn();
const subscribeState = vi.fn();
const disconnect = vi.fn(async (namespace?: string) => {
	events.push(`disconnect:${namespace}`);
});
let connectedAddress: string | undefined;

vi.mock('$lib/auth/reown', () => ({
	initModal: () => {},
	openModal: (namespace?: string) => events.push(`open:${namespace}`),
	get modal() {
		return {
			getAddress: (namespace?: string) => (namespace === 'bip122' ? connectedAddress : undefined),
			subscribeAccount: (cb: (a: unknown) => void, ns?: string) => subscribeAccount(cb, ns),
			subscribeState: (cb: (s: unknown) => void) => subscribeState(cb),
			disconnect
		};
	}
}));

const sendBtc = vi.fn(async () => {
	events.push('send');
	return 'txid-1';
});
vi.mock('./walletSend', () => ({
	sendBtcFromConnectedWallet: (...a: unknown[]) => sendBtc(...a)
}));

const { sideWalletActive } = await import('$lib/auth/sideWallet');
const { sendBtcFromSideWallet } = await import('./sideBtcWallet');

beforeEach(() => {
	events.length = 0;
	connectedAddress = 'bc1qwallet';
	sendBtc.mockClear();
	disconnect.mockClear();
	sessionStorage.clear();
});

describe('sendBtcFromSideWallet', () => {
	it('holds the login guard open across connect, send and disconnect', async () => {
		expect(sideWalletActive()).toBe(false);
		const seen: boolean[] = [];
		sendBtc.mockImplementation(async () => {
			seen.push(sideWalletActive());
			events.push('send');
			return 'txid-1';
		});
		disconnect.mockImplementation(async (namespace?: string) => {
			seen.push(sideWalletActive());
			events.push(`disconnect:${namespace}`);
		});

		const stages: string[] = [];
		const txid = await sendBtcFromSideWallet({
			amountSats: 20_000,
			recipient: 'bc1qdeposit',
			onStage: (s) => stages.push(s)
		});

		expect(txid).toBe('txid-1');
		expect(stages).toEqual(['connecting', 'approving']);
		// Guard open while signing AND while letting go.
		expect(seen).toEqual([true, true]);
		expect(events).toEqual(['send', 'disconnect:bip122']);
	});

	/** The wallet goes back even when the send fails — otherwise a refused
	 *  signature leaves a wallet connected that the next page load adopts. */
	it('disconnects after a failed send, and reports the failure', async () => {
		sendBtc.mockRejectedValueOnce(new Error('User rejected the request.'));
		await expect(
			sendBtcFromSideWallet({ amountSats: 20_000, recipient: 'bc1qdeposit' })
		).rejects.toThrow('User rejected');
		expect(disconnect).toHaveBeenCalledWith('bip122');
	});

	/**
	 * The marker is what refuses this wallet as a login after a reload, so it
	 * must be set while the wallet is connected and gone once it is not.
	 */
	it('leaves no "this is a side wallet" marker behind', async () => {
		await sendBtcFromSideWallet({ amountSats: 20_000, recipient: 'bc1qdeposit' });
		expect(sessionStorage.getItem('btc-side-wallet')).toBeNull();
	});

	/** Nothing connected and the user closes the picker: say so, and do not
	 *  ask the wallet to sign anything. */
	it('does not send when no wallet is connected', async () => {
		connectedAddress = undefined;
		subscribeAccount.mockImplementation(() => () => {});
		subscribeState.mockImplementation((cb: (s: { open: boolean }) => void) => {
			// Opened, then closed with nothing chosen.
			setTimeout(() => cb({ open: true }), 0);
			setTimeout(() => cb({ open: false }), 1);
			return () => {};
		});

		await expect(
			sendBtcFromSideWallet({ amountSats: 20_000, recipient: 'bc1qdeposit' })
		).rejects.toThrow(/No Bitcoin wallet was connected/);
		expect(sendBtc).not.toHaveBeenCalled();
		expect(sessionStorage.getItem('btc-side-wallet')).toBeNull();
	});
});
