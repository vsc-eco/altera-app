/**
 * A swap paid with ETH or USDC that is still on Ethereum, from a login that
 * cannot sign on Ethereum — a Hive one.
 *
 * An EVM signature is genuinely required here (the instruction rides in the
 * calldata of a transfer the depositor signs, so unlike BTC there is no address
 * a Hive user could pay by hand), but the EVM wallet need not be the LOGIN: a
 * wallet installed in this browser signs beside the Hive login without becoming
 * it, which is what the Ethereum deposit page already does. These tests pin
 * which of the two routes Confirm takes, and that the wrong one is never used:
 * the Reown path would refuse a Hive login outright (its wagmi account cannot
 * match a Hive address) and the browser path must never sign for an EVM login,
 * whose own wallet is already connected.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { SwapTxState } from '$lib/sendswap/utils/txState.svelte';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
import { get } from 'svelte/store';

const HIVE_LOGIN = {
	status: 'authenticated',
	value: { provider: 'aioha', did: 'hive:innopay', username: 'innopay', address: 'innopay' }
};
const EVM_ADDR = '0xF434fb109Fb6467e4FC37345c48A8b23F11d329B';
const EVM_LOGIN = {
	status: 'authenticated',
	value: {
		provider: 'reown',
		did: `did:pkh:eip155:1:${EVM_ADDR.toLowerCase()}`,
		address: EVM_ADDR
	}
};
const BTC_ADDR = 'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5';
const BTC_LOGIN = {
	status: 'authenticated',
	value: {
		provider: 'reown',
		did: `did:pkh:bip122:000000000019d6689c085ae165831e93:${BTC_ADDR}`,
		address: BTC_ADDR
	}
};
let auth: unknown = HIVE_LOGIN;
vi.mock('$lib/auth/store', () => ({ getAuth: () => () => auth }));

/** Whether the DEPLOYED bridge charges a deposit its proving fee
 *  (DEPOSIT-PROOFFEE-1; testnet first, so the app reads a constant). */
let feeActive = false;
vi.mock('$lib/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/constants')>()),
	get EVM_DEPOSIT_PROOF_FEE_ACTIVE() {
		return feeActive;
	}
}));

const VAULT = '0x88161a75f8519d0d333c83012df78ada5fff796a';
const DC = '0xc55F271dB1f0Ac7D5FF2FBC08c104CF05343ED08';
// MagiDepositV2 for VAULT (cast compute-address; magiDeposit.test.ts pins it).
const DC2 = '0x1FE57160EDd735aC8c8255DB70EBF6AF3a5b88Af';
/** What the bridge names as its MagiDepositV2: null = none yet. */
let dcV2: string | null = null;
/** The active vault the nodes name at the moment of the read. */
let vaultNow = VAULT;
const NEXT_VAULT = '0x2222222222222222222222222222222222222222';

// The Reown route: the login's own wallet, through wagmi.
const sendViaReown = vi.fn();
vi.mock('$lib/magiTransactions/eth/bridgeDeposit', () => ({
	fetchActiveVaultAddress: async () => vaultNow,
	fetchDepositContractAddress: async () => DC,
	fetchDepositContractV2Address: async () => dcV2,
	sendBridgeDepositFromWallet: (...a: unknown[]) => sendViaReown(...a),
	etherscanTxUrl: (h: string) => `https://etherscan.io/tx/${h}`
}));

// The browser-wallet route: an EIP-6963 wallet, asked directly.
const sendVaultSwap = vi.fn();
const sendMagiDeposit = vi.fn();
let installed: { id: string; name: string; provider: unknown }[] = [];
/** The account the wallet names when it is asked (chooseAccount -> onAccount).
 *  Not the login: a Hive login has a browser wallet sign beside it. */
const SIGNER = '0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC';
/** As production does, the sends report the signing account before broadcasting;
 *  the resend guard is keyed by it. */
