/**
 * Review, for the 12-16 fixes found driving dev.alterawallet.com:
 *
 * FX-1  a swap paid out on Ethereum shows what ARRIVES: the bridge's proving
 *       fee and Ethereum gas come off the "To" and "Min amount received" rows.
 *       A 6 HBD swap on 12-16 was shown 3.507871 USDC (min 3.472793) and
 *       2.87382 arrived.
 * FX-3  the fee label states the rate the amount beside it was charged at.
 * FX-9  the guard's notice uses the guard's own wording for the rule in force.
 * FX-11 a swap paid from Bitcoin settles in about an hour, not 10 minutes.
 * FX-12 a swap worth far less than it costs, at market prices, is said so, and
 *       from 15% it needs an explicit "swap anyway".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { SwapTxState } from '$lib/sendswap/utils/txState.svelte';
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

const text = (el: HTMLElement | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const dialogText = () => text(document.body);

/** The 12-16 swap: 6 HBD on Magi -> USDC paid out on Ethereum. */
function usdcPayout(gas?: number) {
	const s = new SwapTxState();
	s.from = { coin: Coin.hbd, network: Network.magi };
	s.to = { coin: Coin.usdc, network: Network.ethMainnet };
	s.fromAmount = '6';
	s.toAmount = '3.507871';
	s.expectedOutput = '3507871';
	s.minAmountOut = '3472793';
	s.slippageBps = 100;
	s.toUsername = '0xF434fb109Fb6467e4FC37345c48A8b23F11d329B';
	s.swapTotalFee = '146';
	s.swapBaseFee = '5';
	s.swapClpFee = '141';
	s.swapFeeBps = 401;
	s.evmPayoutGas = gas;
	return s;
}

beforeEach(() => {
	evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
	evmMinWithdrawal.set({ eth: 10_000_000_000_000_000, usdc: 3_000_000 });
});

describe('FX-1: an Ethereum payout shows what arrives', () => {
	it('subtracts the proving fee and the priced gas from the To and Min rows', async () => {
		render(Harness, { txState: usdcPayout(484_051), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Bridge fees/);
		const body = dialogText();
		// With the Altera fee on (a Magi-paid swap, a router call): 3.507871
		// less 25 bps (0.008769) = 3.499102, less 0.15 proving and 0.484051 gas
		// = 2.865051. Without the fee it was 2.87382, what arrived on 12-16.
		expect(body).toMatch(/about 2\.865051/);
		// 3.472793 - floor(0.008681.98) = 3.464112 (the contract floors the
		// fee), - 0.634051 = 2.830061.
		expect(body).toMatch(/2\.830061/);
		expect(body).toMatch(/Altera Fee \(0\.25%\)\s*0\.008769 USDC/);
		// Said once, with its amount: the percentage-only row repeated it.
		expect(body).not.toMatch(/Exchange Fee \(Altera\)/);
		// The fee row: 0.15 + 0.484051.
		expect(body).toMatch(/0\.634051/);
		// The swap output is no longer what the To line promises: the large
		// "To" amount is what arrives.
		const legs = document.querySelectorAll('.leg-amount');
		expect(text(legs[1] as HTMLElement)).toBe('about 2.865051 USDC');
		expect(body).not.toMatch(/3\.507871/);
	});

	it('without a priced gas it says "less Ethereum gas" rather than a number', async () => {
		render(Harness, { txState: usdcPayout(undefined), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Bridge fees/);
		const body = dialogText();
		// 3.499102 (after the Altera fee) - 0.15 proving, and the line under
		// the large amount says the gas still comes off it.
		const legs = document.querySelectorAll('.leg-amount');
		const subs = document.querySelectorAll('.leg-sub');
		expect(text(legs[1] as HTMLElement)).toBe('3.349102 USDC');
		expect(text(subs[1] as HTMLElement)).toMatch(/^Less Ethereum gas/);
		expect(body).toMatch(/\+ gas/);
	});

	it('a swap kept on Magi has no bridge rows', async () => {
		const s = usdcPayout(484_051);
		s.to = { coin: Coin.usdc, network: Network.magi };
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Min amount received/);
		expect(dialogText()).not.toMatch(/Bridge fees/);
		// The quote less the Altera fee: kept on Magi pays it too.
		expect(dialogText()).toMatch(/3\.499102/);
	});
});

describe('Owner 17.12: no price, no dollar figure', () => {
	// The prices here are mocked away (getExchangeRates -> null), as when the
	// feed is down: the drive showed "0.02000000 ETH ≈ $0.00".
	it('says no "$0.00" for an amount that is worth something', async () => {
		const s = usdcPayout(484_051);
		s.to = { coin: Coin.usdc, network: Network.magi };
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Min amount received/);
		await new Promise((r) => setTimeout(r, 200));
		expect(dialogText()).not.toMatch(/\$0\.00/);
		const subs = document.querySelectorAll('.leg-sub');
		expect(text(subs[0] as HTMLElement)).toBe('On Magi');
	});
});

