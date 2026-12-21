/**
 * "Connect an EVM wallet" / "Connect a Bitcoin wallet" on the swap card.
 *
 * For a Hive login the Hive session has to end for the wallet to become the
 * login, and when it ends is the whole risk: in Chrome (17.12) acting on the
 * first account event signed a user out of Hive with no wallet behind it,
 * because opening the wallet dialog restores a stored session for a moment.
 * So Hive ends only after the dialog closes, and only if a wallet of the right
 * kind is connected by then.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	auth: undefined as unknown,
	opened: [] as (string | undefined)[],
	closeHandlers: [] as (() => void)[]
}));

vi.mock('$lib/auth/reown', () => ({
	openModalUntilShown: (ns?: string) => h.opened.push(ns),
	onModalClose: (fn: () => void) => {
		h.closeHandlers.push(fn);
		return () => {
			h.closeHandlers = h.closeHandlers.filter((f) => f !== fn);
		};
	}
}));
vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () => h.auth
}));

const { _reownAuthStore } = await import('$lib/auth/store');
const { default: Notice } = await import('./WalletSourceConnectNotice.svelte');

const EVM_DID = 'did:pkh:eip155:1:0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const BTC_DID =
	'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const reownAs = (did: string) =>
	_reownAuthStore.set({
		status: 'authenticated',
		value: {
			did,
			address: did.split(':').at(-1)!,
			provider: 'reown',
			logout: async () => {},
			openSettings: () => {}
		}
	});

let logout: ReturnType<typeof vi.fn>;
beforeEach(() => {
	vi.useFakeTimers();
	logout = vi.fn(async () => {});
	h.auth = {
		status: 'authenticated',
		value: { did: 'hive:alice', username: 'alice', provider: 'aioha', logout }
	};
	h.opened = [];
	h.closeHandlers = [];
	_reownAuthStore.set({ status: 'none' });
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

const closeDialog = async () => {
	for (const f of [...h.closeHandlers]) f();
	await vi.advanceTimersByTimeAsync(2000);
};

describe('Hive login, ETH on Ethereum', () => {
	it('says to connect an EVM wallet and that it signs out of Hive', () => {
		render(Notice, { props: { wallet: 'evm', assetLabel: 'ETH' } });
		expect(document.querySelector('.wallet-connect-text')?.textContent?.trim()).toBe(
			'Connect an EVM wallet to swap ETH.'
		);
		expect(screen.getByRole('button', { name: 'Connect EVM wallet' })).toBeTruthy();
		expect(document.body.textContent).toMatch(/This signs you out of @alice\./);
	});

	it('opens the EVM wallet dialog and keeps Hive while it is open', async () => {
		render(Notice, { props: { wallet: 'evm', assetLabel: 'ETH' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Connect EVM wallet' }));
		expect(h.opened).toEqual(['eip155']);
		// A stored session restored as the dialog opens: not acted on.
		reownAs(EVM_DID);
		await vi.advanceTimersByTimeAsync(5000);
		expect(logout).not.toHaveBeenCalled();
	});

	it('dialog closed with no wallet connected: Hive stays', async () => {
		render(Notice, { props: { wallet: 'evm', assetLabel: 'ETH' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Connect EVM wallet' }));
		reownAs(EVM_DID);
		_reownAuthStore.set({ status: 'none' }); // the restored session was dropped
		await closeDialog();
		expect(logout).not.toHaveBeenCalled();
	});

	it('dialog closed with an EVM wallet connected: Hive is signed out, the wallet is the login', async () => {
		render(Notice, { props: { wallet: 'evm', assetLabel: 'ETH' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Connect EVM wallet' }));
		reownAs(EVM_DID);
		await closeDialog();
		expect(logout).toHaveBeenCalledTimes(1);
	});

	it("AppKit's own quick close first, then the user connects: Hive is signed out at the user's close", async () => {
		render(Notice, { props: { wallet: 'evm', assetLabel: 'ETH' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Connect EVM wallet' }));
		// AppKit opens and drops a stale stored session by itself.
		reownAs(EVM_DID);
		_reownAuthStore.set({ status: 'none' });
		await closeDialog();
		expect(logout).not.toHaveBeenCalled();
		// The dialog opens again; the user picks MetaMask and closes it.
		reownAs(EVM_DID);
		await closeDialog();
		expect(logout).toHaveBeenCalledTimes(1);
		// Later closes do nothing more.
		await closeDialog();
		expect(logout).toHaveBeenCalledTimes(1);
	});

	it('a Bitcoin wallet connected instead does not count', async () => {
		render(Notice, { props: { wallet: 'evm', assetLabel: 'ETH' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Connect EVM wallet' }));
		reownAs(BTC_DID);
		await closeDialog();
		expect(logout).not.toHaveBeenCalled();
	});

	it('an EVM wallet already connected behind Hive: Hive is signed out at once, no dialog', async () => {
		reownAs(EVM_DID);
		render(Notice, { props: { wallet: 'evm', assetLabel: 'ETH' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Connect EVM wallet' }));
		expect(logout).toHaveBeenCalledTimes(1);
		expect(h.opened).toEqual([]);
	});
});

describe('EVM login, BTC on Bitcoin', () => {
	it('says to connect a Bitcoin wallet, opens the Bitcoin dialog, signs nothing out', async () => {
		const evmLogout = vi.fn();
		h.auth = {
			status: 'authenticated',
			value: { did: EVM_DID, provider: 'reown', logout: evmLogout }
		};
		render(Notice, { props: { wallet: 'btc', assetLabel: 'BTC' } });
		expect(document.querySelector('.wallet-connect-text')?.textContent?.trim()).toBe(
			'Connect a Bitcoin wallet to swap BTC.'
		);
		expect(document.body.textContent).not.toMatch(/signs you out/);
		await fireEvent.click(screen.getByRole('button', { name: 'Connect Bitcoin wallet' }));
		expect(h.opened).toEqual(['bip122']);
		expect(h.closeHandlers).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(5000);
		expect(evmLogout).not.toHaveBeenCalled();
	});
});