const reportSigner = (opts: unknown) =>
	(opts as { onAccount?: (a: string) => void } | undefined)?.onAccount?.(SIGNER);
vi.mock('$lib/magiTransactions/eth/magiDeposit', () => ({
	watchBrowserWallets: (onChange: (w: unknown[]) => void) => {
		onChange(installed);
		return () => {};
	},
	sendVaultSwapFromBrowserWallet: (...a: unknown[]) => {
		reportSigner(a[4]);
		return sendVaultSwap(...a);
	},
	sendMagiDepositFromBrowserWallet: (...a: unknown[]) => {
		reportSigner(a[5]);
		return sendMagiDeposit(...a);
	}
}));

// The phone route: a WalletConnect session whose provider signs. Mocked at the
// module boundary — the real one needs AppKit's wagmi config, a relay and a
// phone, none of which exist here; what IS under test is that Review asks for
// it, wraps it in the guard, and signs with what it returns.
const wcProvider = { request: async () => null };
const connectPhone = vi.fn();
vi.mock('$lib/magiTransactions/eth/phoneWallet', () => ({
	PHONE_WALLET_ID: 'walletConnect',
	PHONE_WALLET_LABEL: 'Phone wallet',
	connectPhoneWallet: (onProgress: (p: unknown) => void) => connectPhone(onProgress),
	cancelPhoneWallet: async () => void cancelPhone()
}));

// The guard that keeps the signing wallet from becoming the login. Passed
// through here, and asserted on: signing outside it is the regression that
// logs a Hive user out of their own account for paying for a swap.
const cancelPhone = vi.fn();
const sideWallet = vi.fn();
vi.mock('$lib/auth/sideWallet', () => ({
	withSideWallet: (id: string, fn: () => Promise<unknown>) => {
		sideWallet(id);
		return fn();
	}
}));

// USD readouts are not under test: no price feed here.
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));

// A Hive payout's receiver must exist on Hive.
const getAccounts = vi.fn();
vi.mock('$lib/magiTransactions/dhive', () => ({
	DHive: { database: { getAccounts: (names: string[]) => getAccounts(names) } }
}));

const { default: Harness } = await import('$lib/sendswap/testing/ReviewSwapHarness.svelte');
const { evmMinDeposit, evmProofFee } = await import('$lib/stores/currentBalance');
const { pendingEvmDeposits } = await import('$lib/magiTransactions/eth/pendingDeposits');

const METAMASK = { id: 'io.metamask', name: 'MetaMask', provider: { request: async () => null } };
/** The wallet's provider arrives through a `$state` array, so the component
 *  hands on a proxy of it rather than the object itself — identity cannot be
 *  compared, and calling through the proxy is what production does too. */
const isMetamaskProvider = (p: unknown) => expect(p).toStrictEqual(METAMASK.provider);
/** Rendered text wraps, so compare on collapsed whitespace. */
const text = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

function swapState(opts: { from?: Coin; to?: Coin; toNet?: Network; amount?: string } = {}) {
	const s = new SwapTxState();
	s.from = { coin: opts.from ?? Coin.eth, network: Network.ethMainnet };
	s.to = { coin: opts.to ?? Coin.hive, network: opts.toNet ?? Network.hiveMainnet };
	s.fromAmount = opts.amount ?? '0.005';
	s.toAmount = '12.5';
	s.toUsername = 'innopay';
	s.minAmountOut = '12000';
	return s;
}

const INSTRUCTION =
	'swap_to=hive:innopay&asset_out=hive&min_amount_out=11970&destination_chain=HIVE&beneficiary=hive:altera.app&ref_bps=25';