describe("Owner 17.12: Review shows the card's fee rows, as amounts, and their total", () => {
	const rowsOf = () =>
		[...document.querySelectorAll('.swap-layout .row')].map((r) => ({
			label: text(r.querySelector('.row-label') as HTMLElement),
			value: text(r.querySelector('.row-value') as HTMLElement)
		}));

	it('USDC on Ethereum: protocol, slip, Altera, ETH network fee, total = their sum', async () => {
		const s = usdcPayout(484_051);
		s.swapFees = { protocol: '5', slip: '141' };
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await screen.findByText('Total fee');
		const rows = rowsOf();
		const get = (l: string) => rows.find((r) => r.label === l)?.value;
		expect(get('Protocol fee')).toBe('0.000005 USDC');
		expect(get('Slip fee')).toBe('0.000141 USDC');
		// floor(3,507,871 x 25 / 10,000), as the pool takes it
		expect(get('Altera fee (0.25%)')).toBe('0.008769 USDC');
		// 0.15 ZK proof + 0.484051 gas, one fee
		expect(get('ETH network fee')).toBe('0.634051 USDC');
		// 5 + 141 + 8,769 + 634,051
		expect(get('Total fee')).toBe('0.642966 USDC');
		expect(dialogText()).not.toMatch(/Bridge fees|Swap fee|Altera Fee/);
		// The rows sit in the card's order, the total last.
		const labels = rows.map((r) => r.label);
		const i = labels.indexOf('Protocol fee');
		expect(labels.slice(i, i + 5)).toEqual([
			'Protocol fee',
			'Slip fee',
			'Altera fee (0.25%)',
			'ETH network fee',
			'Total fee'
		]);
		// What arrives is unchanged: 3.499102 - 0.634051.
		expect(text(document.querySelectorAll('.leg-amount')[1] as HTMLElement)).toBe(
			'about 2.865051 USDC'
		);
	});

	it('a Bitcoin payout whose fee rate is not read yet says so in the total', async () => {
		const s = new SwapTxState();
		s.from = { coin: Coin.hive, network: Network.hiveMainnet };
		s.to = { coin: Coin.btc, network: Network.btcMainnet };
		s.fromAmount = '300';
		s.toAmount = '0.00016723';
		s.expectedOutput = '16723';
		s.minAmountOut = '16555';
		s.slippageBps = 100;
		s.toUsername = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
		s.swapTotalFee = '160';
		s.swapBaseFee = '27';
		s.swapClpFee = '133';
		s.swapFees = { protocol: '54', slip: '133' };
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await screen.findByText('Total fee');
		const get = (l: string) => rowsOf().find((r) => r.label === l)?.value;
		expect(get('BTC network fee')).toBe('-');
		// 54 + 133 + 41, and the miner fee still to come
		expect(get('Total fee')).toBe('0.00000228 BTC + miner fee');
	});

	it("without the card's fee figures (the older dashboard card) the old rows stay", async () => {
		render(Harness, { txState: usdcPayout(484_051), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Bridge fees/);
		expect(dialogText()).not.toMatch(/Total fee/);
	});
});

describe('FX-3: the fee label is the rate actually charged', () => {
	it('names the quote rate (4.01%), as the card does, not the 0.08% tier', async () => {
		render(Harness, { txState: usdcPayout(484_051), next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Swap fee \(4\.01%\)/);
		expect(dialogText()).not.toMatch(/Protocol fee \(0\.08%\)/);
	});
});

describe('FX-9: the guard notice tells the truth under the parity rule', () => {
	it('says the trade is large against the pool, not that the fee is abnormal', async () => {
		const s = usdcPayout(484_051);
		s.swapFeeBps = 1100;
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Swap blocked to protect you/);
		expect(dialogText()).toMatch(/large enough against the pool/);
		expect(dialogText()).not.toMatch(/abnormally high/);
		expect((await screen.findByRole('button', { name: 'Swap' })).hasAttribute('disabled')).toBe(
			true
		);
	});
});

describe('FX-11: paid from Bitcoin', () => {
	it('settles in about an hour', async () => {
		const s = usdcPayout(484_051);
		s.from = { coin: Coin.btc, network: Network.btcMainnet };
		s.to = { coin: Coin.hive, network: Network.hiveMainnet };
		s.fromAmount = '0.0002';
		s.toAmount = '339.812';
		s.minAmountOut = '336413';
		s.toUsername = 'innopay';
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/Settlement Time/);
		expect(dialogText()).toMatch(/Settlement Time About an hour/);
	});
});

describe('FX-12: a swap worth far less than it costs', () => {
	it('from 15% the Swap button waits for "swap anyway"', async () => {
		const s = usdcPayout(484_051);
		s.valueLossPct = 47;
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/You get about 47% less than you pay, at market prices/);
		const swap = await screen.findByRole('button', { name: 'Swap' });
		expect(swap.hasAttribute('disabled')).toBe(true);
		await fireEvent.click(screen.getByRole('checkbox', { name: /swap anyway/ }));
		await waitFor(() => expect(swap.hasAttribute('disabled')).toBe(false));
	});

	it('between 5% and 15% it warns and lets the swap through', async () => {
		const s = usdcPayout(484_051);
		s.valueLossPct = 8;
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await screen.findByText(/You get about 8% less/);
		expect(screen.queryByRole('checkbox', { name: /swap anyway/ })).toBeNull();
		expect((await screen.findByRole('button', { name: 'Swap' })).hasAttribute('disabled')).toBe(
			false
		);
	});

	it('under 5%, or not measurable, says nothing', async () => {
		for (const v of [2, undefined]) {
			const s = usdcPayout(484_051);
			s.valueLossPct = v;
			const { unmount } = render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
			await screen.findByText(/Min amount received/);
			expect(dialogText()).not.toMatch(/less than you pay/);
			unmount();
		}
	});
});
