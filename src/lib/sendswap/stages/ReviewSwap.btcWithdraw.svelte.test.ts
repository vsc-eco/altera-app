/**
 * Review of a BTC withdrawal to Bitcoin follows the "Deduct fee from amount"
 * box. Off (the default), the contract charges the miner fee on top: the
 * amount arrives whole and amount + fee leaves Magi (unmap without deduct_fee:
 * mainnet dry run 2026-12-19, 7,000 sats asked, d=7166 s=7000). The review used
 * to take the fee off what arrives either way.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { WithdrawTxState } from '$lib/sendswap/utils/txState.svelte';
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
// The miner fee range the review reads, as at 1 sat/vB (144 - 320 sats).
vi.mock('$lib/magiTransactions/bitcoin/btcFeeEstimate', () => ({
	estimateBtcUnmapFee: async () => ({ feeRate: 1, minSats: 144, maxSats: 320 }),
	fetchBtcBaseFeeRate: async () => 1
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

const body = () => (document.body.textContent ?? '').replace(/\s+/g, ' ').trim();

function btcWithdrawal(deductFee: boolean) {
	const s = new WithdrawTxState();
	s.from = { coin: Coin.btc, network: Network.magi };
	s.to = { coin: Coin.btc, network: Network.btcMainnet };
	s.fromAmount = '0.00007';
	s.toAmount = '0.00007';
	s.toUsername = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
	s.deductFee = deductFee;
	return s;
}

describe('Review: BTC withdrawal to Bitcoin', () => {
	it('box off: the whole amount arrives and the fee leaves Magi on top', async () => {
		render(Harness, { txState: btcWithdrawal(false), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/BTC Network Fee/);
		const b = body();
		expect(b).toMatch(/From BTC on Magi \([a-z]+\)\s*~0\.00007144 - 0\.00007320 BTC/);
		expect(b).toMatch(/To BTC on BTC Mainnet \(bc1q[a-z0-9]+\)\s*0\.00007000 BTC/);
		expect(b).not.toMatch(/0\.0000668/);
	});

	it('box on: the fee comes out of what arrives', async () => {
		render(Harness, { txState: btcWithdrawal(true), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/BTC Network Fee/);
		const b = body();
		expect(b).toMatch(/From BTC on Magi \([a-z]+\)\s*0\.00007000 BTC/);
		expect(b).toMatch(/To BTC on BTC Mainnet \(bc1q[a-z0-9]+\)\s*~0\.00006680 - 0\.00006856 BTC/);
	});

	it('says the fee limit that is signed with it, and nothing when there is none', async () => {
		const s = btcWithdrawal(false);
		s.maxFee = 1_300;
		const first = render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/BTC Network Fee/);
		expect(body()).toMatch(/The Bitcoin fee can be at most 0\.000013\d* BTC\./);
		expect(body()).toContain('the amount stays on Magi');
		first.unmount();
		render(Harness, { txState: btcWithdrawal(false), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/BTC Network Fee/);
		expect(body()).not.toContain('can be at most');
	});
});
