/**
 * A swap paid with Bitcoin from a Bitcoin wallet (Leather, Xverse, ...) on the
 * /swap page. Confirming the review must open the "Send Bitcoin" step (deposit
 * address from the mapping bot, then the wallet send), the same flow as the
 * QuickSwap card, and must not call the steps machine's `next` (send()), which
 * has no route for BTC still on L1. Every other swap still goes to `next`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { SwapTxState } from '$lib/sendswap/utils/txState.svelte';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

const BTC_ADDR = 'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5';
const LEATHER = {
	status: 'authenticated',
	value: {
		provider: 'reown',
		did: `did:pkh:bip122:000000000019d6689c085ae165831e93:${BTC_ADDR}`,
		address: BTC_ADDR
	}
};
const KEYCHAIN = {
	status: 'authenticated',
	value: { provider: 'aioha', did: 'hive:innopay', username: 'innopay', address: 'innopay' }
};
const TAPROOT_ADDR = 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297';
const LEATHER_TAPROOT = {
	status: 'authenticated',
	value: {
		provider: 'reown',
		did: `did:pkh:bip122:000000000019d6689c085ae165831e93:${TAPROOT_ADDR}`,
		address: TAPROOT_ADDR
	}
};
let auth: unknown = LEATHER;
vi.mock('$lib/auth/store', () => ({ getAuth: () => () => auth }));
// The bot's address is checked against the BTC contract's vault keys
// (depositAddress.test.ts); this file is about the review flow around it.
vi.mock('$lib/magiTransactions/bitcoin/depositAddress', () => ({
	verifiedBtcDepositAddress: async (_instruction: string, address: string) => address
}));

const sendBtc = vi.fn();
vi.mock('$lib/magiTransactions/bitcoin/walletSend', () => ({
	sendBtcFromConnectedWallet: (p: unknown) => sendBtc(p)
}));

// An ETH payout sizes its recipient's gas from chain state. Not under test here,
// and a fixed value keeps payout_gas_limit assertable.
const gasLimit = vi.fn();
// Only the gas-limit lookup is stubbed: Review also uses the module's pure
// arrival math (payoutArrival) for an Ethereum payout.
vi.mock('$lib/magiTransactions/eth/payoutFee', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/eth/payoutFee')>()),
	ethPayoutGasLimit: (...a: unknown[]) => gasLimit(...a)
}));

// USD readouts on the review are not under test: no price feed here.
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));

// The Hive payout's receiver must exist on Hive before an address is issued.
const getAccounts = vi.fn();
vi.mock('$lib/magiTransactions/dhive', () => ({
	DHive: { database: { getAccounts: (names: string[]) => getAccounts(names) } },
	// Every listed node is asked; here two nodes giving getAccounts' answer.
	hiveAccountAnswers: async (name: string) => {
		const found = (await getAccounts([name])) as unknown[];
		const has = Array.isArray(found) && found.length > 0;
		return { asked: 2, answers: [has, has] };
	}
}));

// refund_to and min_amount_out go into the instruction only once the contract
// that refunds to refund_to is live; the flags are read at call time.
//
// BOTH flags are stubbed. Stubbing only DEPOSIT_SWAP_REFUNDS_ACTIVE left
// BTC_SENDER_REFUNDS_ACTIVE at its real value, so turning that one on sent
// every case in this file down the sender-refunds branch no matter what
// `refundsActive` said — and that branch requires min_amount_out, which
// `swapState` did not set. Every test then stopped at "The quote is not ready
// yet" instead of reaching the Send Bitcoin step. `senderRefunds` is the knob
// for that branch; tests that want it set it.
let refundsActive = false;
let senderRefunds = false;
vi.mock('$lib/constants', async (importOriginal) => {
	const orig = await importOriginal<typeof import('$lib/constants')>();
	return {
		...orig,
		get DEPOSIT_SWAP_REFUNDS_ACTIVE() {
			return refundsActive;
		},
		get BTC_SENDER_REFUNDS_ACTIVE() {
			return senderRefunds;
		}
	};
});

const DEPOSIT = 'bc1qdepositaddressxxxxxxxxxxxxxxxxxxxxxxxxx';
const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

const { default: Harness } = await import('$lib/sendswap/testing/ReviewSwapHarness.svelte');

function swapState(opts: {
	fromNet?: Network;
	from?: Coin;
	to?: Coin;
	toNet?: Network;
	toUsername?: string;
	minAmountOut?: string;
}) {
	const s = new SwapTxState();
	s.from = { coin: opts.from ?? Coin.btc, network: opts.fromNet ?? Network.btcMainnet };
	s.to = { coin: opts.to ?? Coin.hbd, network: opts.toNet ?? Network.hiveMainnet };
	s.fromAmount = '0.0001';
	s.toAmount = '8.643';
	s.toUsername = opts.toUsername ?? 'innopay';
	// Both refund branches refuse an instruction with no min_amount_out, and
	// ReviewSwap now disables Confirm without one, so a fixture that means to
	// reach the deposit step has to carry a quote like the real card does.
	s.minAmountOut = opts.minAmountOut ?? '8000';
	return s;
}

function mappingBotCalls() {
	return fetchMock.mock.calls.filter(([url]) => url === '/api/mapping-bot');
}

beforeEach(() => {
	auth = LEATHER;
	refundsActive = false;
	senderRefunds = false;
	getAccounts.mockReset();
	getAccounts.mockImplementation(async (names: string[]) => names.map((name) => ({ name })));
	sendBtc.mockReset();
	gasLimit.mockReset();
	gasLimit.mockResolvedValue(42_000);
	fetchMock.mockReset();
	fetchMock.mockImplementation(async (url: string) => {
		if (url === '/api/mapping-bot') {
			return new Response(JSON.stringify({ address: DEPOSIT, raw: 'x' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
		return new Response('not in this test', { status: 503 });
	});
});

async function clickSwap() {
	const btn = await screen.findByRole('button', { name: 'Swap' });
	await fireEvent.click(btn);
}

describe('ReviewSwap: swap paid with Bitcoin from a Bitcoin wallet', () => {
	it('opens the Send Bitcoin step with a mapping-bot address instead of calling send()', async () => {
		const next = vi.fn();
		const goHome = vi.fn();
		render(Harness, { txState: swapState({}), next, goHome });
		await screen.findByRole('button', { name: 'Swap' });
		expect(goHome, 'the review opens without bouncing home').not.toHaveBeenCalled();

		await clickSwap();
		expect(next).not.toHaveBeenCalled();

		await screen.findByText('Send with connected wallet');
		const calls = mappingBotCalls();
		expect(calls).toHaveLength(1);
		expect(JSON.parse(calls[0][1].body)).toEqual({
			instruction:
				'swap_to=hive%3Ainnopay&swap_asset_out=hbd&destination_chain=HIVE&beneficiary=hive%3Aaltera.app&ref_bps=25',
			network: 'mainnet'
		});
		expect(screen.getByText(/Do not save this address/)).toBeTruthy();
		expect(screen.getByText(/forwards the swap to/).textContent).toContain('innopay');

		sendBtc.mockResolvedValue('a'.repeat(64));
		await fireEvent.click(screen.getByText('Send with connected wallet'));
		await screen.findByText(/Bitcoin sent/);
		expect(sendBtc, 'wallet sends').toHaveBeenCalledTimes(1);
		expect(sendBtc).toHaveBeenCalledWith({
			amountSats: 10000,
			recipient: DEPOSIT,
			fallbackAddress: BTC_ADDR
		});

		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		expect(goHome, 'goHome calls').toHaveBeenCalledTimes(1);
		expect(next).not.toHaveBeenCalled();
	});

	it('keeps the output on Magi for "Keep on Magi" (own BTC address, no destination_chain)', async () => {
		render(Harness, {
			txState: swapState({ toNet: Network.magi, toUsername: BTC_ADDR }),
			next: vi.fn(),
			goHome: vi.fn()
		});
		await clickSwap();
		await screen.findByText('Send with connected wallet');
		expect(JSON.parse(mappingBotCalls()[0][1].body).instruction).toBe(
			new URLSearchParams({
				swap_to: LEATHER.value.did,
				swap_asset_out: 'hbd',
				beneficiary: 'hive:altera.app',
				ref_bps: '25'
			}).toString()
		);
	});

	it('sends once on a double click and lets the user retry after a wallet rejection', async () => {
		render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();
		const send = await screen.findByText('Send with connected wallet');

		let reject!: (e: Error) => void;
		sendBtc.mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
		await fireEvent.click(send);
		await fireEvent.click(send);
		await waitFor(() => expect(sendBtc).toHaveBeenCalledTimes(1));
		// The wallet module loads lazily; give a second call every chance to land.
		await new Promise((r) => setTimeout(r, 50));
		expect(sendBtc, 'wallet sends after a double click').toHaveBeenCalledTimes(1);

		reject(new Error('User rejected the request'));
		await screen.findByText('User rejected the request');

		sendBtc.mockResolvedValueOnce('b'.repeat(64));
		await fireEvent.click(screen.getByText('Send with connected wallet'));
		await screen.findByText(/Bitcoin sent/);
		expect(sendBtc).toHaveBeenCalledTimes(2);
	});

	it('shows a mapping-bot failure and goes back to the review', async () => {
		fetchMock.mockImplementation(async () => new Response('upstream down', { status: 502 }));
		render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();
		await screen.findByText('Mapping bot error (502): upstream down');
		expect(sendBtc).not.toHaveBeenCalled();
		await fireEvent.click(screen.getByRole('button', { name: 'Back' }));
		await screen.findByRole('button', { name: 'Swap' });
	});

	it('checks the Hive receiver exists before asking for an address', async () => {
		render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();
		await screen.findByText('Send with connected wallet');
		expect(getAccounts).toHaveBeenCalledWith(['innopay']);
	});

	it('refuses a Hive receiver that has no Hive account, without asking the mapping bot', async () => {
		getAccounts.mockResolvedValue([]);
		render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();
		await screen.findByText('There is no Hive account innopay.');
		expect(mappingBotCalls()).toHaveLength(0);
		expect(sendBtc).not.toHaveBeenCalled();
	});

	it('refuses a Hive name kept on Magi that has no Hive account', async () => {
		getAccounts.mockResolvedValue([]);
		render(Harness, {
			txState: swapState({ toNet: Network.magi, toUsername: 'bobb' }),
			next: vi.fn(),
			goHome: vi.fn()
		});
		await clickSwap();
		await screen.findByText('There is no Hive account bobb.');
		expect(getAccounts).toHaveBeenCalledWith(['bobb']);
		expect(mappingBotCalls()).toHaveLength(0);
	});

	it('refuses to issue an address when Hive cannot be asked', async () => {
		getAccounts.mockRejectedValue(new Error('rpc down'));
		render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();
		await screen.findByText('Could not check the Hive account. Try again.');
		expect(mappingBotCalls()).toHaveLength(0);
	});

	it('does not check Hive for a payout kept on Magi', async () => {
		render(Harness, {
			txState: swapState({ toNet: Network.magi, toUsername: BTC_ADDR }),
			next: vi.fn(),
			goHome: vi.fn()
		});
		await clickSwap();
		await screen.findByText('Send with connected wallet');
		expect(getAccounts).not.toHaveBeenCalled();
	});

	/**
	 * A swap paid with Bitcoin has a floor of its own, ten times the bridge's
	 * plain deposit floor, and the amount field shows the bridge's. Reported
	 * 2026-12-09 ("btc from mainnet with a hive login does not generate the
	 * qr"): an amount between the two was accepted the whole way, and the
	 * refusal arrived from inside a dialog that had just promised an address,
	 * with Back as the only way out. It has to be refused on the review, where
	 * the amount is still on screen.
	 */
	it('refuses a swap below the Bitcoin minimum on the review, not in the dialog', async () => {
		const s = swapState({});
		s.fromAmount = '0.00009';
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });

		// Said before Swap is pressed, and Swap cannot be pressed.
		await screen.findByText(/needs at least 0.0001 BTC/);
		const swap = await screen.findByRole('button', { name: 'Swap' });
		expect((swap as HTMLButtonElement).disabled).toBe(true);

		await clickSwap();
		// The deposit dialog never opens, so it never promises an address.
		expect(screen.queryByText(/Send exactly the amount below/)).toBeNull();
		expect(mappingBotCalls()).toHaveLength(0);
	});

	it('with refunds active, refunds go to the sender: own Bitcoin address, quote minimum', async () => {
		refundsActive = true;
		const s = swapState({});
		s.minAmountOut = '8600';
		render(Harness, { txState: s, next: vi.fn(), goHome: vi.fn() });
		await clickSwap();
		await screen.findByText('Send with connected wallet');
		const sent = new URLSearchParams(JSON.parse(mappingBotCalls()[0][1].body).instruction);
		expect(Object.fromEntries(sent)).toEqual({
			swap_to: 'hive:innopay',
			swap_asset_out: 'hbd',
			destination_chain: 'HIVE',
			refund_to: BTC_ADDR,
			// AFFILIATE-HBD-1: the OsaSwap fee, and the floor less it.
			min_amount_out: '8579',
			beneficiary: 'hive:altera.app',
			ref_bps: '25'
		});
	});

	it('refuses a Hive payout to a non-Hive receiver without asking the mapping bot', async () => {
		render(Harness, {
			txState: swapState({ toUsername: BTC_ADDR }),
			next: vi.fn(),
			goHome: vi.fn()
		});
		await clickSwap();
		await screen.findByText('Enter a Hive account to receive on Hive.');
		expect(mappingBotCalls()).toHaveLength(0);
	});
});

