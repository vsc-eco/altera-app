/**
 * send() and a flow's onSubmit report failures by returning an Error, but some
 * paths throw. A throw used to leave `waiting` true for good: the "Waiting for
 * signature" overlay stayed up with no message. It must clear and show why.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { SwapTxState } from '$lib/sendswap/utils/txState.svelte';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

vi.mock('$lib/auth/store', () => ({
	getAuth: () => () => ({ status: 'authenticated', value: { provider: 'reown', did: 'x' } })
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
const send = vi.fn();
vi.mock('$lib/sendswap/utils/sendUtils', () => ({
	send: (...a: unknown[]) => send(...a),
	getTxSessionId: () => 'session'
}));

const { default: Harness } = await import('$lib/sendswap/testing/StepsMachineHarness.svelte');

function state() {
	const s = new SwapTxState();
	// Sourced from Magi: BTC on Bitcoin is refused before `send()` is reached
	// (it has no deposit-then-swap path), and these tests are about what the
	// overlay does when send() itself fails, so the pair has to be signable.
	s.from = { coin: Coin.btc, network: Network.magi };
	s.to = { coin: Coin.hbd, network: Network.hiveMainnet };
	s.fromAmount = '0.0001';
	s.toAmount = '8.643';
	s.toUsername = 'innopay';
	return s;
}

async function submit() {
	await fireEvent.click(screen.getByRole('button', { name: 'go' })); // options -> review
	await fireEvent.click(screen.getByRole('button', { name: 'go' })); // review -> submit
}

describe('StepsMachine: a send that throws', () => {
	it('clears the waiting overlay and shows the error (send())', async () => {
		send.mockRejectedValueOnce(
			new Error('VSC does not currently support going from BTC Mainnet to Hive Mainnet')
		);
		render(Harness, { txState: state() });
		await submit();
		await waitFor(() => expect(screen.getByTestId('waiting').textContent).toBe('idle'));
		expect(send).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId('status').textContent).toBe(
			'VSC does not currently support going from BTC Mainnet to Hive Mainnet'
		);
	});

	it('clears the waiting overlay and shows the error (onSubmit)', async () => {
		const onSubmit = vi.fn().mockRejectedValue(new Error('wallet went away'));
		render(Harness, { txState: state(), onSubmit });
		await submit();
		await waitFor(() => expect(screen.getByTestId('waiting').textContent).toBe('idle'));
		expect(onSubmit).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId('status').textContent).toBe('wallet went away');
	});

	it('a cancel ends the payment it was pressed for, not every later one', async () => {
		send.mockReset().mockReturnValue(new Promise(() => {}));
		render(Harness, { txState: state() });
		await submit();
		await fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
		await fireEvent.click(screen.getByRole('button', { name: 'go' }));
		expect(send).toHaveBeenCalledTimes(2);
		expect(send.mock.calls[0][4].aborted).toBe(true);
		expect(send.mock.calls[1][4].aborted).toBe(false);
	});

	it('the end of a cancelled payment changes nothing for the next one, unless it was sent', async () => {
		const end: { ok: (v: unknown) => void; no: (e: Error) => void }[] = [];
		send.mockReset().mockImplementation(() => new Promise((ok, no) => end.push({ ok, no })));
		render(Harness, { txState: state() });
		await submit();
		for (let i = 1; i <= 2; i++) {
			await fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
			await fireEvent.click(screen.getByRole('button', { name: 'go' }));
		}
		send.mock.calls[0][3]('User rejected', true);
		end[0].ok(new Error('User rejected'));
		end[1].no(new Error('wallet closed'));
		await new Promise((r) => setTimeout(r, 20));
		expect(screen.getByTestId('waiting').textContent).toBe('waiting');
		expect(screen.getByTestId('status').textContent).toBe('');
		await fireEvent.click(screen.getByRole('button', { name: 'go' }));
		expect(send).toHaveBeenCalledTimes(3); // no third press while one is open
		end[2].no(new Error('no'));
		await waitFor(() => expect(screen.getByTestId('waiting').textContent).toBe('idle'));
		expect(screen.getByTestId('status').textContent).toBe('no');
	});

	it('still waits while a send is pending, then records the tx', async () => {
		let resolve!: (v: { id: string }) => void;
		send.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
		render(Harness, { txState: state() });
		await submit();
		expect(screen.getByTestId('waiting').textContent).toBe('waiting');
		resolve({ id: 'tx1' });
		await waitFor(() => expect(screen.getByTestId('waiting').textContent).toBe('idle'));
	});
});
