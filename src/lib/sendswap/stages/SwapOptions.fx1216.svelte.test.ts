/**
 * The swap card, for the 12-16 fixes found driving dev.alterawallet.com:
 *
 * FX-4 a BTC payout whose minimum, less the contract's miner fee, is under the
 *      546-sat dust line is refused by the BTC contract ("amount too small to
 *      cover fees"), so the card stops it before Review.
 * FX-5 a custom token (Magi only) can be paid to someone else: the router
 *      settles to any Magi recipient, so "Send to address" is not disabled.
 * FX-6 mainnet to mainnet by default, Magi behind Advanced. With Advanced off the pickers offer mainnet
 *      chains only; a pair already on Magi turns Advanced on, unremembered.
 *
 * The real SwapOptions with only its data sources stubbed.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/svelte';

const h = vi.hoisted(() => ({
	auth: {
		status: 'authenticated',
		value: { did: 'hive:alice', username: 'alice', provider: 'aioha' } as Record<string, unknown>
	},
	pools: {} as Record<string, unknown>,
	calls: [] as string[],
	state: null as unknown,
	btcFee: { feeRate: 10, minSats: 2_500, maxSats: 3_500 }
}));
h.pools = {
	'HIVE/HBD': {
		contractId: 'pool-hive-hbd',
		asset0: 'hive',
		asset1: 'hbd',
		reserve0: 1_000_000_000n,
		reserve1: 250_000_000n
	},
	'BTC/HBD': {
		contractId: 'pool-btc-hbd',
		asset0: 'btc',
		asset1: 'hbd',
		reserve0: 100_000_000n,
		reserve1: 90_000_000n
	},
	'HBD/USDC': {
		contractId: 'pool-hbd-usdc',
		asset0: 'hbd',
		asset1: 'usdc',
		reserve0: 100_000_000n,
		reserve1: 100_000_000_000n
	},
	'TKN/HBD': {
		contractId: 'pool-tkn-hbd',
		asset0: 'tkn',
		asset1: 'hbd',
		reserve0: 10_000_000n,
		reserve1: 50_000_000n
	}
};

const token = {
	symbol: 'tkn',
	label: 'TKN',
	name: 'Test token',
	decimals: 3,
	contractId: 'vsc1TestToken',
	poolContractId: 'pool-tkn-hbd',
	routerRegistered: true
};

vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () => h.auth
}));
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));
vi.mock('$lib/tokens/customTokens', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/tokens/customTokens')>()),
	fetchCustomTokens: async () => [token]
}));
vi.mock('$lib/magiTransactions/bitcoin/btcFeeEstimate', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/bitcoin/btcFeeEstimate')>()),
	estimateBtcUnmapFee: async () => h.btcFee,
	fetchBtcBaseFeeRate: async () => h.btcFee.feeRate
}));
// The bridge's payout gas, as getInfo priced it for a 12-16 swap.
vi.mock('$lib/magiTransactions/eth/payoutFee', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/eth/payoutFee')>()),
	fetchEvmPayoutGas: async () => ({ status: 'priced', fee: 484_051 })
}));
vi.mock('$lib/pools/swapCalc', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/pools/swapCalc')>();
	return {
		...real,
		fetchTypedPoolDepths: vi.fn(async (a: string, b: string) => {
			h.calls.push(`${a}/${b}`);
			const p = h.pools[`${a.toUpperCase()}/${b.toUpperCase()}`];
			return p ? { ...(p as object) } : null;
		})
	};
});
vi.mock('$lib/sendswap/utils/txState.svelte', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/sendswap/utils/txState.svelte')>();
	return { ...real, useSwapState: () => h.state };
});

const { SwapTxState } = await import('$lib/sendswap/utils/txState.svelte');
const { Coin, Network } = await import('$lib/sendswap/utils/sendOptions');
const { customTokenCoin } = await import('$lib/tokens/customTokens');
const { default: SwapOptions } = await import('./SwapOptions.svelte');
const { evmProofFee, evmMinWithdrawal } = await import('$lib/stores/currentBalance');

const until = async (cond: () => boolean, ms = 20_000) => {
	const t0 = Date.now();
	while (!cond()) {
		if (Date.now() - t0 > ms) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 25));
	}
};

type Side = { coin: unknown; network: unknown };
function mount(from: Side, to: Side, amount = '') {
	const st = new SwapTxState();
	st.from = from as never;
	st.to = to as never;
	st.fromAmount = amount;
	h.state = st;
	const editStage = vi.fn();
	render(SwapOptions, { props: { editStage } as never });
	return { st, editStage };
}

const advancedBox = () => screen.getByRole('checkbox', { name: 'Advanced' }) as HTMLInputElement;
/** Open Advanced if it is not already (so develop is judged with its panel shown too). */
async function ensureAdvanced() {
	await new Promise((r) => setTimeout(r, 300));
	if (!advancedBox().checked) await fireEvent.click(advancedBox());
	await waitFor(() => expect(advancedBox().checked).toBe(true));
}
const body = () => (document.body.textContent ?? '').replace(/\s+/g, ' ');
/** Open the From (0) or To (1) token picker. */
const openPicker = (i: 0 | 1) =>
	fireEvent.click(document.querySelectorAll('.token-selector-btn')[i] as HTMLElement);
