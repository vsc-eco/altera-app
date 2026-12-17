/**
 * The receipt after a withdrawal: no Altera fee (only a swap pays it; the
 * fee-on change of 12-16 showed 0.25% on every withdrawal), and for USDC to
 * Ethereum about what arrives, not the whole amount.
 */
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { WithdrawTxState, SwapTxState } from '$lib/sendswap/utils/txState.svelte';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
import { usdcWithdrawFee, ethWithdrawFee } from '$lib/magiTransactions/eth/withdrawFee';

vi.mock('$lib/auth/store', () => ({
	getAuth: () => () => ({
		status: 'authenticated',
		value: { provider: 'aioha', did: 'hive:innopay', username: 'innopay', address: 'innopay' }
	})
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));

const { default: Harness } = await import('$lib/sendswap/testing/CompleteHarness.svelte');
const body = () => (document.body.textContent ?? '').replace(/\s+/g, ' ').trim();

function withdrawal(coin: typeof Coin.usdc, to: typeof Network.ethMainnet, amount: string) {
	const s = new WithdrawTxState();
	s.from = { coin, network: Network.magi };
	s.to = { coin, network: to };
	s.fromAmount = amount;
	s.toAmount = amount;
	s.toUsername = '0x784b14d4C61c3b3D1Ef8c1D02123D2a482e6c151';
	return s;
}

describe('Complete: withdrawals', () => {
	it('a HIVE withdrawal shows no Altera fee', async () => {
		render(Harness, { txState: withdrawal(Coin.hive, Network.hiveMainnet, '10') });
		expect(body()).not.toMatch(/Altera Fee/);
	});

	it('a USDC withdrawal to Ethereum: no Altera fee, about what arrives', async () => {
		const s = withdrawal(Coin.usdc, Network.ethMainnet, '3');
		s.evmWithdrawFee = usdcWithdrawFee(
			3_000_000,
			3_000_000,
			150_000,
			100_000,
			1_350_000_000n,
			1_487_474_633n
		);
		render(Harness, { txState: s });
		expect(body()).not.toMatch(/Altera Fee/);
		expect(body()).toMatch(/about 2\.328381 USDC/);
	});

	it('a swap still shows its Altera fee', async () => {
		const s = new SwapTxState();
		s.from = { coin: Coin.hbd, network: Network.magi };
		s.to = { coin: Coin.usdc, network: Network.magi };
		s.fromAmount = '6';
		s.toAmount = '3.499102';
		s.expectedOutput = '3507871';
		render(Harness, { txState: s });
		expect(body()).toMatch(/Altera Fee \(0\.25%\)/);
	});

	it('an ETH withdrawal: about what arrives with the box ticked, the amount without', async () => {
		const s = withdrawal(Coin.eth, Network.ethMainnet, '0.02');
		s.evmWithdrawFee = ethWithdrawFee(
			20_000_000_000_000_000,
			0,
			250_000,
			1_487_474_633n,
			true,
			true
		);
		const { unmount } = render(Harness, { txState: s });
		expect(body()).toMatch(/about 0\.018756262683500000 ETH/);
		unmount();
		const t = withdrawal(Coin.eth, Network.ethMainnet, '0.02');
		t.evmWithdrawFee = ethWithdrawFee(
			20_000_000_000_000_000,
			0,
			250_000,
			1_487_474_633n,
			false,
			true
		);
		render(Harness, { txState: t });
		expect(body()).toMatch(/0\.020000000000000000 ETH/);
		expect(body()).not.toMatch(/about 0\.0187/);
	});
});

/**
 * A swap paid out on Ethereum to the login's own wallet: the receipt said the
 * swap's output (3.239626 USDC) while the bridge's proving fee and gas come out
 * of it, as the card and Review already say (FX-1).
 */
describe('Complete: a swap paid out on Ethereum', () => {
	function swapToEth(coin: typeof Coin.usdc, toAmount: string) {
		const s = new SwapTxState();
		s.from = { coin: Coin.hbd, network: Network.magi };
		s.to = { coin, network: Network.ethMainnet };
		s.fromAmount = '6';
		s.toAmount = toAmount;
		s.toUsername = 'innopay';
		return s;
	}

	it('shows about what arrives, after the proving fee and the gas the card priced', async () => {
		const { evmProofFee } = await import('$lib/stores/currentBalance');
		evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
		const s = swapToEth(Coin.usdc, '3.239626');
		s.evmPayoutGas = 371_289;
		render(Harness, { txState: s });
		// 3,239,626 - 150,000 - 371,289 = 2,718,337
		expect(body()).toMatch(/about 2\.718337 USDC/);
		expect(body()).not.toMatch(/3\.239626 USDC/);
	});

	it('gas not priced: the amount sent, "less Ethereum gas", no figure promised', async () => {
		const { evmProofFee } = await import('$lib/stores/currentBalance');
		evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
		render(Harness, { txState: swapToEth(Coin.usdc, '3.239626') });
		expect(body()).toMatch(/3\.089626 USDC less Ethereum gas/);
	});

	it('a swap kept on Magi is unchanged', async () => {
		const s = new SwapTxState();
		s.from = { coin: Coin.hbd, network: Network.magi };
		s.to = { coin: Coin.hive, network: Network.magi };
		s.fromAmount = '1';
		s.toAmount = '3.03';
		s.toUsername = 'innopay';
		render(Harness, { txState: s });
		expect(body()).toMatch(/3\.03\d* HIVE/);
		expect(body()).not.toMatch(/less Ethereum gas|about/);
	});
});
