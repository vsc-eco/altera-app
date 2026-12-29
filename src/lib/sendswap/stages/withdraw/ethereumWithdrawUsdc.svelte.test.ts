/**
 * A USDC withdrawal to Ethereum shows what the bridge really does with it:
 * the gas it takes from the amount, what arrives, what comes back later, and
 * the proving fee on top. On 12-16 a user withdrew 3 USDC and 1.50 arrived;
 * the screen said nothing about it and offered a "Deduct fee from amount" box
 * the bridge ignores for tokens (unmapERC20 never reads deduct_fee).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { WithdrawTxState } from '$lib/sendswap/utils/txState.svelte';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

const EVM_ADDR = '0x784b14d4C61c3b3D1Ef8c1D02123D2a482e6c151';
const auth: unknown = {
	status: 'authenticated',
	value: { provider: 'aioha', did: 'hive:innopay', username: 'innopay', address: 'innopay' }
};
vi.mock('$lib/auth/store', () => ({ getAuth: () => () => auth }));
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));
/** offgridlife's withdrawal of 12-16: the header base fee it was priced at. */
let baseFee: bigint | null = 1_487_474_633n;
vi.mock('$lib/magiTransactions/eth/withdrawFee', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/eth/withdrawFee')>()),
	fetchEthBaseFee: async () => baseFee,
	fetchIsPlainAccount: async () => plainAccount
}));
let plainAccount: boolean | null = true;
/** What the bridge says the gas costs, and the gas the address needs. Unknown and
 *  null: the bridge that is live now, and an address that could not be read. */
let quote: { status: string; fee?: number; wei?: string } = { status: 'unknown' };
let addressGas: number | null = null;
vi.mock('$lib/magiTransactions/eth/payoutFee', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/eth/payoutFee')>()),
	fetchEvmPayoutGas: async () => quote,
	ethPayoutGasLimit: async () => addressGas
}));

const { default: Harness } = await import('$lib/sendswap/testing/WithdrawStageHarness.svelte');
const { default: EthereumWithdraw } = await import('./EthereumWithdraw.svelte');
const {
	accountBalance,
	evmEthGasLimit,
	evmMinWithdrawal,
	evmProofFee,
	evmUsdcGas,
	getDefaultBalance
} = await import('$lib/stores/currentBalance');

const body = () => (document.body.textContent ?? '').replace(/\s+/g, ' ').trim();

function withdrawState(coin: typeof Coin.eth) {
	const s = new WithdrawTxState();
	s.from = { coin, network: Network.magi };
	s.to = { coin, network: Network.ethMainnet };
	return s;
}

async function fill(amountValue: string) {
	const address = document.getElementById('eth-address') as HTMLInputElement;
	await fireEvent.input(address, { target: { value: EVM_ADDR } });
	const amount = document.querySelector('input[inputmode=decimal]') as HTMLInputElement;
	amount.focus();
	await fireEvent.input(amount, { target: { value: amountValue } });
	await fireEvent.change(amount, { target: { value: amountValue } });
	await fireEvent.blur(amount);
}

function mount(coin: typeof Coin.eth) {
	const txState = withdrawState(coin);
	const verdicts: boolean[] = [];
	render(Harness, {
		props: { txState, stage: EthereumWithdraw, onEditStage: (c: boolean) => verdicts.push(c) }
	});
	return { txState, verdicts };
}

beforeEach(() => {
	baseFee = 1_487_474_633n;
	plainAccount = true;
	quote = { status: 'unknown' };
	addressGas = null;
	evmEthGasLimit.set(250_000); // mainnet egl, 17.12
	evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
	evmMinWithdrawal.set({ eth: 10_000_000_000_000_000, usdc: 3_000_000 });
	evmUsdcGas.set({ gasLimit: 200_000, rate: 1_760_000_000n });
	accountBalance.set({
		bal: { ...getDefaultBalance(), eth: 1_000_000_000_000_000_000, usdc: 5_000_000 },
		connectedBal: undefined,
		loading: false
	});
});

describe('USDC withdrawal to Ethereum: the real figures', () => {
	it('has no "Deduct fee from amount" box (the bridge always deducts for USDC)', async () => {
		mount(Coin.usdc);
		await waitFor(() => expect(body()).toContain('Minimum 3 USDC'));
		expect(document.querySelector('input[type=checkbox]')).toBeNull();
		expect(body()).not.toContain('Deduct fee from amount');
	});

	it('still sends deduct_fee true, as before (the payload does not change)', async () => {
		const { txState } = mount(Coin.usdc);
		await fill('3');
		await waitFor(() => expect(txState.evmWithdrawFee).toBeDefined());
		expect(txState.deductFee).toBe(true);
	});

	it("today's settings (200,000 gas, 1,760): 3 USDC shows 1.50 arriving, as on mainnet", async () => {
		const { txState, verdicts } = mount(Coin.usdc);
		await fill('3');
		await waitFor(() => expect(body()).toMatch(/Arrives on Ethereum\s*about 1\.50 USDC/));
		expect(body()).toMatch(/Ethereum gas, taken from the amount\s*about 1\.50 USDC/);
		expect(body()).toMatch(/Proving fee, on top\s*0\.15 USDC/);
		expect(body()).toMatch(/Leaves your Magi balance\s*3\.15 USDC/);
		expect(body()).toMatch(/Gas not burned, back on Magi later\s*about 1\.\d\d USDC/);
		expect(txState.evmWithdrawFee).toMatchObject({
			held: 1_500_000,
			arrives: 1_500_000,
			debit: 3_150_000
		});
		expect(verdicts.at(-1)).toBe(true);
	});

	it('after the proposals (100,000 gas, 1,350): 2.33 arrives', async () => {
		evmUsdcGas.set({ gasLimit: 100_000, rate: 1_350_000_000n });
		const { txState } = mount(Coin.usdc);
		await fill('3');
		await waitFor(() => expect(body()).toMatch(/Arrives on Ethereum\s*about 2\.33 USDC/));
		expect(txState.evmWithdrawFee).toMatchObject({ held: 671_619, arrives: 2_328_381 });
	});

	it('without a base fee: the worst case, never a better figure', async () => {
		baseFee = null;
		mount(Coin.usdc);
		await fill('3');
		await waitFor(() => expect(body()).toMatch(/Arrives on Ethereum\s*at least 1\.50 USDC/));
		expect(body()).toMatch(/at most 1\.50 USDC/);
	});

	it('under the minimum: no figures, no estimate handed to Review', async () => {
		const { txState } = mount(Coin.usdc);
		await fill('2');
		await waitFor(() => expect(body()).toContain('Withdraw at least 3 USDC'));
		expect(body()).not.toContain('Arrives on Ethereum');
		expect(txState.evmWithdrawFee).toBeUndefined();
	});
});