beforeEach(() => {
	auth = HIVE_LOGIN;
	installed = [METAMASK];
	vaultNow = VAULT;
	evmMinDeposit.set({ eth: 1_000_000_000_000_000, usdc: 1_000_000 });
	evmProofFee.set({ eth: 0, usdc: 0 });
	feeActive = false;
	localStorage.clear();
	pendingEvmDeposits.set([]);
	sendViaReown.mockReset();
	sendVaultSwap.mockReset();
	sendMagiDeposit.mockReset();
	sideWallet.mockReset();
	sendVaultSwap.mockResolvedValue('0x' + 'a'.repeat(64));
	sendMagiDeposit.mockResolvedValue('0x' + 'b'.repeat(64));
	sendViaReown.mockResolvedValue('0x' + 'c'.repeat(64));
	connectPhone.mockReset();
	cancelPhone.mockReset();
	connectPhone.mockResolvedValue(wcProvider);
	getAccounts.mockReset();
	getAccounts.mockImplementation(async (names: string[]) => names.map((name) => ({ name })));
});

/** Tick "I understand this takes about 30 minutes": a swap paid from Ethereum
 *  is held until the ~30 minute wait is acknowledged (the resend storm of
 *  12-26/27), so every press of Swap goes through this. */
const acknowledgeTheWait = async () => {
	// Absent on a route that is not paid from Ethereum at all (a Reown Bitcoin
	// login), which still has to reach Confirm and be refused there.
	const box = screen.queryByLabelText(/I understand this takes about 30 minutes/);
	if (box) await fireEvent.click(box);
	return box;
};

const clickSwap = async () => {
	const btn = await screen.findByRole('button', { name: 'Swap' });
	await acknowledgeTheWait();
	await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
	await fireEvent.click(btn);
};

