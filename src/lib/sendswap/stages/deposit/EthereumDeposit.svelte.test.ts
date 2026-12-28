/**
 * Which deposit each login gets on the ETH / USDC deposit page.
 *
 * - Hive login: the browser's Ethereum wallet signs a MagiDeposit call that names
 *   the Hive account, inside withSideWallet (the wallet never becomes the login).
 * - Ethereum-wallet login (Reown): the connected wallet sends, as before.
 * - Bitcoin-wallet login (Reown): no browser-wallet deposit, since Reown's own
 *   connectors would pick that wallet up next to the Bitcoin login.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { get, readable } from 'svelte/store';
import { Coin } from '$lib/sendswap/utils/sendOptions';

const h = vi.hoisted(() => ({
	auth: { status: 'authenticated', value: {} as Record<string, unknown> },
	coin: 'eth',
	/** pf-eth / pf-usdc, as the bridge reports them. Zero unless a test says
	 *  otherwise, so the existing cases are unchanged by DEPOSIT-PROOFFEE-1. */
	proofFee: { eth: 0, usdc: 0 },
	/** Whether the DEPLOYED bridge charges a deposit its proving fee. Testnet
	 *  first, so the app reads it from a constant and so does this. */
	depositFeeActive: false
}));
const DC = '0x9cbe4Cf36d89A11FB584E514b6BB9d6177416096';

vi.mock('$lib/auth/store', () => ({ getAuth: () => () => h.auth }));
vi.mock('$lib/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/constants')>()),
	get EVM_DEPOSIT_PROOF_FEE_ACTIVE() {
		return h.depositFeeActive;
	}
}));
// The amount field's USD readout is not under test: no price feed here (its
// fetch of /api/cryptoprices would reject unhandled and fail the run).
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));
vi.mock('$lib/stores/currentBalance', () => ({
	evmMinDeposit: readable({ eth: 1_000_000_000_000_000, usdc: 300_000 }),
	// Read when the page subscribes, not when this factory runs: a test sets
	// h.proofFee in its own body, after the module has loaded.
	evmProofFee: {
		subscribe: (run: (v: { eth: number; usdc: number }) => void) => {
			run(h.proofFee);
			return () => {};
		}
	},
	// The page reads the Magi-side balance to retire a credited deposit's
	// pending row (pendingDeposits.ts). Nothing arrives during a test.
	accountBalance: readable({ bal: {}, connectedBal: undefined, loading: false }),
	getBalanceSmallestUnits: () => 0
}));
vi.mock('$lib/sendswap/utils/txState.svelte', async () => {
	const { Coin } = await import('$lib/sendswap/utils/sendOptions');
	return {
		useDepositState: () => ({ to: { coin: h.coin === 'usdc' ? Coin.usdc : Coin.eth } })
	};
});
vi.mock('$lib/magiTransactions/eth/bridgeDeposit', () => ({
	fetchActiveVaultAddress: vi.fn().mockResolvedValue('0x88161a75f8519d0d333c83012df78ada5fff796a'),
	fetchDepositContractAddress: vi.fn().mockResolvedValue(DC),
	sendBridgeDepositFromWallet: vi.fn().mockResolvedValue('0x' + '1'.repeat(64)),
	etherscanTxUrl: (h: string) => `https://etherscan.io/tx/${h}`
}));
const walletProvider = { request: vi.fn() };
vi.mock('$lib/magiTransactions/eth/magiDeposit', () => ({
	watchBrowserWallets: vi.fn((cb: (w: unknown[]) => void) => {
		cb([{ id: 'io.metamask', name: 'MetaMask', provider: walletProvider }]);
		return () => {};
	}),
	sendMagiDepositFromBrowserWallet: vi.fn().mockResolvedValue('0x' + '2'.repeat(64))
}));
vi.mock('$lib/auth/sideWallet', () => ({
	withSideWallet: vi.fn((_id: string, fn: () => Promise<unknown>) => fn())
}));