describe('ReviewSwap: every other swap still confirms through next()', () => {
	it('Bitcoin wallet, BTC already on Magi', async () => {
		const next = vi.fn();
		render(Harness, {
			txState: swapState({ fromNet: Network.magi, toNet: Network.magi }),
			next,
			goHome: vi.fn()
		});
		await clickSwap();
		expect(next).toHaveBeenCalledTimes(1);
		expect(mappingBotCalls()).toHaveLength(0);
	});

	it('Hive wallet, HBD on Hive to HIVE', async () => {
		auth = KEYCHAIN;
		const next = vi.fn();
		render(Harness, {
			txState: swapState({
				from: Coin.hbd,
				fromNet: Network.hiveMainnet,
				to: Coin.hive,
				toNet: Network.hiveMainnet
			}),
			next,
			goHome: vi.fn()
		});
		await clickSwap();
		expect(next).toHaveBeenCalledTimes(1);
		expect(mappingBotCalls()).toHaveLength(0);
	});

	/**
	 * The quote gate. This route does not go through send(), so it never got
	 * send()'s SWAP_NEEDS_QUOTE_MESSAGE check: Confirm opened the Send Bitcoin
	 * step, which asked for an instruction, which both refund branches refuse
	 * without min_amount_out. The user ended up on a dead step reading "The
	 * quote is not ready yet" with Back as the only way out.
	 */
	describe('without a quote', () => {
		for (const [label, minAmountOut] of [
			['no minimum at all', ''],
			['a minimum of 0 — hasQuoteMinimum accepts it, the instruction does not', '0']
		] as const) {
			it(`disables Confirm and asks for no address: ${label}`, async () => {
				refundsActive = true;
				senderRefunds = true;
				render(Harness, { txState: swapState({ minAmountOut }), next: vi.fn(), goHome: vi.fn() });

				const btn = await screen.findByRole('button', { name: 'Swap' });
				expect(btn, 'Confirm is disabled').toHaveProperty('disabled', true);
				expect(screen.getByText(/Prices have not loaded yet/)).toBeTruthy();

				// Belt and braces: clicking it anyway must not open the step.
				await fireEvent.click(btn);
				expect(mappingBotCalls(), 'no deposit address requested').toHaveLength(0);
				expect(screen.queryByText('Send with connected wallet')).toBeNull();
			});
		}

		it('a quote lets the same swap through', async () => {
			refundsActive = true;
			senderRefunds = true;
			render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
			const btn = await screen.findByRole('button', { name: 'Swap' });
			expect(btn).toHaveProperty('disabled', false);
			await fireEvent.click(btn);
			await screen.findByText('Send with connected wallet');
			expect(mappingBotCalls()).toHaveLength(1);
		});
	});

	/**
	 * BTC on Bitcoin -> ETH/USDC on Ethereum: the route BTC_SENDER_REFUNDS_ACTIVE
	 * turns on. Driven here with a faked Bitcoin wallet login rather than a real
	 * one, so the instruction the mapping bot receives is pinned without a wallet
	 * or any BTC. The contract side of the same rule is
	 * TestSenderRefund_TaprootSenderIsNotPaidOutOnEthereum in utxo-mapping.
	 */
	describe('paid out on Ethereum', () => {
		const ETH_RECIPIENT = '0x1111111111111111111111111111111111111111';

		beforeEach(() => {
			refundsActive = true;
			senderRefunds = true;
		});

		it('USDC: swap_to is the 0x address as a DID, destination_chain ETH, no gas limit', async () => {
			render(Harness, {
				txState: swapState({
					to: Coin.usdc,
					toNet: Network.ethMainnet,
					toUsername: ETH_RECIPIENT,
					minAmountOut: '3000000'
				}),
				next: vi.fn(),
				goHome: vi.fn()
			});
			await clickSwap();
			await screen.findByText('Send with connected wallet');

			const calls = mappingBotCalls();
			expect(calls).toHaveLength(1);
			const params = new URLSearchParams(JSON.parse(calls[0][1].body).instruction);
			expect(Object.fromEntries(params)).toEqual({
				swap_to: `did:pkh:eip155:1:${ETH_RECIPIENT}`,
				swap_asset_out: Coin.usdc.value,
				destination_chain: 'ETH',
				refund_to: BTC_ADDR,
				min_amount_out: '2992500',
				beneficiary: 'hive:altera.app',
				ref_bps: '25'
			});
			// An ERC-20 payout carries no gas for its recipient.
			expect(gasLimit).not.toHaveBeenCalled();
		});

		it('ETH: carries payout_gas_limit for its recipient', async () => {
			render(Harness, {
				txState: swapState({
					to: Coin.eth,
					toNet: Network.ethMainnet,
					toUsername: ETH_RECIPIENT,
					minAmountOut: '5000000000000000'
				}),
				next: vi.fn(),
				goHome: vi.fn()
			});
			await clickSwap();
			await screen.findByText('Send with connected wallet');

			const params = new URLSearchParams(JSON.parse(mappingBotCalls()[0][1].body).instruction);
			expect(params.get('destination_chain')).toBe('ETH');
			expect(params.get('payout_gas_limit')).toBe('42000');
			expect(gasLimit).toHaveBeenCalledTimes(1);
		});

		it('the address carries the minimum of the press, also when the pool moves meanwhile', async () => {
			let answer: (gas: number) => void = () => {};
			gasLimit.mockReturnValue(new Promise((r) => (answer = r)));
			const txState = swapState({
				to: Coin.eth,
				toNet: Network.ethMainnet,
				toUsername: ETH_RECIPIENT,
				minAmountOut: '5000000000000000'
			});
			render(Harness, { txState, next: vi.fn(), goHome: vi.fn() });
			await clickSwap();
			await waitFor(() => expect(gasLimit).toHaveBeenCalled());
			txState.minAmountOut = '1';
			await tick();
			answer(42_000);
			await screen.findByText('Send with connected wallet');

			const params = new URLSearchParams(JSON.parse(mappingBotCalls()[0][1].body).instruction);
			// 5000000000000000 less the 0.25% OsaSwap fee.
			expect(params.get('min_amount_out')).toBe('4987500000000000');
		});

		it('a Taproot sender is refused before any address is issued', async () => {
			auth = LEATHER_TAPROOT;
			render(Harness, {
				txState: swapState({
					to: Coin.usdc,
					toNet: Network.ethMainnet,
					toUsername: ETH_RECIPIENT,
					minAmountOut: '3000000'
				}),
				next: vi.fn(),
				goHome: vi.fn()
			});
			await clickSwap();
			await screen.findByText(/not bc1p Taproot/);
			expect(
				mappingBotCalls(),
				'no deposit address for a sender that cannot be repaid'
			).toHaveLength(0);
		});

		it('a Hive payout from the same Taproot sender is still fine', async () => {
			auth = LEATHER_TAPROOT;
			render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
			await clickSwap();
			await screen.findByText('Send with connected wallet');
			expect(mappingBotCalls()).toHaveLength(1);
		});
	});

	/**
	 * BTC as a source from a login that cannot sign Bitcoin. The deposit address
	 * is what funds the swap and the user pays it from anywhere, so the flow
	 * never needed the wallet — but it was gated on one, and a Hive or EVM user
	 * picking BTC reached nothing at all.
	 */
	describe('paid with BTC from a login that is not a Bitcoin wallet', () => {
		beforeEach(() => {
			auth = KEYCHAIN;
			refundsActive = true;
			senderRefunds = true;
		});

		/**
		 * The wallet need not be the login. A Hive user with Leather or Xverse
		 * in the same browser was being told to copy an address and pay it by
		 * hand, for a wallet one click away — so the wallet route is offered
		 * to them too, connected for this transfer alone
		 * (bitcoin/sideBtcWallet.ts). Paying by hand stays beside it: the
		 * address is the point, and it can be paid from a phone or an exchange.
		 */
		it('issues a deposit address and offers a Bitcoin wallet beside it', async () => {
			render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
			await clickSwap();

			expect(await screen.findByText(/Deposit address/)).toBeTruthy();
			expect(screen.getByText('Send with a Bitcoin wallet')).toBeTruthy();
			expect(screen.getByText("I'll send manually")).toBeTruthy();
			// Not THIS login's wallet: it has none that can sign Bitcoin.
			expect(screen.queryByText('Send with connected wallet')).toBeNull();
			expect(mappingBotCalls()).toHaveLength(1);
		});

		/**
		 * A Hive login has no Bitcoin address, so `refundTo` is `hive:<name>`,
		 * which is not one the contract can pay BTC back to. The sender-refunds
		 * branch drops it rather than sending it, and the contract refunds the
		 * address that SENT the BTC once the bot proves it. The instruction must
		 * therefore carry no refund_to at all — never the hive: name, which would
		 * put a refund on a Magi balance instead of back on Bitcoin.
		 */
		it('the connected Hive account as the receiver is not asked about (it signed in)', async () => {
			getAccounts.mockRejectedValue(new Error('rpc down'));
			render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
			await clickSwap();
			expect(await screen.findByText(/Deposit address/)).toBeTruthy();
			expect(getAccounts).not.toHaveBeenCalled();
			expect(mappingBotCalls()).toHaveLength(1);
		});

		it('kept on Magi for the connected Hive account: not asked about, even with Hive down', async () => {
			getAccounts.mockRejectedValue(new Error('rpc down'));
			render(Harness, {
				txState: swapState({ toNet: Network.magi, toUsername: 'innopay' }),
				next: vi.fn(),
				goHome: vi.fn()
			});
			await clickSwap();
			expect(await screen.findByText(/Deposit address/)).toBeTruthy();
			expect(getAccounts).not.toHaveBeenCalled();
		});

		it('another Hive name kept on Magi is still checked', async () => {
			getAccounts.mockResolvedValue([]);
			render(Harness, {
				txState: swapState({ toNet: Network.magi, toUsername: 'bobb' }),
				next: vi.fn(),
				goHome: vi.fn()
			});
			await clickSwap();
			await screen.findByText('There is no Hive account bobb.');
			expect(getAccounts).toHaveBeenCalledWith(['bobb']);
			expect(mappingBotCalls()).toHaveLength(0);
		});

		it('sends no refund_to: the contract pays the proven sender instead', async () => {
			render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
			await clickSwap();
			await screen.findByText(/Deposit address/);

			const params = new URLSearchParams(JSON.parse(mappingBotCalls()[0][1].body).instruction);
			expect(params.get('refund_to')).toBeNull();
			expect(params.get('swap_to')).toBe('hive:innopay');
			expect(params.get('min_amount_out')).toBeTruthy();
		});

		/**
		 * These users have no `refund_to` fallback at all, so the proven sender is
		 * the only route a refund can take — and they are the ones most likely to
		 * pay out of an exchange, whose withdrawal cannot be traced to them. The
		 * warning has to say so, not just the general "send from your own wallet".
		 */
		it('warns that the proven sender is the only route a refund can take', async () => {
			render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
			await clickSwap();
			await screen.findByText(/Deposit address/);
			expect(screen.getByText(/no second address to fall back on/)).toBeTruthy();
			expect(screen.getByText(/Do not send from an exchange/)).toBeTruthy();
		});

		it('a Bitcoin wallet login still gets the wallet send', async () => {
			auth = LEATHER;
			render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
			await clickSwap();
			expect(await screen.findByText('Send with connected wallet')).toBeTruthy();
		});
	});

	it('a Bitcoin wallet login is not told that, because it has a fallback', async () => {
		auth = LEATHER;
		refundsActive = true;
		senderRefunds = true;
		render(Harness, { txState: swapState({}), next: vi.fn(), goHome: vi.fn() });
		await clickSwap();
		await screen.findByText('Send with connected wallet');
		expect(screen.queryByText(/no second address to fall back on/)).toBeNull();
		// The general sender guidance still shows for everyone.
		expect(screen.getByText(/goes back to the address that sent it/)).toBeTruthy();
	});
});
