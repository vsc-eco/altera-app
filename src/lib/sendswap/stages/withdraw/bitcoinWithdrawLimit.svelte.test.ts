/**
 * A Bitcoin withdrawal always carries a fee limit. The field used to say "No
 * limit" when it was empty, and the withdrawal went out with none: the miner fee
 * is set when the bridge sends, so it could take anything up to the amount.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { WithdrawTxState } from '$lib/sendswap/utils/txState.svelte';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

const auth: unknown = {
	status: 'authenticated',
	value: { provider: 'aioha', did: 'hive:alice', username: 'alice', address: 'alice' }
};
vi.mock('$lib/auth/store', () => ({ getAuth: () => () => auth }));
let price: number | null = 80_000;
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null,
	usdPerUnit: async () => {
		if (price === null) throw new Error('no price');
		return price;
	}
}));
let estimate: { feeRate: number; minSats: number; maxSats: number } | null = null;
vi.mock('$lib/magiTransactions/bitcoin/btcFeeEstimate', () => ({
	estimateBtcUnmapFee: async () => estimate
}));
vi.mock('$lib/sendswap/utils/btcAddressGuard', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/sendswap/utils/btcAddressGuard')>()),
	fetchUserBtcDepositAddress: async () => null
}));

const { default: Harness } = await import('$lib/sendswap/testing/WithdrawStageHarness.svelte');
const { default: BitcoinMainnetWithdraw } = await import('./BitcoinMainnetWithdraw.svelte');
const { accountBalance, getDefaultBalance } = await import('$lib/stores/currentBalance');

const limitField = () => document.getElementById('max-fee') as HTMLInputElement;

function mount() {
	const txState = new WithdrawTxState();
	txState.from = { coin: Coin.btc, network: Network.magi };
	txState.to = { coin: Coin.btc, network: Network.btcMainnet };
	render(Harness, { props: { txState, stage: BitcoinMainnetWithdraw, onEditStage: () => {} } });
	return txState;
}
async function amount(value: string) {
	const el = document.querySelector('input[inputmode=decimal]') as HTMLInputElement;
	el.focus();
	await fireEvent.input(el, { target: { value } });
	await fireEvent.change(el, { target: { value } });
	await fireEvent.blur(el);
}

beforeEach(() => {
	price = 80_000;
	estimate = { feeRate: 2, minSats: 288, maxSats: 640 };
	accountBalance.set({
		bal: { ...getDefaultBalance(), btc: 10_000_000 },
		connectedBal: undefined,
		loading: false
	});
});

describe('Bitcoin withdrawal: the fee limit', () => {
	it('left empty: the automatic limit is signed and shown in the field', async () => {
		const s = mount();
		await amount('0.001');
		// 100,000 sats out, 640 of fee: 3 x 640 is the most of the three rules
		await waitFor(() => expect(s.maxFee).toBe(2_000));
		expect(limitField().placeholder).toMatch(/2.?000/);
		expect(document.body.textContent).toContain('your BTC stays on Magi');
	});
	it("the user's own limit replaces it, and clearing it brings it back", async () => {
		const s = mount();
		await amount('0.001');
		await waitFor(() => expect(s.maxFee).toBe(2_000));
		await fireEvent.input(limitField(), { target: { value: '900' } });
		await waitFor(() => expect(s.maxFee).toBe(900));
		await fireEvent.input(limitField(), { target: { value: '' } });
		await waitFor(() => expect(s.maxFee).toBe(2_000));
	});
	it('0 is not a limit the bridge takes: the automatic one stands', async () => {
		const s = mount();
		await amount('0.001');
		await fireEvent.input(limitField(), { target: { value: '0' } });
		await waitFor(() => expect(s.maxFee).toBe(2_000));
	});
	it('neither the fee rate nor a price: half of the amount, never none', async () => {
		price = null;
		estimate = null;
		const s = mount();
		await amount('0.001');
		await waitFor(() => expect(s.maxFee).toBe(50_000));
	});
});