describe('ReviewSwap: a swap paid from Ethereum by a Hive login', () => {
	it('signs the vault transfer with the browser wallet, inside withSideWallet', async () => {
		const next = vi.fn();
		render(Harness, { txState: swapState(), next, goHome: vi.fn() });
		await clickSwap();

		await waitFor(() => expect(sendVaultSwap).toHaveBeenCalledTimes(1));
		const [amount, vault, instruction, provider] = sendVaultSwap.mock.calls[0];
		expect(amount.toAmountString()).toBe('0.005');
		expect(vault).toBe(VAULT);
		expect(instruction).toBe(INSTRUCTION);
		isMetamaskProvider(provider);
		// Beside the login, never as it.
		expect(sideWallet).toHaveBeenCalledWith('io.metamask');
		// Not the Reown route, which would refuse this login: its wagmi account
		// cannot match a Hive address.
		expect(sendViaReown).not.toHaveBeenCalled();
		// And not through send(), which has no route for ETH on L1.
		expect(next).not.toHaveBeenCalled();
		await screen.findByText(/Sent on Ethereum/);
	});

	it('names the wallet that will sign, and says the login is kept', async () => {
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		const notice = await screen.findByText(/signs the transfer on Ethereum/);
		expect(text(notice)).toContain('MetaMask');
		expect(text(notice)).toContain('you stay signed in as you are');
	});

	it('USDC goes through MagiDeposit with the instruction as its recipient', async () => {
		render(Harness, {
			txState: swapState({ from: Coin.usdc, amount: '5' }),
			next: vi.fn(),
			goHome: vi.fn()
		});
		await clickSwap();

		await waitFor(() => expect(sendMagiDeposit).toHaveBeenCalledTimes(1));
		const [amount, contract, vault, recipient, provider] = sendMagiDeposit.mock.calls[0];
		expect(amount.toAmountString()).toBe('5');
		expect(contract).toBe(DC);
		expect(vault).toBe(VAULT);
		// The instruction travels where the account normally goes (EXPLICIT-1).
		expect(recipient).toBe(
			'swap_to=hive:innopay&asset_out=hive&min_amount_out=11970&destination_chain=HIVE&beneficiary=hive:altera.app&ref_bps=25'
		);
		isMetamaskProvider(provider);
		// An ERC-20 Transfer carries no depositor-signed intent, so the calldata
		// channel must not be used for it.
		expect(sendVaultSwap).not.toHaveBeenCalled();
		expect(sideWallet).toHaveBeenCalledWith('io.metamask');
	});

	/**
	 * AFFILIATE-HBD-1: once the bridge names a MagiDepositV2, a USDC swap goes
	 * through it (256 bytes), so the OsaSwap fee fits a receiver that MagiDeposit's
	 * 128 could not carry it for.
	 */
	it('USDC goes through MagiDepositV2 once the bridge names one, with the fee', async () => {
		dcV2 = DC2;
		try {
			render(Harness, {
				txState: swapState({ from: Coin.usdc, amount: '5' }),
				next: vi.fn(),
				goHome: vi.fn()
			});
			await clickSwap();
			await waitFor(() => expect(sendMagiDeposit).toHaveBeenCalledTimes(1));
			const [, contract, , recipient] = sendMagiDeposit.mock.calls[0];
			expect(contract).toBe(DC2);
			expect(recipient).toBe(
				'swap_to=hive:innopay&asset_out=hive&min_amount_out=11970&destination_chain=HIVE&beneficiary=hive:altera.app&ref_bps=25'
			);
		} finally {
			dcV2 = null;
		}
	});

	/**
	 * Without a MagiDepositV2, a USDC swap whose fee does not fit MagiDeposit's
	 * 128 bytes goes without it, and Review neither shows the fee nor takes it
	 * off the minimum: it shows what the swap is.
	 */
	it('USDC without room for the fee on MagiDeposit: sent without it, and not shown', async () => {
		const st = swapState({ from: Coin.usdc, amount: '5', to: Coin.hbd, toNet: Network.magi });
		st.toUsername = '0x742d35Cc6634C0532925a3b844Bc454e4438f44e';
		st.minAmountOut = '1'.repeat(40);
		render(Harness, { txState: st, next: vi.fn(), goHome: vi.fn() });
		await screen.findByRole('button', { name: 'Swap' });
		expect(screen.queryByText(/OsaSwap Fee \(0\.25%\)/)).toBeNull();
		await clickSwap();
		await waitFor(() => expect(sendMagiDeposit).toHaveBeenCalledTimes(1));
		const [, contract, , recipient] = sendMagiDeposit.mock.calls[0];
		expect(contract).toBe(DC);
		expect(recipient).toBe(
			`s=did:pkh:eip155:1:0x742d35Cc6634C0532925a3b844Bc454e4438f44e&a=hbd&m=${'1'.repeat(40)}&c=MAGI`
		);
	});

	/**
	 * No extension in this browser is no longer a dead end: the wallet may be
	 * on the user's phone, and WalletConnect's QR reaches it. The screen opens
	 * on that route rather than on a refusal, and Swap stays pressable —
	 * which is the whole difference from the behaviour this test used to pin.
	 */
	it('with no wallet installed, offers the phone instead of refusing', async () => {
		installed = [];
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/A wallet on your phone signs the transfer/);
		expect(screen.queryByText(/No Ethereum wallet was found in this browser/)).toBeNull();
		const btn = await screen.findByRole('button', { name: 'Swap' });
		// Pressable once the ~30 minute wait is acknowledged — the point being
		// that the route is offered at all, not refused as a dead end.
		await acknowledgeTheWait();
		await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
	});

	/** The phone route must go through the side-wallet guard like any other,
	 *  and under WalletConnect's connector id so the sweep can find it. */
	it('the phone route signs inside the side-wallet guard', async () => {
		installed = [];
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/A wallet on your phone signs the transfer/);
		await clickSwap();
		await waitFor(() => expect(sideWallet).toHaveBeenCalledWith('walletConnect'));
		await waitFor(() => expect(sendVaultSwap).toHaveBeenCalledTimes(1));
		// The provider it signed with is the one the session returned, not an
		// injected wallet (there are none).
		const [, , , provider] = sendVaultSwap.mock.calls[0];
		expect(provider).toBe(wcProvider);
	});

	it('a vault rotation while the phone pairs: the vault named after pairing is paid', async () => {
		installed = [];
		connectPhone.mockImplementation(async () => {
			vaultNow = NEXT_VAULT; // the bridge rotated while the user found the phone
			return wcProvider;
		});
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/A wallet on your phone signs the transfer/);
		await clickSwap();
		await waitFor(() => expect(sendVaultSwap).toHaveBeenCalledTimes(1));
		expect(sendVaultSwap.mock.calls[0][1]).toBe(NEXT_VAULT);
	});

	/**
	 * Reported from a real browser on 2026-12-09: the screen said it was
	 * opening a session and stayed that way, with the Swap button spent and
	 * nothing to press. Whatever goes wrong on the far end of a phone, there
	 * has to be a way back.
	 */
	it('offers a way out while the connection is still starting', async () => {
		installed = [];
		connectPhone.mockImplementation((onProgress: (p: unknown) => void) => {
			onProgress({ stage: 'starting' });
			return new Promise(() => {});
		});
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();

		await screen.findByText(/Starting the wallet connection/);
		await screen.findByRole('button', { name: 'Cancel' });
	});

	/**
	 * A session the phone approved earlier is reused and NO code is produced.
	 * Asking for a scan then is asking for something that cannot happen.
	 */
	it('says a resumed session needs no code', async () => {
		installed = [];
		connectPhone.mockImplementation((onProgress: (p: unknown) => void) => {
			onProgress({ stage: 'resuming' });
			return new Promise(() => {});
		});
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();

		await screen.findByText(/no new code to scan/);
	});

	/**
	 * The QR is drawn on a canvas, which can fail — it does here, jsdom has no
	 * canvas — and a code that cannot be drawn used to leave the same blank
	 * wait. The link is always offered, so the pairing is reachable either way.
	 */
	it('offers the connection link even when the code cannot be drawn', async () => {
		installed = [];
		connectPhone.mockImplementation((onProgress: (p: unknown) => void) => {
			onProgress({ stage: 'scan', uri: 'wc:deadbeef@2?relay-protocol=irn' });
			return new Promise(() => {});
		});
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();

		await screen.findByText(/Copy connection link/);
	});

	/**
	 * The bug this pins: a swap signed in MetaMask left Review open with a
	 * one-line note and never reached the done screen, because this route
	 * broadcasts outside `send()` and had no way to tell the stepper it had
	 * gone. Reported from a real browser on 2026-12-09.
	 */
	it('reports the transaction so the flow can finish', async () => {
		const onSent = vi.fn();
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn(), onSent });
		await clickSwap();
		await waitFor(() => expect(sendVaultSwap).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
		expect(onSent.mock.calls[0][0]).toBe('0x' + 'a'.repeat(64));
	});

	it('a send that fails does not report one', async () => {
		sendVaultSwap.mockRejectedValueOnce(new Error('user rejected the request'));
		const onSent = vi.fn();
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn(), onSent });
		await clickSwap();
		await screen.findByText(/user rejected the request/);
		expect(onSent).not.toHaveBeenCalled();
	});

	/**
	 * One row, and the side says which machine signs: the wallets in THIS
	 * browser on the left, the phone on the right. jsdom has no layout, so
	 * what is pinned is the part the CSS follows — both in one container, and
	 * the browser's wallets ahead of the phone in document order.
	 */
	it('offers both routes in one row, this browser before the phone', async () => {
		installed = [
			METAMASK,
			{ id: 'io.rabby', name: 'Rabby', provider: { request: async () => null } }
		];
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });

		const phone = await screen.findByRole('button', { name: /Sign with a phone wallet/ });
		const metamask = screen.getByRole('button', { name: 'MetaMask' });
		const row = phone.closest('.eth-wallet-picks');
		expect(row).toBeTruthy();
		expect(row!.contains(metamask)).toBe(true);
		expect(metamask.compareDocumentPosition(phone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	/**
	 * Reported 2026-12-09: "when the swap is done or cancelled after the swap
	 * qr was shown we don't reset the state of the swap preview dialog. for
	 * example I want to swap usd via my phone and after that eth via the
	 * extension."
	 *
	 * The dialog is never unmounted — the steps machine toggles `isActive` —
	 * so the finished swap's state was still there on the next one. Worse than
	 * untidy: with the hash still set the route buttons are hidden and Swap is
	 * disabled, so the next Ethereum swap could not be made at all.
	 */
	it('a finished swap leaves the next one a usable dialog on the default route', async () => {
		const onSent = vi.fn();
		const props = { txState: swapState(), next: vi.fn(), goHome: vi.fn(), onSent };
		const { rerender } = render(Harness, props);

		// Pay by phone, with MetaMask installed — the case that stuck.
		await fireEvent.click(await screen.findByRole('button', { name: /Sign with a phone wallet/ }));
		await clickSwap();
		await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
		expect(screen.getByText(/Sent on Ethereum/)).toBeTruthy();

		// The steps machine closes the stage; the user comes back for another.
		await rerender({ ...props, active: false });
		await rerender({ ...props, active: true });

		expect(screen.queryByText(/Sent on Ethereum/)).toBeNull();
		// Back on the browser route: its wallet is named and the phone is the
		// offer, not the state.
		expect(text(await screen.findByText(/signs the transfer on Ethereum/))).toContain('MetaMask');
		await screen.findByRole('button', { name: /Sign with a phone wallet/ });
		const swap = await screen.findByRole('button', { name: 'Swap' });
		expect((swap as HTMLButtonElement).disabled).toBe(false);
	});

	/**
	 * Dismissed with the code still on screen, the pairing was left pending:
	 * a phone scanning a moment later would settle it and then ask the user to
	 * SIGN a swap they had walked away from, reported upward as sent.
	 */
	it('dropping the dialog while the code is up cancels the pairing', async () => {
		installed = [];
		connectPhone.mockImplementation((onProgress: (p: unknown) => void) => {
			onProgress({ stage: 'scan', uri: 'wc:abc@2?relay-protocol=irn' });
			return new Promise(() => {});
		});
		const props = { txState: swapState(), next: vi.fn(), goHome: vi.fn() };
		const { rerender } = render(Harness, props);
		await clickSwap();
		await screen.findByText(/Scan this with your phone wallet/);

		await rerender({ ...props, active: false });

		await waitFor(() => expect(cancelPhone).toHaveBeenCalled());
	});

	/** An extension that IS installed still wins by default: the phone is the
	 *  fallback, not a demotion of the wallet already in the browser. */
	it('an installed extension is still the default route', async () => {
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/MetaMask/);
		await clickSwap();
		await waitFor(() => expect(sideWallet).toHaveBeenCalledWith('io.metamask'));
		expect(connectPhone).not.toHaveBeenCalled();
	});
});

