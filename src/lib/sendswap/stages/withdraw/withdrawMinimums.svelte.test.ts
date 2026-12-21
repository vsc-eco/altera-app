/**
 * The withdraw screens and the bridge floors.
 *
 * Both screens used to accept any positive amount and let the contract refuse
 * it: ETH under 0.01 came back "below minimum ETH withdrawal", and BTC under
 * the dust limit "amount below dust threshold", each after the user had filled
 * in an address and pressed through Review. These tests pin the two things
 * that fixes: the figure is on the field before anything is typed, and the
 * stage will not report itself complete while the amount is under it.
 *
 * `editStage` is the only honest assertion for the second half — it is what
 * StepsMachine reads to enable the button, so a test that watched the button
 * would be testing StepsMachine instead.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { WithdrawTxState } from '$lib/sendswap/utils/txState.svelte';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

const EVM_ADDR = '0xF434fb109Fb6467e4FC37345c48A8b23F11d329B';
const BTC_ADDR = 'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5';

/** A Hive login: it can hold ETH and BTC on Magi and withdraw either. */
let auth: unknown = {
	status: 'authenticated',
	value: { provider: 'aioha', did: 'hive:innopay', username: 'innopay', address: 'innopay' }
};
vi.mock('$lib/auth/store', () => ({ getAuth: () => () => auth }));

// The BTC screen asks the chain for the user's own deposit address (to refuse
// withdrawing to it) and for a fee estimate. Neither is under test.
vi.mock('$lib/sendswap/utils/btcAddressGuard', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/sendswap/utils/btcAddressGuard')>()),
	fetchUserBtcDepositAddress: async () => null
}));
let feeEstimate: { feeRate: number; minSats: number; maxSats: number } | null = null;
vi.mock('$lib/magiTransactions/bitcoin/btcFeeEstimate', () => ({
	estimateBtcUnmapFee: async () => feeEstimate
}));

// Both screens price the amount in USD, and CoinAmount.convertTo fetches a
// RELATIVE '/api/cryptoprices'. jsdom gives it no origin to resolve against, so
// the fetch rejects with ERR_INVALID_URL — after the test has finished, which
// makes it an unhandled rejection rather than a failure. Every test still
// passed; `vitest run` exited 1 anyway, which is what turned the CI gate red.
// Same seam the deposit-stage tests use.
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));

const { default: Harness } = await import('$lib/sendswap/testing/WithdrawStageHarness.svelte');
const { default: EthereumWithdraw } = await import('./EthereumWithdraw.svelte');
const { default: BitcoinMainnetWithdraw } = await import('./BitcoinMainnetWithdraw.svelte');
const { accountBalance, evmMinWithdrawal, evmProofFee, getDefaultBalance } = await import(
	'$lib/stores/currentBalance'
);

/** Rendered text wraps; compare on collapsed whitespace. */
const body = () => (document.body.textContent ?? '').replace(/\s+/g, ' ').trim();

function withdrawState(coin: typeof Coin.eth) {
	const s = new WithdrawTxState();
	s.from = { coin, network: Network.magi };
	s.to = { coin, network: coin === Coin.btc ? Network.btcMainnet : Network.ethMainnet };
	return s;
}

/**
 * Type into the stage's amount field.
 *
 * The full focus/input/change/blur sequence, as EthereumDeposit's tests do:
 * the field is a zag-js number input, which commits on change and blur rather
 * than on every keystroke, so firing `input` alone leaves the component
 * holding its old value and every assertion below passes for the wrong reason.
 */
async function typeAmount(value: string) {
	const amount = document.querySelector('input[inputmode=decimal]') as HTMLInputElement | null;
	expect(amount, 'an amount input is on screen').toBeTruthy();
	amount!.focus();
	await fireEvent.input(amount!, { target: { value } });
	await fireEvent.change(amount!, { target: { value } });
	await fireEvent.blur(amount!);
}

beforeEach(() => {
	feeEstimate = null;
	evmProofFee.set({ eth: 0, usdc: 0 });
	evmMinWithdrawal.set({ eth: 10_000_000_000_000_000, usdc: 10_000_000 });
	// Plenty on Magi, so "insufficient balance" is never the reason a stage
	// refuses: the minimum has to be. The store holds the balance under `bal`,
	// so a flat object here reads as all-zero and every positive case fails on
	// the balance check instead of proving anything about minimums.
	accountBalance.set({
		bal: {
			...getDefaultBalance(),
			btc: 100_000_000,
			eth: 1_000_000_000_000_000_000,
			usdc: 1_000_000_000
		},
		connectedBal: undefined,
		loading: false
	});
});