const chipLabels = () =>
	[...document.querySelectorAll('.token-chip')].map((b) => (b.textContent ?? '').trim());
const networkCards = () =>
	[...document.querySelectorAll('.network-card-name')].map((n) => (n.textContent ?? '').trim());

beforeEach(() => {
	localStorage.clear();
});
afterEach(() => {
	cleanup();
	h.calls.length = 0;
	h.auth = {
		status: 'authenticated',
		value: { did: 'hive:alice', username: 'alice', provider: 'aioha' }
	};
});

describe('FX-6: Magi is behind Advanced', () => {
	it('a mainnet pair opens with Advanced off and stays off', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(false);
	});

	it('Advanced off: the From picker offers no Magi card and no Custom chip', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		await openPicker(0);
		await waitFor(() => expect(chipLabels().length).toBeGreaterThan(0));
		expect(chipLabels().some((l) => /Custom/.test(l))).toBe(false);
		// BTC is the current source and has more than one chain only with Magi.
		expect(networkCards()).not.toContain('Magi Network');
	});

	it('Advanced on: the same picker offers Magi and the Custom chip', async () => {
		localStorage.setItem('swap-advanced', '1');
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 600));
		await openPicker(0);
		await waitFor(() => expect(networkCards()).toContain('Magi Network'));
		await waitFor(() => expect(chipLabels().some((l) => /Custom/.test(l))).toBe(true));
	});

	it('Advanced off: the To picker settles HIVE on Hive only', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		await openPicker(1);
		await waitFor(() => expect(chipLabels().length).toBeGreaterThan(0));
		const hive = [...document.querySelectorAll('.token-chip')].find((b) =>
			/^HIVE/.test((b.textContent ?? '').trim())
		) as HTMLElement;
		await fireEvent.click(hive);
		await waitFor(() =>
			expect((h.state as InstanceType<typeof SwapTxState>).to?.coin.value).toBe('hive')
		);
		expect((h.state as InstanceType<typeof SwapTxState>).to?.network.value).toBe(
			Network.hiveMainnet.value
		);
	});

	it('a stored pair on Magi turns Advanced on without remembering it', async () => {
		mount(
			{ coin: Coin.hbd, network: Network.magi },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await waitFor(() => expect(advancedBox().checked).toBe(true));
		expect(localStorage.getItem('swap-advanced')).not.toBe('1');
		// The selection itself is not rewritten.
		expect((h.state as InstanceType<typeof SwapTxState>).from?.network.value).toBe(
			Network.magi.value
		);
	});

	it('turning Advanced off moves a Magi source to its mainnet', async () => {
		mount(
			{ coin: Coin.hbd, network: Network.magi },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await waitFor(() => expect(advancedBox().checked).toBe(true));
		await fireEvent.click(advancedBox());
		await waitFor(() => expect(advancedBox().checked).toBe(false));
		expect((h.state as InstanceType<typeof SwapTxState>).from?.network.value).toBe(
			Network.hiveMainnet.value
		);
	});
});