/**
 * The 12-26/27 resend storm: 24 USDC->HIVE swaps from one wallet in a day, the
 * copies failing on slippage against a shallow pool and each refunded to
 * Ethereum about 0.4 USDC lighter. Two things stand in their way now.
 */
describe('ReviewSwap: the wait, and the swap already in flight', () => {
	it('will not sign until the ~30 minute wait is acknowledged', async () => {
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		const btn = await screen.findByRole('button', { name: 'Swap' });
		expect((btn as HTMLButtonElement).disabled).toBe(true);
		expect(text(screen.getByTestId('evm-deposit-wait'))).toContain('Do not send it again');
		await fireEvent.click(btn);
		expect(sendVaultSwap).not.toHaveBeenCalled();

		await acknowledgeTheWait();
		await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.click(btn);
		await waitFor(() => expect(sendVaultSwap).toHaveBeenCalledTimes(1));
	});

	it('remembers what it sent, keyed by the wallet that signed it', async () => {
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();
		await waitFor(() => expect(sendVaultSwap).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(get(pendingEvmDeposits)).toHaveLength(1));
		expect(get(pendingEvmDeposits)[0]).toMatchObject({
			// chooseAccount's answer, reported by the wallet itself (onAccount):
			// the login is a Hive one, so its own address is not the signer.
			wallet: SIGNER.toLowerCase(),
			kind: 'swap',
			asset: Coin.eth.value,
			txHash: '0x' + 'a'.repeat(64),
			to: 'innopay'
		});
	});

	/** Keyed by the wallet, so this uses the login that IS one: a Hive login's
	 *  signer is only known once its browser wallet has named itself. */
	it('asks before a second swap from the same wallet, and signs it only if told to', async () => {
		auth = EVM_LOGIN;
		pendingEvmDeposits.set([
			{
				wallet: EVM_ADDR.toLowerCase(),
				txHash: '0x' + 'd'.repeat(64),
				asset: Coin.eth.value,
				amount: 5_000_000_000_000_000,
				net: 5_000_000_000_000_000,
				sentAt: Date.now() - 4 * 60_000,
				kind: 'swap'
			}
		]);
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		// The wait is on screen as a wait, not as a failure.
		expect(text(await screen.findByTestId('pending-evm-deposits'))).toContain(
			'Arriving on Magi in about 26 minutes'
		);

		await clickSwap();
		expect(await screen.findByText(/You already have one of these in progress/)).toBeTruthy();
		expect(sendViaReown).not.toHaveBeenCalled();

		// Cancel is the way out, and it signs nothing.
		await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await waitFor(() =>
			expect(screen.queryByText(/You already have one of these in progress/)).toBeNull()
		);
		expect(sendViaReown).not.toHaveBeenCalled();

		// Asked again and answered "anyway", it goes.
		await fireEvent.click(await screen.findByRole('button', { name: 'Swap' }));
		await fireEvent.click(await screen.findByRole('button', { name: /Send another anyway/ }));
		await waitFor(() => expect(sendViaReown).toHaveBeenCalledTimes(1));
	});

	it('shows what the proving fee takes out of the payment, and what is swapped', async () => {
		feeActive = true;
		evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
		render(Harness, {
			txState: swapState({ from: Coin.usdc, amount: '15' }),
			next: vi.fn(),
			goHome: vi.fn()
		});
		const rows = await screen.findByText('Bridge proving fee');
		expect(text(rows.parentElement as HTMLElement)).toContain('0.15 USDC');
		const swapped = await screen.findByText('Swapped');
		expect(text(swapped.parentElement as HTMLElement)).toContain('14.85 USDC');
	});
});

