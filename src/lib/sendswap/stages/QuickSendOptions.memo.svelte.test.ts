/**
 * Quick send: only HIVE, HBD and staked HBD carry a memo. One that was typed
 * for them must not stay behind the hidden field when the asset is changed:
 * Review showed it, and it was never part of what was signed.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { TransferTxState } from '$lib/sendswap/utils/txState.svelte';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

const LOGIN = {
	status: 'authenticated',
	value: { provider: 'aioha', did: 'hive:innopay', username: 'innopay', address: 'innopay' }
};
vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () => LOGIN
}));
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));

vi.stubGlobal(
	'ResizeObserver',
	class {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
);

const { default: Harness } = await import('$lib/sendswap/testing/WithdrawStageHarness.svelte');
const { default: Stage } = await import('./QuickSendOptions.svelte');

const memoField = () => document.querySelector<HTMLInputElement>('#memo-input');

async function typed(memo: string) {
	const s = new TransferTxState();
	s.from = { coin: Coin.hbd, network: Network.magi };
	s.to = { coin: Coin.hbd, network: Network.magi };
	s.toUsername = 'alice';
	render(Harness, { txState: s, stage: Stage as never, onEditStage: () => {} });
	await waitFor(() => expect(memoField()).toBeTruthy());
	await fireEvent.input(memoField()!, { target: { value: memo } });
	await fireEvent.change(memoField()!);
	expect(s.memo).toBe(memo);
	return s;
}

describe('Quick send: the memo follows the asset', () => {
	it('is dropped for an asset that carries none, and does not come back', async () => {
		const s = await typed('for lunch');
		s.from = { coin: Coin.btc, network: Network.magi };
		await waitFor(() => expect(memoField()).toBeNull());
		expect(s.memo).toBe('');
		s.from = { coin: Coin.hbd, network: Network.magi };
		await waitFor(() => expect(memoField()).toBeTruthy());
		expect(memoField()!.value).toBe('');
		expect(s.memo).toBe('');
	});

	it('stays when both assets carry one', async () => {
		const s = await typed('for lunch');
		s.from = { coin: Coin.hive, network: Network.magi };
		await waitFor(() => expect(s.to?.coin.value).toBe(Coin.hive.value));
		expect(memoField()!.value).toBe('for lunch');
		expect(s.memo).toBe('for lunch');
	});
});