describe('FX-6: turning Advanced off lands on a mainnet the login can use', () => {
	it('a Bitcoin-wallet login with ETH on Magi: the source goes to BTC on Bitcoin, Advanced stays off', async () => {
		h.auth = {
			status: 'authenticated',
			value: {
				did: 'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				provider: 'reown'
			}
		};
		mount(
			{ coin: Coin.eth, network: Network.magi },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await waitFor(() => expect(advancedBox().checked).toBe(true));
		await fireEvent.click(advancedBox());
		await new Promise((r) => setTimeout(r, 300));
		const st = h.state as InstanceType<typeof SwapTxState>;
		expect(st.from?.network.value).not.toBe(Network.magi.value);
		expect(advancedBox().checked).toBe(false);
	});

	it('a Hive login paying out ETH on Ethereum: the payout stays on Ethereum', async () => {
		mount(
			{ coin: Coin.hbd, network: Network.magi },
			{ coin: Coin.eth, network: Network.ethMainnet }
		);
		await waitFor(() => expect(advancedBox().checked).toBe(true));
		await fireEvent.click(advancedBox());
		await new Promise((r) => setTimeout(r, 300));
		const st = h.state as InstanceType<typeof SwapTxState>;
		expect(st.from?.network.value).toBe(Network.hiveMainnet.value);
		expect(st.to?.network.value).toBe(Network.ethMainnet.value);
		expect(advancedBox().checked).toBe(false);
	});
});

describe('FX-5: a custom token can be paid to someone else', () => {
	it('"Send to address" is enabled for a Magi-only output', async () => {
		mount(
			{ coin: Coin.hbd, network: Network.magi },
			{ coin: customTokenCoin(token), network: Network.magi }
		);
		await ensureAdvanced();
		await waitFor(() => expect(body()).toMatch(/Send to address/));
		const card = [...document.querySelectorAll('button.dest-card')].find((b) =>
			/Send to address/.test(b.textContent ?? '')
		) as HTMLButtonElement;
		expect(card.disabled).toBe(false);
		await fireEvent.click(card);
		await waitFor(() => expect(card.classList.contains('selected')).toBe(true));
		expect(body()).toMatch(/Pay someone else on Magi/);
	});
});

describe('FX-4: a BTC payout under the dust line is stopped on the card', () => {
	it('10 HIVE -> BTC on Bitcoin: blocked, with the reason', async () => {
		const { st, editStage } = mount(
			{ coin: Coin.hive, network: Network.magi },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		st.fromAmount = '10';
		st.toUsername = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
		await until(() => !!st.minAmountOut);
		// 10 HIVE ~ 2.5 HBD ~ 2,750 sats; less the 2,500-sat fee is under 546.
		expect(Number(st.minAmountOut)).toBeLessThan(2_500 + 546);
		await waitFor(() => expect(body()).toMatch(/Too small to send on Bitcoin/));
		expect(editStage).not.toHaveBeenLastCalledWith(true);
		// The floor under the amount counts the miner fee: 547 + 2,500 sats,
		// never the bare 547 that the quote above it already clears.
		expect(body()).toMatch(/Minimum 0\.00003047 BTC/);
		expect(body()).not.toMatch(/Minimum 0\.00000547 BTC/);
	});

	it('a payout well above dust is not blocked', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.magi },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		st.fromAmount = '1000';
		await until(() => !!st.minAmountOut);
		await new Promise((r) => setTimeout(r, 300));
		expect(Number(st.minAmountOut)).toBeGreaterThan(2_500 + 546);
		expect(body()).not.toMatch(/Too small to send on Bitcoin/);
	});
});

describe('FX-1: the card says what arrives on Ethereum', () => {
	it('6 HBD -> USDC on Ethereum: arrival = output - 0.15 proving - 0.484051 gas', async () => {
		const wallet = '0xF434fb109Fb6467e4FC37345c48A8b23F11d329B';
		h.auth = {
			status: 'authenticated',
			value: { did: `did:pkh:eip155:1:${wallet}`, address: wallet, provider: 'reown' }
		};
		evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
		evmMinWithdrawal.set({ eth: 10_000_000_000_000_000, usdc: 3_000_000 });
		const { st } = mount(
			{ coin: Coin.hbd, network: Network.magi },
			{ coin: Coin.usdc, network: Network.ethMainnet }
		);
		await until(() => h.calls.length > 0);
		await new Promise((r) => setTimeout(r, 300));
		await ensureAdvanced();
		st.fromAmount = '6';
		await until(() => !!st.minAmountOut && !!st.expectedOutput);
		await waitFor(() => expect(body()).toMatch(/Arrives on Ethereum/));
		expect(body()).toMatch(/Bridge fees/);
		const row = [...document.querySelectorAll('*')].find(
			(e) => e.children.length > 0 && /^Arrives on Ethereum/.test((e.textContent ?? '').trim())
		);
		const shown = Number(((row?.textContent ?? '').match(/about ([0-9.]+)/) ?? [])[1]);
		// The router pays out what the pool sent it, which is after the Altera
		// fee (25 bps of the output, a Magi-paid swap is a router call).
		const e = BigInt(st.expectedOutput!);
		const afterFee = Number(e - (e * 25n) / 10000n);
		const want = (afterFee - 150_000 - 484_051) / 1e6;
		expect(Math.abs(shown - want)).toBeLessThan(2e-6);
		// And right under the big "You receive" number, not only in the rows.
		const line = document.querySelector('.section-arrives')?.textContent ?? '';
		expect(line).toMatch(/^Arrives on Ethereum: about /);
		expect(Number((line.match(/about ([0-9.]+)/) ?? [])[1])).toBeCloseTo(want, 5);
		// Review reads the same priced gas.
		expect(st.evmPayoutGas).toBe(484_051);
	});
});