describe('ReviewSwap: the same swap from the other logins', () => {
	it('an EVM login signs through Reown, not through a browser wallet', async () => {
		auth = EVM_LOGIN;
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();

		await waitFor(() => expect(sendViaReown).toHaveBeenCalledTimes(1));
		const [amount, vault, expected, route] = sendViaReown.mock.calls[0];
		expect(amount.toAmountString()).toBe('0.005');
		expect(vault).toBe(VAULT);
		expect(expected).toBe(EVM_ADDR);
		expect((route as { instruction: string }).instruction).toBe(INSTRUCTION);
		expect(sendVaultSwap).not.toHaveBeenCalled();
		expect(sideWallet).not.toHaveBeenCalled();
	});

	/**
	 * A Reown Bitcoin login is refused the source by `canPayFrom`: a browser
	 * Ethereum wallet asked to sign while Reown holds the login is adopted by
	 * Reown's own connectors and can replace it. The card does not offer the
	 * source, and Review must not sign for it either if one is restored from
	 * storage — it falls through to send(), which refuses the pair.
	 */
	it('a Reown Bitcoin login signs nothing on Ethereum', async () => {
		auth = BTC_LOGIN;
		render(Harness, { txState: swapState(), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();
		expect(sendVaultSwap).not.toHaveBeenCalled();
		expect(sendMagiDeposit).not.toHaveBeenCalled();
		expect(sendViaReown).not.toHaveBeenCalled();
	});
});