const { default: EthereumDeposit } = await import('./EthereumDeposit.svelte');
const { sendMagiDepositFromBrowserWallet } = await import('$lib/magiTransactions/eth/magiDeposit');
const { sendBridgeDepositFromWallet, fetchDepositContractAddress, fetchActiveVaultAddress } =
	await import('$lib/magiTransactions/eth/bridgeDeposit');
const { withSideWallet } = await import('$lib/auth/sideWallet');
const { pendingEvmDeposits } = await import('$lib/magiTransactions/eth/pendingDeposits');

beforeEach(() => {
	vi.clearAllMocks();
	localStorage.clear();
	pendingEvmDeposits.set([]);
	h.coin = 'eth';
	h.proofFee = { eth: 0, usdc: 0 };
	h.depositFeeActive = false;
});

/** Type an amount into the zag number input, which commits on blur. */
async function typeAmount(value: string) {
	// The field only exists once the vault address has been read.
	await waitFor(() => expect(document.querySelector('input[inputmode=decimal]')).toBeTruthy());
	const input = document.querySelector('input[inputmode=decimal]') as HTMLInputElement;
	input.focus();
	await fireEvent.input(input, { target: { value } });
	await fireEvent.change(input, { target: { value } });
	await fireEvent.blur(input);
}

/** Tick "I understand this takes about 30 minutes": the send button is held
 *  until it is (the resend storm of 12-26/27). */
async function acknowledgeTheWait() {
	await fireEvent.click(await screen.findByLabelText(/I understand this takes about 30 minutes/));
}

function loginAs(value: Record<string, unknown>) {
	h.auth = { status: 'authenticated', value };
}