describe('FX-6: the Hive-source notice points at Magi only where Magi is offered', () => {
	const evmLogin = () => {
		h.auth = {
			status: 'authenticated',
			value: {
				did: 'did:pkh:eip155:1:0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
				address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
				provider: 'reown'
			}
		};
	};

	it('Advanced off: no "pick Magi above" (the pickers list no Magi), Advanced named instead', async () => {
		evmLogin();
		mount(
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await waitFor(() => expect(body()).toMatch(/is paid from a Hive account/));
		expect(advancedBox().checked).toBe(false);
		expect(body()).not.toMatch(/pick Magi above/);
		expect(body()).toMatch(/or turn on Advanced to swap the HBD you hold on Magi/);
	});

	it('Advanced on: the Magi row is in the picker, so the notice points at it', async () => {
		evmLogin();
		localStorage.setItem('swap-advanced', '1');
		mount(
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await waitFor(() => expect(body()).toMatch(/is paid from a Hive account/));
		expect(advancedBox().checked).toBe(true);
		expect(body()).toMatch(/or pick Magi above to swap the HBD you hold on Magi/);
	});
});

describe('FX-6: a flip with Advanced off never settles the payout on Magi', () => {
	it('a Bitcoin wallet flips BTC <- HIVE: HIVE stays on Hive and asks for an address; flipping back pays the wallet', async () => {
		h.auth = {
			status: 'authenticated',
			value: {
				did: 'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				provider: 'reown'
			}
		};
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(false);
		expect(body()).toMatch(/To bc1qar0s.*\(you\) · Mainnet/);

		await fireEvent.click(screen.getByRole('button', { name: 'Swap token positions' }));
		await waitFor(() => expect(st.to?.coin.value).toBe(Coin.hive.value));
		await new Promise((r) => setTimeout(r, 300));
		expect(st.to?.network.value).toBe(Network.hiveMainnet.value);
		expect(advancedBox().checked).toBe(false);
		expect(body()).toMatch(/To not set yet · Mainnet/);

		await fireEvent.click(screen.getByRole('button', { name: 'Swap token positions' }));
		await waitFor(() => expect(st.to?.coin.value).toBe(Coin.btc.value));
		await new Promise((r) => setTimeout(r, 300));
		expect(st.to?.network.value).toBe(Network.btcMainnet.value);
		expect(body()).toMatch(/To bc1qar0s.*\(you\) · Mainnet/);
	});
});

describe('FX-1: the big "You receive" number is the expected output', () => {
	it('100 HIVE -> HBD on Hive: the big number is the quote less the Altera fee, as the row', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		st.fromAmount = '100';
		await until(() => !!st.minAmountOut);
		await new Promise((r) => setTimeout(r, 300));
		// HBD has 3 decimals. Paid from Hive = a router call: the fee is charged.
		const e = BigInt(st.expectedOutput!);
		const afterFee = e - (e * 25n) / 10000n;
		expect(BigInt(Math.round(Number(st.toAmount) * 1000))).toBe(afterFee);
		await waitFor(() => expect(body()).toMatch(/Exchange fee[^%]*0\.25%/i));
	});

	/**
	 * Paid on Bitcoin, the swap is started by the BTC bridge, whose router
	 * instruction carries no beneficiary/ref_bps: no Altera fee is charged, so
	 * none may be taken off the figures or shown.
	 */
	it('BTC paid on Bitcoin -> HIVE on Hive: no Altera fee, the bridge starts it', async () => {
		const { st } = mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		st.fromAmount = '0.001';
		await until(() => !!st.minAmountOut);
		await new Promise((r) => setTimeout(r, 300));
		expect(BigInt(Math.round(Number(st.toAmount) * 1000))).toBe(BigInt(st.expectedOutput!));
		expect(body()).not.toMatch(/Exchange fee[^%]*0\.25%/i);
	});
});

/**
 * Owner 12-16: "basic non advanced swap literally is missing an address
 * field". With Advanced off a payout the login cannot receive read "To not
 * set yet" and the only way to type an address was Advanced, which also
 * brings in Magi. The field is now on the card.
 */
describe('the simple card has an address field', () => {
	const field = () => screen.queryByRole('textbox', { name: 'Recipient address' });

	it('Hive login, HIVE on Hive -> BTC on Bitcoin: the field is on the card, Advanced stays off', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(false);
		const box = await screen.findByRole('textbox', { name: 'Recipient address' });
		expect(box.getAttribute('placeholder')).toMatch(/Bitcoin/i);
		// The wallet cannot be paid on Bitcoin: no way back to it is offered.
		expect(screen.queryByRole('button', { name: 'Send to my wallet' })).toBeNull();

		await fireEvent.input(box, { target: { value: 'not-an-address' } });
		await waitFor(() =>
			expect(document.querySelector('.recipient-field .dest-error')).not.toBeNull()
		);

		await fireEvent.input(box, { target: { value: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' } });
		await waitFor(() => expect(body()).toMatch(/To bc1qar0s/));
		expect(document.querySelector('.recipient-field .dest-error')).toBeNull();
		expect(advancedBox().checked).toBe(false);
		expect(st.to?.network.value).toBe(Network.btcMainnet.value);
	});

	it('Hive login, HIVE -> HBD on Hive: own wallet by default, the field on request, and back', async () => {
		mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(field()).toBeNull();
		expect(body()).toMatch(/To alice \(you\)/);

		await fireEvent.click(screen.getByRole('button', { name: 'Send to another address' }));
		expect(await screen.findByRole('textbox', { name: 'Recipient address' })).toBeTruthy();
		expect(advancedBox().checked).toBe(false);

		await fireEvent.click(screen.getByRole('button', { name: 'Send to my wallet' }));
		await waitFor(() => expect(field()).toBeNull());
		expect(body()).toMatch(/To alice \(you\)/);
	});
});

describe('an Ethereum payout address must pass its checksum', () => {
	// The same address with its last digit's case flipped: the 20 bytes match,
	// but a checksum that fails is how a wrong digit shows, so it is refused.
	const good = '0xF434fb109Fb6467e4FC37345c48A8b23F11d329B';
	const bad = '0xF434fb109Fb6467e4FC37345c48A8b23F11d329b';

	it('Hive login, HBD on Hive -> USDC on Ethereum: a mixed-case address with a bad checksum is refused', async () => {
		evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
		evmMinWithdrawal.set({ eth: 10_000_000_000_000_000, usdc: 3_000_000 });
		mount(
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			{ coin: Coin.usdc, network: Network.ethMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		const box = await screen.findByRole('textbox', { name: 'Recipient address' });
		const error = () => document.querySelector('.recipient-field .dest-error')?.textContent ?? '';

		await fireEvent.input(box, { target: { value: bad } });
		await waitFor(() => expect(error()).toMatch(/checksum does not match/));

		await fireEvent.input(box, { target: { value: good } });
		await waitFor(() => expect(error()).toBe(''));

		// No checksum at all (all lower case) is not a failed one.
		await fireEvent.input(box, { target: { value: good.toLowerCase() } });
		await waitFor(() => expect(error()).toBe(''));
	});
});

describe('the simple card says why a payout under the bridge minimum cannot go', () => {
	it('Hive login, 1 HBD on Hive -> USDC on Ethereum, Advanced off: the minimum withdrawal is stated', async () => {
		evmProofFee.set({ eth: 50_000_000_000_000, usdc: 150_000 });
		evmMinWithdrawal.set({ eth: 10_000_000_000_000_000, usdc: 3_000_000 });
		const { st } = mount(
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			{ coin: Coin.usdc, network: Network.ethMainnet }
		);
		await until(() => h.calls.length > 0);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(false);
		st.fromAmount = '1';
		await until(() => !!st.minAmountOut);
		await waitFor(() =>
			expect(body()).toMatch(
				/A payout on Ethereum needs at least 3 USDC after the bridge's proving fee/
			)
		);
	});
});