describe('Ethereum withdraw: the bridge floor is 0.01 ETH', () => {
	it('names the figure before anything is typed', async () => {
		render(Harness, {
			props: { txState: withdrawState(Coin.eth), stage: EthereumWithdraw, onEditStage: () => {} }
		});
		await waitFor(() => expect(body()).toContain('Minimum 0.01 ETH'));
	});

	it('refuses to advance under it, and says what it would cost', async () => {
		const verdicts: boolean[] = [];
		render(Harness, {
			props: {
				txState: withdrawState(Coin.eth),
				stage: EthereumWithdraw,
				onEditStage: (c: boolean) => verdicts.push(c)
			}
		});
		const address = document.getElementById('eth-address') as HTMLInputElement;
		await fireEvent.input(address, { target: { value: EVM_ADDR } });
		await typeAmount('0.009');
		await waitFor(() => expect(body()).toContain('Withdraw at least 0.01 ETH'));
		expect(verdicts.at(-1), 'the stage is not complete under the floor').toBe(false);
	});

	it('advances at the floor exactly', async () => {
		const verdicts: boolean[] = [];
		render(Harness, {
			props: {
				txState: withdrawState(Coin.eth),
				stage: EthereumWithdraw,
				onEditStage: (c: boolean) => verdicts.push(c)
			}
		});
		const address = document.getElementById('eth-address') as HTMLInputElement;
		await fireEvent.input(address, { target: { value: EVM_ADDR } });
		await typeAmount('0.01');
		await waitFor(() => expect(verdicts.at(-1)).toBe(true));
		expect(body()).not.toContain('Withdraw at least');
	});

	/**
	 * USDC's floor is in its registry entry. Until that has been read the
	 * screen must refuse rather than fall back to ETH's figure or to zero —
	 * the same rule the deposit page follows, for the same reason.
	 */
	it('USDC with no registry figure yet: refuses and says so', async () => {
		evmMinWithdrawal.set({ eth: 10_000_000_000_000_000, usdc: null });
		const verdicts: boolean[] = [];
		render(Harness, {
			props: {
				txState: withdrawState(Coin.usdc),
				stage: EthereumWithdraw,
				onEditStage: (c: boolean) => verdicts.push(c)
			}
		});
		const address = document.getElementById('eth-address') as HTMLInputElement;
		await fireEvent.input(address, { target: { value: EVM_ADDR } });
		await typeAmount('50');
		await waitFor(() => expect(body()).toContain('not known yet'));
		expect(verdicts.at(-1)).toBe(false);
	});
});

describe('Bitcoin withdraw: the dust floor, and again after the fee', () => {
	it('names the figure before anything is typed', async () => {
		render(Harness, {
			props: {
				txState: withdrawState(Coin.btc),
				stage: BitcoinMainnetWithdraw,
				onEditStage: () => {}
			}
		});
		await waitFor(() => expect(body()).toContain('Minimum 0.00000547 BTC'));
	});

	it('refuses 400 sats: under the dust limit the contract rejects outright', async () => {
		const verdicts: boolean[] = [];
		render(Harness, {
			props: {
				txState: withdrawState(Coin.btc),
				stage: BitcoinMainnetWithdraw,
				onEditStage: (c: boolean) => verdicts.push(c)
			}
		});
		const address = document.getElementById('btc-address') as HTMLInputElement;
		await fireEvent.input(address, { target: { value: BTC_ADDR } });
		await typeAmount('0.000004');
		await waitFor(() => expect(body()).toContain('Withdraw at least 0.00000547 BTC'));
		expect(verdicts.at(-1)).toBe(false);
	});

	/**
	 * The case the screen could not see before: 1,000 sats is a valid request,
	 * and with the fee coming out of it the bridge would be left sending dust,
	 * which the contract refuses with a different error. Only reachable with a
	 * fee estimate in hand.
	 */
	it('refuses an amount the fee would eat, when the fee comes out of it', async () => {
		feeEstimate = { feeRate: 5, minSats: 600, maxSats: 800 };
		const verdicts: boolean[] = [];
		render(Harness, {
			props: {
				txState: withdrawState(Coin.btc),
				stage: BitcoinMainnetWithdraw,
				onEditStage: (c: boolean) => verdicts.push(c)
			}
		});
		const address = document.getElementById('btc-address') as HTMLInputElement;
		await fireEvent.input(address, { target: { value: BTC_ADDR } });
		await typeAmount('0.00001');
		const deduct = await screen.findByRole('checkbox', { name: /Deduct fee/i });
		await fireEvent.click(deduct);
		await waitFor(() => expect(body()).toContain('under the 547-sat minimum'));
		expect(verdicts.at(-1)).toBe(false);
	});

	it('the same amount is fine with the fee added on top', async () => {
		feeEstimate = { feeRate: 5, minSats: 600, maxSats: 800 };
		const verdicts: boolean[] = [];
		render(Harness, {
			props: {
				txState: withdrawState(Coin.btc),
				stage: BitcoinMainnetWithdraw,
				onEditStage: (c: boolean) => verdicts.push(c)
			}
		});
		const address = document.getElementById('btc-address') as HTMLInputElement;
		await fireEvent.input(address, { target: { value: BTC_ADDR } });
		await typeAmount('0.00001');
		await waitFor(() => expect(verdicts.at(-1)).toBe(true));
		expect(body()).not.toContain('under the 547-sat minimum');
	});
});