describe('EthereumDeposit per login', () => {
	it('Hive login: one button per browser wallet, credited to the Hive account', async () => {
		loginAs({ did: 'hive:alice', username: 'alice', provider: 'aioha' });
		render(EthereumDeposit);
		await waitFor(() => expect(screen.getByText('hive:alice')).toBeTruthy());
		expect(await screen.findByRole('button', { name: /Deposit ETH with MetaMask/ })).toBeTruthy();
		expect(screen.queryByText(/logged in with a Bitcoin wallet/)).toBeNull();
		expect(screen.queryByText(/Sent from your connected wallet/)).toBeNull();
		// the wrong-network warning (WRONG-CHAIN): the same 0x address on BSC,
		// Base or Arbitrum is not the bridge
		expect(screen.getByRole('note').textContent).toMatch(
			/Ethereum Mainnet only\..*BSC, Base, Arbitrum or any other network\s+is lost/s
		);
	});

	it('Hive login: the deposit names the Hive account and runs inside withSideWallet', async () => {
		loginAs({ did: 'hive:alice', username: 'alice', provider: 'aioha' });
		render(EthereumDeposit);
		const btn = await screen.findByRole('button', { name: /Deposit ETH with MetaMask/ });
		await typeAmount('0.005');
		await acknowledgeTheWait();
		await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.click(btn);
		await waitFor(() => expect(sendMagiDepositFromBrowserWallet).toHaveBeenCalledTimes(1));
		expect(withSideWallet).toHaveBeenCalledWith('io.metamask', expect.any(Function));
		const [amount, contract, vault, did, provider] = vi.mocked(sendMagiDepositFromBrowserWallet)
			.mock.calls[0];
		expect(vault).toBe('0x88161a75f8519d0d333c83012df78ada5fff796a');
		expect(amount.coin.value).toBe(Coin.eth.value);
		expect(amount.amount).toBe(5_000_000_000_000_000);
		expect(contract).toBe(DC);
		expect(did).toBe('hive:alice');
		expect(provider).toBe(walletProvider);
		expect(sendBridgeDepositFromWallet).not.toHaveBeenCalled();
		// read once when the page loads and again at send time (a rotation may have happened)
		expect(fetchDepositContractAddress).toHaveBeenCalledTimes(2);
		expect(fetchActiveVaultAddress).toHaveBeenCalledTimes(2);
	});

	it('Hive login, USDC: same buttons, plus the two-prompt note', async () => {
		h.coin = 'usdc';
		loginAs({ did: 'hive:alice', username: 'alice', provider: 'aioha' });
		render(EthereumDeposit);
		expect(await screen.findByRole('button', { name: /Deposit USDC with MetaMask/ })).toBeTruthy();
		expect(screen.getByText(/USDC takes two signatures/)).toBeTruthy();
	});

	it('Ethereum-wallet login: the connected wallet sends, no browser-wallet buttons', async () => {
		const addr = '0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC';
		loginAs({ did: `did:pkh:eip155:1:${addr}`, address: addr, provider: 'reown' });
		render(EthereumDeposit);
		await waitFor(() => expect(screen.getByText(/Sent from your connected wallet/)).toBeTruthy());
		expect(screen.queryByRole('button', { name: /with MetaMask/ })).toBeNull();
		expect(screen.getByRole('note').textContent).toMatch(/Ethereum Mainnet only\./);
		// EXPLICIT-1: no raw vault address to copy (a send without instructions is
		// refunded), and the exchange / copy warnings are shown
		expect(screen.queryByText(/Bridge vault address/)).toBeNull();
		expect(screen.getByText(/Don't send from an exchange/)).toBeTruthy();
		expect(screen.getByText(/never by copying an address/)).toBeTruthy();
	});

	it("Ethereum-wallet login: the deposit names the login's own account (EXPLICIT-1)", async () => {
		const addr = '0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC';
		const did = `did:pkh:eip155:1:${addr}`;
		loginAs({ did, address: addr, provider: 'reown' });
		render(EthereumDeposit);
		const btn = await screen.findByRole('button', { name: /Deposit ETH/ });
		await typeAmount('0.005');
		await acknowledgeTheWait();
		await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.click(btn);
		await waitFor(() => expect(sendBridgeDepositFromWallet).toHaveBeenCalledTimes(1));
		const [amount, vault, expected, route] = vi.mocked(sendBridgeDepositFromWallet).mock.calls[0];
		expect(amount.amount).toBe(5_000_000_000_000_000);
		expect(vault).toBe('0x88161a75f8519d0d333c83012df78ada5fff796a');
		expect(expected).toBe(addr);
		expect(route).toEqual({ creditTo: did, depositContract: DC });
	});

	it('holds the deposit until the ~30 minute wait is acknowledged', async () => {
		const addr = '0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC';
		loginAs({ did: `did:pkh:eip155:1:${addr}`, address: addr, provider: 'reown' });
		render(EthereumDeposit);
		const btn = await screen.findByRole('button', { name: /Deposit ETH/ });
		await typeAmount('0.005');
		// Above the minimum and still refused: the box has not been ticked.
		expect((btn as HTMLButtonElement).disabled).toBe(true);
		expect(screen.getByTestId('evm-deposit-wait').textContent).toMatch(
			/Do not send it again.*deposit twice/s
		);
		await acknowledgeTheWait();
		await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
	});

	it('shows what the proving fee takes and what is credited (DEPOSIT-PROOFFEE-1)', async () => {
		h.coin = 'usdc';
		h.proofFee = { eth: 50_000_000_000_000, usdc: 150_000 };
		h.depositFeeActive = true;
		const addr = '0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC';
		loginAs({ did: `did:pkh:eip155:1:${addr}`, address: addr, provider: 'reown' });
		render(EthereumDeposit);
		await typeAmount('15');
		const fee = await screen.findByTestId('evm-deposit-fee');
		expect(fee.textContent).toMatch(/Bridge proving fee\s*0\.15 USDC/);
		expect(fee.textContent).toMatch(/You receive\s*14\.85 USDC/);
		// And the page no longer promises the whole amount.
		expect(screen.queryByText(/Credited in full/)).toBeNull();
	});

	it('says nothing about a fee while the bridge still credits in full', async () => {
		const addr = '0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC';
		loginAs({ did: `did:pkh:eip155:1:${addr}`, address: addr, provider: 'reown' });
		render(EthereumDeposit);
		await typeAmount('0.005');
		expect(screen.queryByTestId('evm-deposit-fee')).toBeNull();
		expect(screen.getByText(/Credited in full/)).toBeTruthy();
	});

	it('asks before a second deposit from the same wallet, and sends it if told to', async () => {
		const addr = '0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC';
		loginAs({ did: `did:pkh:eip155:1:${addr}`, address: addr, provider: 'reown' });
		render(EthereumDeposit);
		const btn = await screen.findByRole('button', { name: /Deposit ETH/ });

		// First deposit: no question, and it is remembered.
		await typeAmount('0.005');
		await acknowledgeTheWait();
		await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.click(btn);
		await waitFor(() => expect(sendBridgeDepositFromWallet).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(get(pendingEvmDeposits)).toHaveLength(1));
		expect(get(pendingEvmDeposits)[0]).toMatchObject({
			wallet: addr.toLowerCase(),
			kind: 'deposit',
			amount: 5_000_000_000_000_000
		});
		// And it is on screen as a wait, not as a failure.
		expect((await screen.findByTestId('pending-evm-deposits')).textContent).toMatch(
			/Arriving on Magi in about 30 minutes/
		);

		// Second: the press asks instead of signing.
		await typeAmount('0.005');
		await acknowledgeTheWait();
		await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.click(btn);
		expect(await screen.findByText(/You already have one of these in progress/)).toBeTruthy();
		expect(sendBridgeDepositFromWallet).toHaveBeenCalledTimes(1);

		// Cancel leaves it unsent...
		await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await waitFor(() =>
			expect(screen.queryByText(/You already have one of these in progress/)).toBeNull()
		);
		expect(sendBridgeDepositFromWallet).toHaveBeenCalledTimes(1);

		// ...and asking again, then saying yes, does send it.
		await fireEvent.click(btn);
		await fireEvent.click(await screen.findByRole('button', { name: /Send another anyway/ }));
		await fireEvent.click(btn);
		await waitFor(() => expect(sendBridgeDepositFromWallet).toHaveBeenCalledTimes(2));
	});

	it("does not warn about another wallet's deposit", async () => {
		const addr = '0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC';
		pendingEvmDeposits.set([
			{
				wallet: '0x0000000000000000000000000000000000000001',
				txHash: '0xfeed',
				asset: 'eth',
				amount: 5_000_000_000_000_000,
				net: 5_000_000_000_000_000,
				sentAt: Date.now(),
				kind: 'deposit'
			}
		]);
		loginAs({ did: `did:pkh:eip155:1:${addr}`, address: addr, provider: 'reown' });
		render(EthereumDeposit);
		await screen.findByRole('button', { name: /Deposit ETH/ });
		expect(screen.queryByTestId('pending-evm-deposits')).toBeNull();
	});

	it('Bitcoin-wallet login: no browser-wallet deposit at all', async () => {
		const addr = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
		loginAs({
			did: `did:pkh:bip122:000000000019d6689c085ae165831e93:${addr}`,
			address: addr,
			provider: 'reown'
		});
		render(EthereumDeposit);
		await waitFor(() => expect(screen.getByText(/logged in with a Bitcoin wallet/)).toBeTruthy());
		expect(screen.queryByRole('button', { name: /with MetaMask/ })).toBeNull();
		expect(screen.queryByText(/Sent from your connected wallet/)).toBeNull();
		// nothing to deposit with here, so no network warning
		expect(screen.queryByRole('note')).toBeNull();
	});
});