/**
 * ETH: the same figures. The bridge sends it with its 250,000 gas limit (egl)
 * at 2 x base + 2 gwei, from the amount with the box ticked, on top without.
 * Review used to say "No fee" and the full amount arriving either way.
 */
describe('ETH withdrawal to Ethereum: the real figures', () => {
	it('box ticked: the gas comes out of the amount', async () => {
		const { txState } = mount(Coin.eth);
		await fill('0.02');
		// 250,000 x 4.974949266 gwei = 0.0012437373165 ETH
		await waitFor(() =>
			expect(body()).toMatch(/Ethereum gas, taken from the amount\s*about 0\.001244 ETH/)
		);
		expect(body()).toMatch(/Arrives on Ethereum\s*about 0\.018756 ETH/);
		// a plain address burns 21,000 x 3.487 gwei; the rest comes back
		expect(body()).toMatch(/back on Magi later\s*about 0\.00117\d* ETH/);
		expect(body()).toMatch(/Proving fee, on top\s*0\.00005 ETH/);
		expect(body()).toMatch(/Leaves your Magi balance\s*0\.02005 ETH/);
		expect(document.querySelector('input[type=checkbox]')).not.toBeNull();
		expect(txState.deductFee).toBe(true);
		expect(txState.evmWithdrawFee).toMatchObject({ asset: 'eth', held: 1_243_737_316_500_000 });
	});

	it('box cleared: the amount arrives as it is, the gas on top', async () => {
		const { txState } = mount(Coin.eth);
		await fill('0.02');
		await waitFor(() => expect(body()).toContain('Arrives on Ethereum'));
		await fireEvent.click(document.querySelector('input[type=checkbox]') as HTMLInputElement);
		await waitFor(() => expect(body()).toMatch(/Ethereum gas, on top\s*about 0\.001244 ETH/));
		expect(body()).toMatch(/Arrives on Ethereum\s*0\.02 ETH/);
		expect(body()).toMatch(/Leaves your Magi balance\s*about 0\.02129374 ETH\s*What the Ethereum/);
		expect(txState.deductFee).toBe(false);
	});

	it('to a contract: "back later" is the least that returns (it may burn the whole limit)', async () => {
		plainAccount = false;
		mount(Coin.eth);
		await fill('0.02');
		await waitFor(() => expect(body()).toMatch(/back on Magi later\s*about 0\.000372 ETH/));
	});

	it('without a base fee: priced when it is sent, no figure promised', async () => {
		baseFee = null;
		const { txState } = mount(Coin.eth);
		await fill('0.02');
		await waitFor(() =>
			expect(body()).toMatch(/Ethereum gas, taken from the amount\s*priced when it is sent/)
		);
		expect(body()).toMatch(/Arrives on Ethereum\s*the amount less the gas/);
		expect(txState.evmWithdrawFee?.priced).toBe(false);
	});
});

describe('the fee limit and the gas the address needs', () => {
	it('ETH: ten times less gas is held, and the limit on screen is the one signed', async () => {
		addressGas = 25_200;
		const { txState } = mount(Coin.eth);
		await fill('0.02');
		// 25,200 x 4.974949266 gwei; without a price the limit is 3 x that
		await waitFor(() =>
			expect(body()).toMatch(/taken from the amount\s*about 0\.000125 ETH \(at most 0\.00038 ETH\)/)
		);
		expect(body()).toContain('the withdrawal does not go through');
		expect(txState.evmWithdrawFee).toMatchObject({
			gasLimit: 25_200,
			maxFee: '380000000000000'
		});
	});
	it('USDC on a bridge with its own quote: that is held, and the limit is signed in wei', async () => {
		quote = { status: 'priced', fee: 66_224, wei: '43322500000000' };
		const { txState } = mount(Coin.usdc);
		await fill('3');
		await waitFor(() =>
			expect(body()).toMatch(/taken from the amount\s*about \S+ USDC \(at most \S+ USDC\)/)
		);
		expect(body()).toMatch(/Arrives on Ethereum\s*about 2\.93\d* USDC/);
		expect(txState.evmWithdrawFee).toMatchObject({ held: 66_224, heldMax: 200_000 });
		expect(txState.evmWithdrawFee?.maxFee).toMatch(/^13\d{13}$/);
	});
	it('USDC on the bridge that is live now: no limit is signed, and none is claimed', async () => {
		quote = { status: 'priced', fee: 400_000 };
		const { txState } = mount(Coin.usdc);
		await fill('3');
		await waitFor(() => expect(body()).toMatch(/Arrives on Ethereum\s*about 1\.50 USDC/));
		expect(txState.evmWithdrawFee?.maxFee).toBeUndefined();
		expect(body()).not.toContain('does not go through');
	});
});
