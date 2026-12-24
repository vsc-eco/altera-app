/**
 * Review of a USDC withdrawal to Ethereum shows the figures the withdraw
 * screen priced (withdrawFee.ts): what leaves the Magi balance, the bridge's
 * proving fee and gas, what arrives and what comes back later. It used to say
 * "No fee" and promise the whole amount on Ethereum.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { WithdrawTxState } from '$lib/sendswap/utils/txState.svelte';
import { usdcWithdrawFee, ethWithdrawFee } from '$lib/magiTransactions/eth/withdrawFee';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

const HIVE_LOGIN = {
	status: 'authenticated',
	value: { provider: 'aioha', did: 'hive:innopay', username: 'innopay', address: 'innopay' }
};
vi.mock('$lib/auth/store', () => ({ getAuth: () => () => HIVE_LOGIN }));

// Nothing here signs: the Ethereum and wallet routes are stubbed out of reach.
vi.mock('$lib/magiTransactions/eth/bridgeDeposit', () => ({
	fetchActiveVaultAddress: async () => null,
	fetchDepositContractAddress: async () => null,
	sendBridgeDepositFromWallet: vi.fn(),
	etherscanTxUrl: (h: string) => `https://etherscan.io/tx/${h}`
}));
vi.mock('$lib/magiTransactions/eth/magiDeposit', () => ({
	watchBrowserWallets: (onChange: (w: unknown[]) => void) => {
		onChange([]);
		return () => {};
	},
	sendVaultSwapFromBrowserWallet: vi.fn(),
	sendMagiDepositFromBrowserWallet: vi.fn()
}));
vi.mock('$lib/magiTransactions/eth/phoneWallet', () => ({
	PHONE_WALLET_ID: 'walletConnect',
	PHONE_WALLET_LABEL: 'Phone wallet',
	connectPhoneWallet: vi.fn(),
	cancelPhoneWallet: vi.fn()
}));
vi.mock('$lib/auth/sideWallet', () => ({
	withSideWallet: (_id: string, fn: () => Promise<unknown>) => fn()
}));
vi.mock('$lib/magiTransactions/bitcoin/btcFeeEstimate', () => ({
	estimateBtcUnmapFee: async () => null,
	fetchBtcBaseFeeRate: async () => null
}));
// USD readouts are not under test: no price feed here.
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));
vi.mock('$lib/magiTransactions/dhive', () => ({
	DHive: { database: { getAccounts: async (n: string[]) => n.map((name) => ({ name })) } }
}));

const { default: Harness } = await import('$lib/sendswap/testing/ReviewSwapHarness.svelte');
const { evmProofFee, evmMinWithdrawal } = await import('$lib/stores/currentBalance');

const body = () => (document.body.textContent ?? '').replace(/\s+/g, ' ').trim();
const BASE = 1_487_474_633n;

function usdcWithdrawal(fee: ReturnType<typeof usdcWithdrawFee> | undefined) {
	const s = new WithdrawTxState();
	s.from = { coin: Coin.usdc, network: Network.magi };
	s.to = { coin: Coin.usdc, network: Network.ethMainnet };
	s.fromAmount = '3';
	s.toAmount = '3';
	s.toUsername = '0x784b14d4C61c3b3D1Ef8c1D02123D2a482e6c151';
	s.deductFee = true;
	s.evmWithdrawFee = fee;
	return s;
}

beforeEach(() => {
	evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
	evmMinWithdrawal.set({ eth: 10_000_000_000_000_000, usdc: 3_000_000 });
});

describe('Review: USDC withdrawal to Ethereum', () => {
	it('after the proposals: 3.15 leaves Magi, 0.15 + about 0.671619 in fees, about 2.328381 arrives', async () => {
		const fee = usdcWithdrawFee(3_000_000, 3_000_000, 150_000, 100_000, 1_350_000_000n, BASE);
		render(Harness, { txState: usdcWithdrawal(fee), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Bridge fees \(proving \+ Ethereum gas\)/);
		const b = body();
		expect(b).toMatch(/From USDC on Magi[^0-9]*3\.150000 USDC/);
		expect(b).toMatch(/0\.150000 USDC \+ about 0\.671619 USDC/);
		expect(b).toMatch(
			/To USDC on Ethereum[^0-9]*0x784b14d4C61c3b3D1Ef8c1D02123D2a482e6c151\)\s*about 2\.328381 USDC/
		);
		expect(b).toMatch(/Gas not burned, back on Magi later\s*about 0\.\d{6} USDC/);
		expect(b).not.toMatch(/No fee/);
	});

	it('with a limit signed: Review says it, and that the amount stays on Magi above it', async () => {
		const quote = { status: 'priced' as const, fee: 66_224, wei: '43322500000000' };
		const fee = usdcWithdrawFee(3_000_000, 3_000_000, 76_430, 0, 1n, 111_000_000n, quote, 1);
		render(Harness, { txState: usdcWithdrawal(fee), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Bridge fees/);
		expect(body()).toContain(
			'The Ethereum gas can be at most 1.000000 USDC. Above that this does not go through and the amount stays on Magi.'
		);
	});

	it("today's settings: about 1.500000 arrives, as it did on mainnet 12-16", async () => {
		const fee = usdcWithdrawFee(3_000_000, 3_000_000, 150_000, 200_000, 1_760_000_000n, BASE);
		render(Harness, { txState: usdcWithdrawal(fee), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Bridge fees/);
		expect(body()).toMatch(/To USDC on Ethereum[^)]*\)\s*about 1\.500000 USDC/);
	});

	it('not priced: "at most" the gas and "at least" what arrives', async () => {
		const fee = usdcWithdrawFee(3_000_000, 3_000_000, 150_000, 100_000, 1_350_000_000n, null);
		render(Harness, { txState: usdcWithdrawal(fee), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Bridge fees/);
		expect(body()).toMatch(/\+ at most 1\.500000 USDC/);
		expect(body()).toMatch(/at least 1\.500000 USDC/);
		expect(body()).toMatch(/back on Magi later\s*the unused part/);
	});
});

describe('Review: no OsaSwap fee on a withdrawal', () => {
	it('a USDC withdrawal shows the OsaSwap fee as free (only a swap pays it)', async () => {
		const fee = usdcWithdrawFee(3_000_000, 3_000_000, 150_000, 100_000, 1_350_000_000n, BASE);
		render(Harness, { txState: usdcWithdrawal(fee), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Bridge fees/);
		expect(body()).not.toMatch(/OsaSwap Fee \(0\.25%\)/);
		expect(body()).toMatch(/OsaSwap Fee \(0\.0%\)\s*Free/);
	});

	it('a HIVE withdrawal: the To row is the full amount, no 0.25% off it', async () => {
		const s = new WithdrawTxState();
		s.from = { coin: Coin.hive, network: Network.magi };
		s.to = { coin: Coin.hive, network: Network.hiveMainnet };
		s.fromAmount = '10';
		s.toAmount = '10';
		s.toUsername = 'innopay';
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/OsaSwap Fee/);
		expect(body()).not.toMatch(/9\.975/);
		expect(body()).toMatch(/OsaSwap Fee \(0\.0%\)\s*Free/);
	});
});

describe('Review: ETH withdrawal to Ethereum', () => {
	function ethWithdrawal(fee: ReturnType<typeof ethWithdrawFee>, deduct: boolean) {
		const s = new WithdrawTxState();
		s.from = { coin: Coin.eth, network: Network.magi };
		s.to = { coin: Coin.eth, network: Network.ethMainnet };
		s.fromAmount = '0.02';
		s.toAmount = '0.02';
		s.toUsername = '0x784b14d4C61c3b3D1Ef8c1D02123D2a482e6c151';
		s.deductFee = deduct;
		s.evmWithdrawFee = fee;
		return s;
	}

	it('box ticked: fees shown, about what arrives, no "No fee"', async () => {
		const fee = ethWithdrawFee(
			20_000_000_000_000_000,
			50_000_000_000_000,
			250_000,
			BASE,
			true,
			true
		);
		render(Harness, { txState: ethWithdrawal(fee, true), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Bridge fees/);
		const b = body();
		expect(b).not.toMatch(/No fee/);
		expect(b).toMatch(/From ETH on Magi[^0-9]*0\.02005000 ETH/);
		expect(b).toMatch(/0\.00005000 ETH \+ about 0\.00124373 ETH/);
		expect(b).toMatch(/To ETH on Ethereum[^)]*\)\s*about 0\.01875626 ETH/);
	});

	it('box cleared: the full amount arrives, the gas is on top of what leaves Magi', async () => {
		const fee = ethWithdrawFee(
			20_000_000_000_000_000,
			50_000_000_000_000,
			250_000,
			BASE,
			false,
			true
		);
		render(Harness, { txState: ethWithdrawal(fee, false), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Bridge fees/);
		const b = body();
		expect(b).toMatch(/To ETH on Ethereum[^)]*\)\s*0\.02000000 ETH/);
		expect(b).toMatch(/From ETH on Magi[^0-9]*about 0\.02129373 ETH\s*Amount/);
	});
});
