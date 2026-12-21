/**
 * The swap card, for the 12-16 fixes found driving dev.alterawallet.com:
 *
 * FX-4 a BTC payout whose minimum, less the contract's miner fee, is under the
 *      546-sat dust line is refused by the BTC contract ("amount too small to
 *      cover fees"), so the card stops it before Review.
 * FX-5 a custom token (Magi only) can be paid to someone else: the router
 *      settles to any Magi recipient, so "Send to address" is not disabled.
 * FX-6 mainnet to mainnet by default, Magi behind Advanced. With Advanced off
 *      the pickers offer mainnet chains only — except the custom tokens, which
 *      have no mainnet form and so are pickable either way, without the pick
 *      turning Advanced on (owner 21.12). A native pair already on Magi does
 *      NOT turn it on either. Advanced itself IS remembered between visits.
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
/** The address field: empty until typed, never the login (owner 17.12). */
const recipientValue = () =>
	(screen.getByRole('textbox', { name: 'Recipient address' }) as HTMLTextAreaElement).value;
/** "on Bitcoin" on the Buy panel: where the output settles. With Advanced on
 *  the chain line is a switch (owner 19.12), so read the segment in force. */
const chainOf = (i: 0 | 1) => {
	const sec = document.querySelectorAll('.swap-section')[i];
	const on = sec?.querySelector('.chain-seg button.active');
	if (on) return `on ${(on.textContent ?? '').trim()}`;
	return sec?.querySelector('.section-chain')?.textContent ?? '';
};
const buyChain = () => chainOf(1);
const sellChain = () => chainOf(0);
/** The chains a half offers in its header switch; empty with Advanced off. */
const chainSwitch = (i: 0 | 1) =>
	[
		...(document.querySelectorAll('.swap-section')[i]?.querySelectorAll('.chain-seg button') ?? [])
	].map((b) => (b.textContent ?? '').trim());
/** Open Advanced if it is not already (so develop is judged with its panel shown too). */
async function ensureAdvanced() {
	await new Promise((r) => setTimeout(r, 300));
	if (!advancedBox().checked) await fireEvent.click(advancedBox());
	await waitFor(() => expect(advancedBox().checked).toBe(true));
}
const body = () => (document.body.textContent ?? '').replace(/\s+/g, ' ');
const sellInput = () => document.querySelectorAll('.swap-section')[0].querySelector('input')!;
const buyInput = () => document.querySelectorAll('.swap-section')[1].querySelector('input')!;
/** Type into an amount field as a user does: focus, then the text. */
async function typeInto(input: HTMLInputElement, value: string) {
	input.focus();
	await fireEvent.input(input, { target: { value } });
}
/** A pair with Magi in it is picked with Advanced on, as a user does: the
 *  card always opens with Advanced off and off Magi (owner 17.12). */
/** The card's fee rows (owner 17.12), as label, amount and dollars. */
function feeRows() {
	return [...document.querySelectorAll('.swap-fees .fee-row')].map((r) => {
		const spans = r.querySelectorAll('.stack > span');
		return {
			label: (r.querySelector('.label')?.textContent ?? '').replace(/\?.*$/s, '').trim(),
			value: (spans[0]?.textContent ?? '').trim(),
			usd: spans[1]?.textContent?.trim() ?? null
		};
	});
}
const feeRow = (label: string) => feeRows().find((r) => r.label === label);
/** The shown fee rows add up to the shown total, to the last digit. */
function expectRowsAddUp(decimals: number) {
	const rows = feeRows();
	const total = rows.find((r) => r.label === 'Total fee');
	expect(total, 'a Total fee row').toBeTruthy();
	const n = (v: string, i = 0) =>
		BigInt(((v.match(/[0-9,]+\.[0-9]+/g) ?? [])[i] ?? '0').replace(/[,.]/g, ''));
	const fees = rows.filter((r) => r !== total && r.value !== 'Free' && r.value !== '-');
	expect(fees.length).toBeGreaterThanOrEqual(2);
	const lo = fees.reduce((a, r) => a + n(r.value), 0n);
	expect(n(total!.value), 'low or only total').toBe(lo);
	if (total!.value.startsWith('~')) {
		const hi = fees.reduce((a, r) => a + n(r.value, r.value.startsWith('~') ? 1 : 0), 0n);
		expect(n(total!.value, 1), 'high total').toBe(hi);
	}
	for (const r of rows) {
		// A fee of nothing reads "0 HBD", not "0.000 HBD" (owner 17.12).
		if (r.value === 'Free' || r.value === '-' || /^0 /.test(r.value)) continue;
		const frac = (r.value.match(/\.([0-9]+)/) ?? [])[1] ?? '';
		expect(frac.length, `${r.label} decimals`).toBe(decimals);
	}
}

async function pickWithAdvanced(st: { from?: unknown; to?: unknown }, from?: Side, to?: Side) {
	await ensureAdvanced();
	if (from) st.from = from as never;
	if (to) st.to = to as never;
	await new Promise((r) => setTimeout(r, 300));
}
/** Open the From (0) or To (1) token picker. */
const openPicker = (i: 0 | 1) =>
	fireEvent.click(document.querySelectorAll('.token-selector-btn')[i] as HTMLElement);
const chipLabels = () =>
	[...document.querySelectorAll('.token-chip')].map((b) => (b.textContent ?? '').trim());
const sectionLabels = () =>
	[...document.querySelectorAll('.dialog-section-label')].map((n) => (n.textContent ?? '').trim());
const networkCards = () =>
	[...document.querySelectorAll('.network-card-name')].map((n) => (n.textContent ?? '').trim());
/** The TKN row in the signed-in "Magi tokens" list. */
const magiTokenRow = () =>
	[...document.querySelectorAll('.network-card')].find((b) =>
		/TKN/.test(b.textContent ?? '')
	) as HTMLElement;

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

	it('Advanced off: the From picker offers no Magi card, but lists Magi tokens', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		await openPicker(0);
		await waitFor(() => expect(chipLabels().length).toBeGreaterThan(0));
		// A custom token has no mainnet form, so the switch cannot make it
		// mainnet-first — only unreachable. It is offered either way (owner
		// 21.12).
		await waitFor(() => expect(sectionLabels()).toContain('Magi tokens'));
		expect(body()).toContain('TKN');
		// There is no "Custom" category chip to drill into any more.
		expect(chipLabels().some((l) => /^Custom$/.test(l))).toBe(false);
		// BTC is the current source and has more than one chain only with Magi,
		// so the gate still holds for everything the switch covers.
		expect(networkCards()).not.toContain('Magi Network');
	});

	it('signed in: the Magi tokens section is a list with balances, not chips', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		await openPicker(0);
		await waitFor(() => expect(sectionLabels()).toContain('Magi tokens'));
		// The row carries the token's full name and what the reader holds of it.
		await waitFor(() => expect(networkCards()).toContain('TKN'));
		expect(body()).toContain('Test token');
		expect(body()).toContain('available');
		expect(chipLabels()).not.toContain('TKN');
	});

	it('signed out: the same section falls back to chips', async () => {
		h.auth = { status: 'unauthenticated', value: {} as Record<string, unknown> };
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		await openPicker(0);
		await waitFor(() => expect(sectionLabels()).toContain('Magi tokens'));
		// No balance to show, so the list earns no room.
		await waitFor(() => expect(chipLabels()).toContain('TKN'));
		expect(networkCards()).not.toContain('TKN');
	});

	it('picking a Magi token with Advanced off takes it, and leaves Advanced off', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(false);
		await openPicker(0);
		await waitFor(() => expect(networkCards()).toContain('TKN'));
		await fireEvent.click(magiTokenRow());
		// Magi is its only chain, so the chain step is skipped and the source
		// lands there — with the switch untouched (owner 21.12).
		await waitFor(() =>
			expect((h.state as InstanceType<typeof SwapTxState>).from?.coin.value).toBe('tkn')
		);
		expect((h.state as InstanceType<typeof SwapTxState>).from?.network.value).toBe(
			Network.magi.value
		);
		// And it STAYS: the leave-Magi effect must not drag it back off a tick
		// after the dialog closed.
		await new Promise((r) => setTimeout(r, 300));
		expect((h.state as InstanceType<typeof SwapTxState>).from?.coin.value).toBe('tkn');
		expect(advancedBox().checked).toBe(false);
		expect(localStorage.getItem('altera-swap-advanced')).toBe(null);
	});

	it('picking a Magi token as the OUTPUT settles on Magi, Advanced still off', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(false);
		await openPicker(1);
		await waitFor(() => expect(networkCards()).toContain('TKN'));
		await fireEvent.click(magiTokenRow());
		await waitFor(() =>
			expect((h.state as InstanceType<typeof SwapTxState>).to?.coin.value).toBe('tkn')
		);
		expect((h.state as InstanceType<typeof SwapTxState>).to?.network.value).toBe(
			Network.magi.value
		);
		await new Promise((r) => setTimeout(r, 300));
		expect((h.state as InstanceType<typeof SwapTxState>).to?.coin.value).toBe('tkn');
		expect((h.state as InstanceType<typeof SwapTxState>).to?.network.value).toBe(
			Network.magi.value
		);
		expect(advancedBox().checked).toBe(false);
	});

	it('a custom token survives turning Advanced on and off again', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		await openPicker(0);
		await waitFor(() => expect(networkCards()).toContain('TKN'));
		await fireEvent.click(magiTokenRow());
		await waitFor(() =>
			expect((h.state as InstanceType<typeof SwapTxState>).from?.coin.value).toBe('tkn')
		);
		// `leaveMagi` moves a GATED Magi selection to its mainnet; a custom
		// token has none, and the switch no longer gates it, so switching off
		// is not a reason to throw the pick away (owner 21.12).
		await ensureAdvanced();
		await fireEvent.click(advancedBox());
		await waitFor(() => expect(advancedBox().checked).toBe(false));
		await new Promise((r) => setTimeout(r, 300));
		expect((h.state as InstanceType<typeof SwapTxState>).from?.coin.value).toBe('tkn');
		expect((h.state as InstanceType<typeof SwapTxState>).from?.network.value).toBe(
			Network.magi.value
		);
	});

	it('the chain step puts PAID FROM between the chips and the Magi tokens', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		// Two chains to choose between is what opens the step at all, which on
		// the source side means Magi plus Hive — so, Advanced.
		await ensureAdvanced();
		await openPicker(0);
		await waitFor(() => expect(chipLabels()).toContain('HIVE'));
		const hive = [...document.querySelectorAll('.token-chip')].find(
			(b) => (b.textContent ?? '').trim() === 'HIVE'
		) as HTMLElement;
		await fireEvent.click(hive);
		await waitFor(() => expect(sectionLabels()).toContain('PAID FROM'));
		// The chains answer the chip row directly above them (owner 21.12);
		// with the Magi tokens in between they read as a list of the chains the
		// chips had just asked about.
		expect(sectionLabels()).toEqual(['Native assets', 'PAID FROM', 'Magi tokens']);
		const order = [...document.querySelectorAll('.token-chip, .dialog-section-label')].map((n) =>
			(n.textContent ?? '').trim()
		);
		expect(order.indexOf('Native assets')).toBeLessThan(order.indexOf('HIVE'));
		expect(order.indexOf('HIVE')).toBeLessThan(order.indexOf('PAID FROM'));
		expect(order.indexOf('PAID FROM')).toBeLessThan(order.indexOf('Magi tokens'));
		// Pill-sized rows for the tokens, the roomier card for the chains
		// (owner 21.12) — the tokens are the chip row continued, so they must
		// not out-weigh the chips they sit under.
		const lists = [...document.querySelectorAll('.network-cards')];
		expect(lists.length).toBe(2);
		expect(lists[0].classList.contains('compact')).toBe(false);
		expect(lists[1].classList.contains('compact')).toBe(true);
	});

	it('both halves of the list are named, in the same voice', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		await openPicker(0);
		await waitFor(() => expect(chipLabels().length).toBeGreaterThan(0));
		// "Magi tokens" named one half and left the other looking like the list
		// itself (owner 21.12). Same element, so the same styling.
		expect(sectionLabels()).toEqual(['Native assets', 'Magi tokens']);
		const labels = [...document.querySelectorAll('.dialog-section-label')];
		expect(labels[0].className).toBe(labels[1].className);
	});

	it('the token step carries no ALL ASSETS heading and no hint', async () => {
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		await openPicker(0);
		await waitFor(() => expect(chipLabels().length).toBeGreaterThan(0));
		// Nothing was ever listed under them on this step, so on a phone they
		// labelled an empty box down to the navigation bar (owner 21.12).
		expect(sectionLabels()).not.toContain('ALL ASSETS');
		expect(body()).not.toContain('Select a token to see your available balances');
		// And the step sizes to its content instead of the full-height sheet.
		expect(document.querySelector('.dialog-content.token-step')).not.toBeNull();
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

	it('a stored pair on Magi opens with Advanced off, moved to its mainnet (owner 17.12)', async () => {
		mount(
			{ coin: Coin.hbd, network: Network.magi },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await waitFor(() =>
			expect((h.state as InstanceType<typeof SwapTxState>).from?.network.value).toBe(
				Network.hiveMainnet.value
			)
		);
		expect((h.state as InstanceType<typeof SwapTxState>).from?.coin.value).toBe('hbd');
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(false);
	});

	it('Advanced is remembered: the next visit opens with it on (owner 21.12)', async () => {
		const pair = [
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		] as const;
		mount(...pair);
		await ensureAdvanced();
		cleanup();
		mount(...pair);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(true);
	});

	it('switching Advanced off is remembered too: the next visit opens plain', async () => {
		const pair = [
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		] as const;
		mount(...pair);
		await ensureAdvanced();
		await fireEvent.click(advancedBox());
		await waitFor(() => expect(advancedBox().checked).toBe(false));
		cleanup();
		mount(...pair);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(false);
	});

	it('a browser that never touched it still opens with Advanced off', async () => {
		localStorage.clear();
		mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(false);
	});

	it('Advanced remembered on: a stored Magi pair is left on Magi', async () => {
		localStorage.setItem('altera-swap-advanced', 'true');
		mount(
			{ coin: Coin.hbd, network: Network.magi },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(true);
		// `leaveMagi` only fires with Advanced off, so the pair the reader came
		// back for survives instead of being moved to HBD on Hive.
		expect((h.state as InstanceType<typeof SwapTxState>).from?.network.value).toBe(
			Network.magi.value
		);
	});

	it('turning Advanced off moves a Magi source to its mainnet', async () => {
		const { st } = mount(
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await pickWithAdvanced(st, { coin: Coin.hbd, network: Network.magi });
		expect(st.from?.network.value).toBe(Network.magi.value);
		expect(advancedBox().checked).toBe(true);
		await fireEvent.click(advancedBox());
		await waitFor(() => expect(advancedBox().checked).toBe(false));
		expect((h.state as InstanceType<typeof SwapTxState>).from?.network.value).toBe(
			Network.hiveMainnet.value
		);
	});
});

describe("Advanced: each half's chain is a switch where its chain text stands (owner 19.12)", () => {
	it('Advanced off: both halves name their chain in words, with no switch', async () => {
		mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(chainSwitch(0)).toEqual([]);
		expect(chainSwitch(1)).toEqual([]);
		expect(sellChain()).toBe('on Hive');
		expect(buyChain()).toBe('on Hive');
	});

	it('Advanced on: the Sell half moves between its chains in place, mainnet first', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await ensureAdvanced();
		await waitFor(() => expect(chainSwitch(0)).toEqual(['Hive', 'Magi']));
		expect(sellChain()).toBe('on Hive');
		// No picker is opened: the switch is the whole interaction.
		await fireEvent.click(screen.getByRole('button', { name: 'Sell on Magi' }));
		await waitFor(() => expect(st.from?.network.value).toBe(Network.magi.value));
		expect(st.from?.coin.value).toBe(Coin.hive.value);
		expect(sellChain()).toBe('on Magi');
		await fireEvent.click(screen.getByRole('button', { name: 'Sell on Hive' }));
		await waitFor(() => expect(st.from?.network.value).toBe(Network.hiveMainnet.value));
	});

	it('Advanced on: the Buy half is the settlement network, and the separate row is gone', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await ensureAdvanced();
		await waitFor(() => expect(chainSwitch(1)).toEqual(['Hive', 'Magi']));
		expect(body()).not.toMatch(/Settlement network/);
		expect(document.querySelector('.dest-network-row')).toBeNull();

		await fireEvent.click(screen.getByRole('button', { name: 'Buy on Magi' }));
		await waitFor(() => expect(st.to?.network.value).toBe(Network.magi.value));
		expect(buyChain()).toBe('on Magi');
		// It sticks: the effect that derives the payout chain agrees with it.
		await new Promise((r) => setTimeout(r, 300));
		expect(st.to?.network.value).toBe(Network.magi.value);

		await fireEvent.click(screen.getByRole('button', { name: 'Buy on Hive' }));
		await waitFor(() => expect(st.to?.network.value).toBe(Network.hiveMainnet.value));
		await new Promise((r) => setTimeout(r, 300));
		expect(st.to?.network.value).toBe(Network.hiveMainnet.value);
	});

	it('every asset with more than one chain gets the switch: BTC, and ETH on the Buy half', async () => {
		const { st } = mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.eth, network: Network.ethMainnet }
		);
		await ensureAdvanced();
		await waitFor(() => expect(chainSwitch(0)).toEqual(['Bitcoin', 'Magi']));
		await waitFor(() => expect(chainSwitch(1)).toEqual(['Ethereum', 'Magi']));
		await fireEvent.click(screen.getByRole('button', { name: 'Buy on Magi' }));
		await waitFor(() => expect(st.to?.network.value).toBe(Network.magi.value));
		expect(st.to?.coin.value).toBe(Coin.eth.value);
	});

	it('turning Advanced off puts the chain back in words', async () => {
		mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await ensureAdvanced();
		await waitFor(() => expect(chainSwitch(0)).toEqual(['Hive', 'Magi']));
		await fireEvent.click(advancedBox());
		await waitFor(() => expect(advancedBox().checked).toBe(false));
		expect(chainSwitch(0)).toEqual([]);
		expect(chainSwitch(1)).toEqual([]);
		expect(sellChain()).toBe('on Hive');
	});
});

describe("the flip takes each half's chain with it (owner 19.12)", () => {
	const flip = () => fireEvent.click(screen.getByRole('button', { name: 'Swap token positions' }));

	it('HIVE on Magi -> BTC on Bitcoin flips to BTC on Bitcoin -> HIVE on Magi', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await ensureAdvanced();
		await fireEvent.click(screen.getByRole('button', { name: 'Sell on Magi' }));
		await waitFor(() => expect(st.from?.network.value).toBe(Network.magi.value));

		await flip();
		await waitFor(() => expect(st.from?.coin.value).toBe(Coin.btc.value));
		await new Promise((r) => setTimeout(r, 300));
		// The chains changed places with the assets.
		expect(st.from?.network.value).toBe(Network.btcMainnet.value);
		expect(st.to?.coin.value).toBe(Coin.hive.value);
		expect(st.to?.network.value).toBe(Network.magi.value);
		expect(sellChain()).toBe('on Bitcoin');
		expect(buyChain()).toBe('on Magi');
	});

	it('and back again: flipping twice returns the pair it started from', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await ensureAdvanced();
		await fireEvent.click(screen.getByRole('button', { name: 'Buy on Magi' }));
		await waitFor(() => expect(st.to?.network.value).toBe(Network.magi.value));

		await flip();
		await waitFor(() => expect(st.from?.coin.value).toBe(Coin.btc.value));
		await new Promise((r) => setTimeout(r, 300));
		expect(st.from?.network.value).toBe(Network.magi.value);
		expect(st.to?.network.value).toBe(Network.hiveMainnet.value);

		await flip();
		await waitFor(() => expect(st.from?.coin.value).toBe(Coin.hive.value));
		await new Promise((r) => setTimeout(r, 300));
		expect(st.from?.network.value).toBe(Network.hiveMainnet.value);
		expect(st.to?.coin.value).toBe(Coin.btc.value);
		expect(st.to?.network.value).toBe(Network.magi.value);
	});

	it("a chain the incoming coin has not got becomes its own mainnet, never the other's", async () => {
		const { st } = mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		await flip();
		await waitFor(() => expect(st.from?.coin.value).toBe(Coin.hive.value));
		await new Promise((r) => setTimeout(r, 300));
		// Not "HIVE on the Bitcoin network" (H1): HIVE's own mainnet.
		expect(st.from?.network.value).toBe(Network.hiveMainnet.value);
		expect(st.to?.network.value).toBe(Network.btcMainnet.value);
		expect(advancedBox().checked).toBe(false);
	});
});

describe('FX-6: turning Advanced off lands on a mainnet the login can use', () => {
	it('a Bitcoin-wallet login with ETH on Magi: the source goes to ETH on Ethereum, which says to connect an EVM wallet; Advanced stays off', async () => {
		h.auth = {
			status: 'authenticated',
			value: {
				did: 'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				provider: 'reown'
			}
		};
		const { st } = mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await pickWithAdvanced(st, { coin: Coin.eth, network: Network.magi });
		expect(st.from?.network.value).toBe(Network.magi.value);
		await fireEvent.click(advancedBox());
		await new Promise((r) => setTimeout(r, 300));
		expect(st.from?.network.value).toBe(Network.ethMainnet.value);
		expect(st.from?.coin.value).toBe('eth');
		await waitFor(() => expect(body()).toMatch(/Connect an EVM wallet to swap ETH\./));
		expect(advancedBox().checked).toBe(false);
	});

	it('a Hive login paying out ETH on Ethereum: the payout stays on Ethereum', async () => {
		const { st } = mount(
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			{ coin: Coin.eth, network: Network.ethMainnet }
		);
		await pickWithAdvanced(st, { coin: Coin.hbd, network: Network.magi });
		expect(st.from?.network.value).toBe(Network.magi.value);
		await fireEvent.click(advancedBox());
		await new Promise((r) => setTimeout(r, 300));
		expect(st.from?.network.value).toBe(Network.hiveMainnet.value);
		expect(st.to?.network.value).toBe(Network.ethMainnet.value);
		expect(advancedBox().checked).toBe(false);
	});
});

describe('FX-5: a custom token can be paid to someone else', () => {
	it('a Magi-only output is paid to the address typed, and only that', async () => {
		const { st } = mount(
			{ coin: Coin.hbd, network: Network.magi },
			{ coin: customTokenCoin(token), network: Network.magi }
		);
		await ensureAdvanced();
		// The card opens with Advanced off, which moves a Magi output to its
		// mainnet (FX-6), so name the Magi-only token once Advanced is on.
		st.to = { coin: customTokenCoin(token), network: Network.magi } as never;
		await new Promise((r) => setTimeout(r, 300));
		// No "my own wallet" card: the field is the only way to name a receiver.
		expect(document.querySelector('button.dest-card')).toBeNull();
		const box = (await waitFor(() => {
			const t = document.querySelector('.recipient-field textarea');
			expect(t).not.toBeNull();
			return t;
		})) as HTMLTextAreaElement;
		// Magi takes a Hive username as a recipient, so the login's own name is
		// there as it is on Hive mainnet (owner 19.12).
		await waitFor(() => expect(box.value).toBe('alice'));
		await waitFor(() => expect(st.toUsername).toBe('alice'));
		// One chain, so the header says it in words rather than offering a switch.
		expect(chainSwitch(1)).toEqual([]);
		expect(buyChain()).toBe('on Magi');
		expect(box.disabled).toBe(false);
		// Only the field decides who is paid: one edit redirects it.
		await fireEvent.input(box, { target: { value: 'bob' } });
		await waitFor(() => expect(st.toUsername).toBe('bob'));
	});
});

describe('FX-4: a BTC payout under the dust line is stopped on the card', () => {
	it('10 HIVE -> BTC on Bitcoin: blocked, with the reason', async () => {
		const { st, editStage } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await until(() => h.calls.length > 1);
		await pickWithAdvanced(st, { coin: Coin.hive, network: Network.magi });
		await typeInto(sellInput(), '10');
		st.toUsername = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
		await until(() => !!st.minAmountOut);
		// 10 HIVE ~ 2.5 HBD ~ 2,750 sats; less the 2,500-sat fee is under 546.
		expect(Number(st.minAmountOut)).toBeLessThan(2_500 + 546);
		// The warning names the floor, and it counts the miner fee: 547 +
		// 2,500 sats, never the bare 547 that the quote above it clears. The
		// card has no Minimum line (owner 17.12): the warning is where it shows.
		await waitFor(() => expect(body()).toMatch(/Too small: at least 0\.00003047 BTC\./));
		expect(editStage).not.toHaveBeenLastCalledWith(true);
		expect(body()).not.toMatch(/Minimum 0\./);
		expect(document.querySelector('.section-minimum')).toBeNull();
	});

	it('a payout well above dust is not blocked', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await until(() => h.calls.length > 1);
		await pickWithAdvanced(st, { coin: Coin.hive, network: Network.magi });
		await typeInto(sellInput(), '1000');
		await until(() => !!st.minAmountOut);
		await new Promise((r) => setTimeout(r, 300));
		expect(Number(st.minAmountOut)).toBeGreaterThan(2_500 + 546);
		expect(body()).not.toMatch(/Too small/);
		// The miner fee is a row, the rows add up, and what arrives and the
		// minimum are after it, as Review says (owner 17.12).
		await waitFor(() =>
			expect(feeRow('BTC network fee')?.value).toMatch(/^~0\.\d{8} - 0\.\d{8} BTC$/)
		);
		expectRowsAddUp(8);
		expect(document.querySelector('.section-arrives')?.textContent).toMatch(
			/^Arrives on Bitcoin: ~0\.\d{8} - 0\.\d{8} BTC$/
		);
		const minRow = [...document.querySelectorAll('.swap-fees .row')].find((r) =>
			/^Min received/.test(r.textContent?.trim() ?? '')
		);
		expect(minRow?.textContent).toMatch(/~0\.\d{8} - 0\.\d{8} BTC/);
	});
});

describe('Owner 17.12: no Minimum line on the card, the warning names the floor', () => {
	it('BTC paid on Bitcoin under the swap floor: Sell says so, with the figure', async () => {
		const { st, editStage } = mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await typeInto(sellInput(), '0.00005');
		await waitFor(() => expect(body()).toMatch(/Too small: at least 0\.0001(0000)? BTC\./));
		expect(body()).not.toMatch(/Minimum 0\./);
		expect(document.querySelector('.section-minimum')).toBeNull();
		expect(editStage).not.toHaveBeenLastCalledWith(true);
		// At the floor the warning goes.
		await typeInto(sellInput(), '0.0001');
		await waitFor(() => expect(body()).not.toMatch(/Too small/));
		void st;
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
			{ coin: Coin.eth, network: Network.ethMainnet },
			{ coin: Coin.usdc, network: Network.ethMainnet }
		);
		await until(() => h.calls.length > 0);
		await pickWithAdvanced(st, { coin: Coin.hbd, network: Network.magi });
		await typeInto(sellInput(), '6');
		await until(() => !!st.minAmountOut && !!st.expectedOutput);
		await waitFor(() => expect(body()).toMatch(/Arrives on Ethereum/));
		// One ETH network fee: the 0.15 ZK proof fee and the 0.484051 gas.
		await waitFor(() => expect(feeRow('ETH network fee')?.value).toBe('0.634051 USDC'));
		expect(body()).not.toMatch(/Bridge fees/);
		const row = [...document.querySelectorAll('*')].find(
			(e) => e.children.length > 0 && /^Arrives on Ethereum/.test((e.textContent ?? '').trim())
		);
		const shown = Number(((row?.textContent ?? '').match(/about ([0-9.]+)/) ?? [])[1]);
		// The router pays out what the pool sent it, which is after the OsaSwap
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
		// Advanced's address hint says only where it goes (owner 18.12): no
		// second figure to disagree with the rows (it once read the minimum
		// before the OsaSwap fee: 5.296091 against 5.341017).
		const hint = document.querySelector('.recipient-field .dest-hint')?.textContent ?? '';
		expect(hint.trim()).toBe('USDC is sent to this address on Ethereum Mainnet.');
		expectRowsAddUp(6);
	});
});

describe('Owner 17.12: the Hive-source notice is one sentence, Advanced on or off', () => {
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

	const hiveText = () => document.querySelector('.hive-connect-text')?.textContent?.trim();

	it('Advanced off: "Connect a Hive wallet to swap HBD." and nothing else', async () => {
		evmLogin();
		mount(
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await waitFor(() => expect(hiveText()).toBe('Connect a Hive wallet to swap HBD.'));
		expect(advancedBox().checked).toBe(false);
		expect(screen.getByRole('button', { name: 'Connect Hive wallet' })).toBeTruthy();
		expect(body()).not.toMatch(/paid from|pay with|Magi above|turn on Advanced/);
	});

	it('Advanced on: the same sentence, HIVE named for HIVE', async () => {
		evmLogin();
		mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await ensureAdvanced();
		await waitFor(() => expect(hiveText()).toBe('Connect a Hive wallet to swap HIVE.'));
		expect(advancedBox().checked).toBe(true);
		expect(body()).not.toMatch(/paid from|pay with|Magi above|turn on Advanced/);
	});
});

describe('Owner 17.12: a Bitcoin-wallet login picking ETH or USDC to sell', () => {
	it('is offered Ethereum, told to connect an EVM wallet, and Review stays shut', async () => {
		h.auth = {
			status: 'authenticated',
			value: {
				did: 'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				provider: 'reown'
			}
		};
		const { st, editStage } = mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		st.from = { coin: Coin.usdc, network: Network.ethMainnet } as typeof st.from;
		await new Promise((r) => setTimeout(r, 300));
		// Kept on Ethereum, not moved to Magi.
		expect(st.from?.network.value).toBe(Network.ethMainnet.value);
		await waitFor(() => expect(body()).toMatch(/Connect an EVM wallet to swap USDC\./));
		expect(editStage).not.toHaveBeenLastCalledWith(true);
	});
});

describe('FX-6: a flip with Advanced off never settles the payout on Magi', () => {
	it('a Bitcoin wallet flips BTC <- HIVE: both payouts stay on mainnet, the receiver is never the wallet', async () => {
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
		expect(recipientValue()).toBe('');
		expect(buyChain()).toBe('on Bitcoin');
		expect(body()).not.toMatch(/\(you\)/);
		expect(st.toUsername).toBe('');

		await fireEvent.click(screen.getByRole('button', { name: 'Swap token positions' }));
		await waitFor(() => expect(st.to?.coin.value).toBe(Coin.hive.value));
		await new Promise((r) => setTimeout(r, 300));
		expect(st.to?.network.value).toBe(Network.hiveMainnet.value);
		expect(advancedBox().checked).toBe(false);
		expect(recipientValue()).toBe('');
		expect(buyChain()).toBe('on Hive');

		await fireEvent.click(screen.getByRole('button', { name: 'Swap token positions' }));
		await waitFor(() => expect(st.to?.coin.value).toBe(Coin.btc.value));
		await new Promise((r) => setTimeout(r, 300));
		expect(st.to?.network.value).toBe(Network.btcMainnet.value);
		expect(recipientValue()).toBe('');
		expect(buyChain()).toBe('on Bitcoin');
		expect(st.toUsername).toBe('');
	});
});

describe('FX-1: the big "You receive" number is the expected output', () => {
	it('100 HIVE -> HBD on Hive: the big number is the quote less the OsaSwap fee, as the row', async () => {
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
		// The OsaSwap fee as an amount: the pool's floored 25 bps of its output.
		await waitFor(() =>
			expect(feeRow('OsaSwap fee (0.25%)')?.value).toBe(
				`${(Number((e * 25n) / 10000n) / 1000).toFixed(3)} HBD`
			)
		);
		expectRowsAddUp(3);
	});

	/**
	 * AFFILIATE-HBD-1 (owner 12-18: "every swap ... between evm and btc"): a
	 * swap paid on Bitcoin carries the OsaSwap fee too (the BTC contract passes
	 * beneficiary/ref_bps on), so it is taken off the figures and shown, as on
	 * a swap paid from Hive.
	 */
	it('BTC paid on Bitcoin -> HIVE on Hive: the OsaSwap fee, as on every swap', async () => {
		const { st } = mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		st.fromAmount = '0.001';
		await until(() => !!st.minAmountOut);
		await new Promise((r) => setTimeout(r, 300));
		const e = BigInt(st.expectedOutput!);
		expect(BigInt(Math.round(Number(st.toAmount) * 1000))).toBe(e - (e * 25n) / 10000n);
		await waitFor(() =>
			expect(feeRow('OsaSwap fee (0.25%)')?.value).toBe(
				`${(Number((e * 25n) / 10000n) / 1000).toFixed(3)} HIVE`
			)
		);
		expectRowsAddUp(3);
	});
});

/**
 * Owner 12-16: "basic non advanced swap literally is missing an address
 * field". With Advanced off a payout the login cannot receive read "To not
 * set yet" and the only way to type an address was Advanced, which also
 * brings in Magi. The field is now on the card.
 */
describe('Owner 17.12 drive: a wallet balance not read yet is not "Not enough"', () => {
	it('BTC on Bitcoin from a Bitcoin wallet: no claim until the balance is known, then the real check', async () => {
		h.auth = {
			status: 'authenticated',
			value: {
				did: 'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				provider: 'reown'
			}
		};
		const { accountBalance, getDefaultBalance } = await import('$lib/stores/currentBalance');
		accountBalance.set({ bal: getDefaultBalance(), connectedBal: undefined, loading: true });
		mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await typeInto(sellInput(), '0.001');
		await new Promise((r) => setTimeout(r, 500));
		expect(body()).not.toMatch(/Not enough BTC/);
		// Read, and short: now it is said.
		accountBalance.set({
			bal: getDefaultBalance(),
			connectedBal: { hive: 0, hbd: 0, btc: 50_000 },
			loading: false
		});
		await waitFor(() => expect(body()).toMatch(/Not enough BTC for amount/));
		accountBalance.set({ bal: getDefaultBalance(), connectedBal: undefined, loading: true });
	});
});

describe('Owner 17.12 drive: a wrong address leaves no live Review button', () => {
	it('Advanced off: a typed address that is wrong shuts Review; an empty one points at the field', async () => {
		const st = new SwapTxState();
		st.from = { coin: Coin.hive, network: Network.hiveMainnet } as never;
		st.to = { coin: Coin.hbd, network: Network.hiveMainnet } as never;
		st.fromAmount = '10';
		h.state = st;
		// 1,000 HIVE on Hive, so only the address can hold Review.
		const { accountBalance, getDefaultBalance } = await import('$lib/stores/currentBalance');
		accountBalance.set({
			bal: getDefaultBalance(),
			connectedBal: { hive: 1_000_000, hbd: 0 } as never,
			loading: false
		});
		const editStage = vi.fn();
		let buttons: { fwd?: { label?: string } } | undefined;
		render(SwapOptions, {
			props: {
				editStage,
				get customButtons() {
					return buttons;
				},
				set customButtons(v: typeof buttons) {
					buttons = v;
				}
			} as never
		});
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await typeInto(sellInput(), '10');
		await until(() => !!st.toAmount && st.toAmount !== '0');
		const box = await screen.findByRole('textbox', { name: 'Recipient address' });
		// The field opens with the Hive login's own name (owner 19.12); empty it,
		// which is the case this is about.
		await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe('alice'));
		await fireEvent.input(box, { target: { value: '' } });
		// Empty: the press is the way to the field.
		await waitFor(() => expect(buttons?.fwd?.label).toBe('Review Swap'));
		for (const bad of ['@alice', 'bc1qnotarealaddress', 'x']) {
			await fireEvent.input(box, { target: { value: bad } });
			await waitFor(() => expect(buttons).toBeUndefined());
			expect(editStage).not.toHaveBeenLastCalledWith(true);
			expect(document.querySelector('.recipient-field .dest-error')).not.toBeNull();
		}
		accountBalance.set({ bal: getDefaultBalance(), connectedBal: undefined, loading: true });
	});
});

describe('the simple card has an address field', () => {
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
		await waitFor(() => expect(st.toUsername).toBe('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'));
		expect(screen.getByRole('img', { name: 'Valid address' })).toBeTruthy();
		expect(document.querySelector('.recipient-field .dest-error')).toBeNull();
		expect(advancedBox().checked).toBe(false);
		expect(st.to?.network.value).toBe(Network.btcMainnet.value);
	});

	it("Hive login, HIVE -> HBD on Hive: the field opens with the login's own Hive name (owner 19.12)", async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			'10'
		);
		const box = (await screen.findByRole('textbox', {
			name: 'Recipient address'
		})) as HTMLTextAreaElement;
		await waitFor(() => expect(box.value).toBe('alice'));
		// It is the recipient, not decoration: the router is paid this name.
		await waitFor(() => expect(st.toUsername).toBe('alice'));
		// Not scolded for it either: it goes in clean, as a typed name would.
		// (The green tick waits on the live Hive-account lookup, which this
		// suite does not answer, exactly as it does for a name typed by hand.)
		expect(document.querySelector('.recipient-field .dest-error')).toBeNull();
		// Still just a value in a field: it takes one edit to pay someone else.
		await fireEvent.input(box, { target: { value: 'bob' } });
		await waitFor(() => expect(st.toUsername).toBe('bob'));
		expect(box.value).toBe('bob');
		expect(advancedBox().checked).toBe(false);
	});

	it('a wallet login gets nothing filled in: only a Hive account has a Hive name', async () => {
		h.auth = {
			status: 'authenticated',
			value: {
				did: 'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				provider: 'reown'
			}
		};
		const { st } = mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			'10'
		);
		const box = (await screen.findByRole('textbox', {
			name: 'Recipient address'
		})) as HTMLTextAreaElement;
		await new Promise((r) => setTimeout(r, 300));
		expect(box.value).toBe('');
		expect(st.toUsername).toBe('');
		expect(body()).not.toMatch(/\(you\)/);
	});

	it('the name stays when the payout is switched over to Magi (owner 19.12)', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			'10'
		);
		const box = (await screen.findByRole('textbox', {
			name: 'Recipient address'
		})) as HTMLTextAreaElement;
		await waitFor(() => expect(box.value).toBe('alice'));
		await ensureAdvanced();
		await fireEvent.click(screen.getByRole('button', { name: 'Buy on Magi' }));
		await waitFor(() => expect(st.to?.network.value).toBe(Network.magi.value));
		await new Promise((r) => setTimeout(r, 300));
		expect(box.value).toBe('alice');
		expect(st.toUsername).toBe('alice');
		// And back again.
		await fireEvent.click(screen.getByRole('button', { name: 'Buy on Hive' }));
		await waitFor(() => expect(st.to?.network.value).toBe(Network.hiveMainnet.value));
		expect(box.value).toBe('alice');
	});

	it('a Bitcoin payout is not sent to a Hive name: the name goes', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			'10'
		);
		const box = (await screen.findByRole('textbox', {
			name: 'Recipient address'
		})) as HTMLTextAreaElement;
		await waitFor(() => expect(box.value).toBe('alice'));
		st.to = { coin: Coin.btc, network: Network.btcMainnet } as never;
		await waitFor(() => expect(box.value).toBe(''));
		expect(st.toUsername).toBe('');
		expect(document.querySelector('.recipient-field .dest-error')).toBeNull();
	});

	it('a typed recipient is never written over when the payout changes chain', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet },
			'10'
		);
		const box = (await screen.findByRole('textbox', {
			name: 'Recipient address'
		})) as HTMLTextAreaElement;
		await new Promise((r) => setTimeout(r, 300));
		expect(box.value).toBe('');
		await fireEvent.input(box, { target: { value: 'bob' } });
		await waitFor(() => expect(st.toUsername).toBe('bob'));
		// HBD on Hive would prefill into an empty field; this one is not empty.
		st.to = { coin: Coin.hbd, network: Network.hiveMainnet } as never;
		await new Promise((r) => setTimeout(r, 300));
		expect(box.value).toBe('bob');
		expect(st.toUsername).toBe('bob');
	});

	it('Hive login, HIVE -> HBD on Hive: "@alice" is refused, only the bare name is accepted', async () => {
		const { st, editStage } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			'10'
		);
		const box = await screen.findByRole('textbox', { name: 'Recipient address' });
		await fireEvent.input(box, { target: { value: '@alice' } });
		await waitFor(() =>
			expect(document.querySelector('.recipient-field .dest-error')?.textContent).toMatch(
				/Type the name without the @: alice/
			)
		);
		await new Promise((r) => setTimeout(r, 600));
		expect(editStage).not.toHaveBeenLastCalledWith(true);
		expect(st.toUsername).toBe('@alice');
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
		await waitFor(() => expect(body()).toMatch(/Too small: at least 3 USDC after fees\./));
	});
});

/**
 * The owner's rule (17.12): the asset paid must be in the connected wallet. Any
 * other pairing says which wallet to connect, shows no balance, and holds Review.
 */
describe('a source the connected wallet cannot pay from asks for that wallet', () => {
	const evmLogin = {
		status: 'authenticated',
		value: {
			did: 'did:pkh:eip155:1:0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
			address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
			provider: 'reown'
		}
	};
	const notice = () => document.querySelector('.wallet-connect-notice');
	const noticeText = () => notice()?.querySelector('.wallet-connect-text')?.textContent?.trim();

	it('Hive login, ETH on Ethereum: "Connect an EVM wallet", the sign-out said, Review held', async () => {
		const { editStage } = mount(
			{ coin: Coin.eth, network: Network.ethMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet },
			'0.01'
		);
		await waitFor(() => expect(notice()).not.toBeNull());
		expect(noticeText()).toBe('Connect an EVM wallet to swap ETH.');
		expect(screen.getByRole('button', { name: 'Connect EVM wallet' })).toBeTruthy();
		expect(notice()!.textContent).toMatch(/This signs you out of @alice/);
		expect(body()).not.toMatch(/paid by your own Ethereum wallet/);
		await new Promise((r) => setTimeout(r, 400));
		expect(editStage).not.toHaveBeenLastCalledWith(true);
	});

	it('Hive login, USDC on Ethereum: the same instruction', async () => {
		mount(
			{ coin: Coin.usdc, network: Network.ethMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			'5'
		);
		await waitFor(() => expect(notice()).not.toBeNull());
		expect(noticeText()).toBe('Connect an EVM wallet to swap USDC.');
	});

	it('EVM login, BTC on Bitcoin: "Connect a Bitcoin wallet", Review held, nothing about Hive', async () => {
		h.auth = evmLogin;
		const { editStage } = mount(
			{ coin: Coin.btc, network: Network.btcMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet },
			'0.001'
		);
		await waitFor(() => expect(notice()).not.toBeNull());
		expect(noticeText()).toBe('Connect a Bitcoin wallet to swap BTC.');
		expect(screen.getByRole('button', { name: 'Connect Bitcoin wallet' })).toBeTruthy();
		expect(notice()!.textContent).not.toMatch(/signs you out/);
		await new Promise((r) => setTimeout(r, 400));
		expect(editStage).not.toHaveBeenLastCalledWith(true);
	});

	it('EVM login, ETH on Ethereum: no notice, the wallet pays', async () => {
		h.auth = evmLogin;
		mount(
			{ coin: Coin.eth, network: Network.ethMainnet },
			{ coin: Coin.usdc, network: Network.ethMainnet },
			'0.01'
		);
		await new Promise((r) => setTimeout(r, 400));
		expect(notice()).toBeNull();
	});

	it('EVM login, HIVE on Hive: the Hive notice, unchanged', async () => {
		h.auth = evmLogin;
		mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			'10'
		);
		await waitFor(() => expect(document.querySelector('.hive-connect-notice')).not.toBeNull());
		expect(notice()).toBeNull();
	});
});

/**
 * Owner 17.12, the swap redesign: the slippage choice sits next to the
 * Advanced box and works with Advanced off (develop had it only inside
 * Advanced, and turning Advanced off threw the choice away); the wallet
 * notice lives inside the Sell panel; the line under the panels gives the
 * rate the panels show and opens into every fee row.
 */
describe('Owner 17.12 redesign: one card', () => {
	const slippageBtn = () => screen.getByRole('button', { name: /^Max slippage/ });

	it('the slippage button is there with Advanced off and opens the chips', async () => {
		mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(advancedBox().checked).toBe(false);
		expect(slippageBtn().textContent?.trim()).toBe('1%');
		expect(slippageBtn().getAttribute('aria-expanded')).toBe('false');
		expect(screen.queryByRole('group', { name: 'Slippage tolerance' })).toBeNull();
		await fireEvent.click(slippageBtn());
		expect(slippageBtn().getAttribute('aria-expanded')).toBe('true');
		expect(screen.getByRole('group', { name: 'Slippage tolerance' })).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: '3%' }));
		await waitFor(() => expect(slippageBtn().textContent?.trim()).toBe('3%'));
	});

	it('a chosen slippage survives Advanced going on and off', async () => {
		mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await new Promise((r) => setTimeout(r, 300));
		await fireEvent.click(slippageBtn());
		await fireEvent.click(screen.getByRole('button', { name: '0.5%' }));
		await fireEvent.click(advancedBox());
		await waitFor(() => expect(advancedBox().checked).toBe(true));
		await fireEvent.click(advancedBox());
		await waitFor(() => expect(advancedBox().checked).toBe(false));
		expect(slippageBtn().textContent?.trim()).toBe('0.5%');
	});

	it('the wallet notice is inside the Sell panel', async () => {
		mount(
			{ coin: Coin.eth, network: Network.ethMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet },
			'0.01'
		);
		await waitFor(() => expect(document.querySelector('.wallet-connect-notice')).not.toBeNull());
		const sell = document.querySelectorAll('.swap-section')[0];
		expect(sell.querySelector('.wallet-connect-notice')).not.toBeNull();
		expect(
			document.querySelectorAll('.swap-section')[1].querySelector('.wallet-connect-notice')
		).toBeNull();
	});

	it('the rate line is the Buy amount over the Sell amount, and opens every fee row', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		st.fromAmount = '100';
		await until(() => !!st.minAmountOut);
		await new Promise((r) => setTimeout(r, 300));
		const rate = Number((Number(st.toAmount) / 100).toPrecision(4)).toLocaleString('en-US', {
			maximumFractionDigits: 10
		});
		const summary = document.querySelector('.swap-fees .summary') as HTMLButtonElement;
		await waitFor(() =>
			expect(summary.querySelector('.summary-rate')?.textContent).toBe(`1 HIVE ≈ ${rate} HBD`)
		);
		// The time is Review's own label, from the same inputs.
		const { swapSettlementLabel } = await import('$lib/sendswap/utils/getNetwork');
		const eta = swapSettlementLabel({
			rail: st.rail,
			from: st.from?.network,
			to: st.to?.network,
			btcInvolved: false
		});
		expect(eta).not.toBe('');
		expect(summary.textContent).toContain(eta);
		const details = document.getElementById('swap-fee-details')!;
		expect(details.hidden).toBe(true);
		await fireEvent.click(summary);
		expect(details.hidden).toBe(false);
		expect(details.textContent).toMatch(/Max slippage/);
		expect(details.textContent).toMatch(/Min received/);
		expect(details.textContent).toMatch(/OsaSwap fee \(0\.25%\)/);
		expect(details.textContent).toMatch(/Total fee/);
	});
});

/**
 * Owner 17.12: the Buy amount can be typed as well. Sell is set to the
 * smallest amount whose quote reaches it; typing in Sell takes over again.
 */
describe('Owner 17.12: the Buy amount can be typed', () => {
	it('typing 3 HBD sets Sell so the quote is at least 3 HBD, and Buy keeps the 3', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await waitFor(() => expect(buyInput().disabled).toBe(false));
		await typeInto(buyInput(), '3');
		await until(() => !!st.fromAmount && st.fromAmount !== '0' && !!st.expectedOutput);
		await new Promise((r) => setTimeout(r, 300));
		// The output Sell buys, after the OsaSwap fee, is 3 HBD or just over.
		expect(Number(st.toAmount)).toBeGreaterThanOrEqual(3);
		expect(Number(st.toAmount)).toBeLessThan(3.01);
		expect(buyInput().value).toBe('3');
		expect(sellInput().value).toBe(st.fromAmount);
	});

	it('typing in Sell afterwards hands control back to Sell', async () => {
		const { st } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await typeInto(buyInput(), '3');
		await until(() => !!st.fromAmount && st.fromAmount !== '0');
		await typeInto(sellInput(), '10');
		await until(() => st.fromAmount === '10');
		await new Promise((r) => setTimeout(r, 300));
		await waitFor(() => expect(buyInput().value).toBe(st.toAmount));
		expect(Number(st.toAmount)).not.toBe(3);
	});

	it('more than the pools can give says so, leaves Sell alone and holds Review', async () => {
		const { st, editStage } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await typeInto(buyInput(), '999999999');
		await waitFor(() => expect(body()).toMatch(/Not enough pool liquidity/));
		expect(st.fromAmount === '' || st.fromAmount === '0').toBe(true);
		expect(editStage).not.toHaveBeenLastCalledWith(true);
	});

	it('an earlier Sell amount is not left signable when the typed Buy cannot be met', async () => {
		const { st, editStage } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await typeInto(sellInput(), '300');
		await until(() => st.fromAmount === '300' && !!st.expectedOutput);
		const box = screen.getByRole('textbox', { name: 'Recipient address' });
		await fireEvent.input(box, {
			target: { value: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' }
		});
		// (This harness has no balance, so Review is never on here; the turn
		// from on to off is driven in the browser, with a balance.)
		await typeInto(buyInput(), '999');
		await waitFor(() => expect(body()).toMatch(/Not enough pool liquidity/));
		expect(st.fromAmount).toBe('300');
		await new Promise((r) => setTimeout(r, 300));
		expect(editStage).toHaveBeenLastCalledWith(false);
	}, 20_000);

	// Owner 17.12: "writing in lower number window still doesnt update the
	// top number". An emptied box was never passed on to the other one, so
	// the next key typed in Buy was added to a stale number (5000 typed read
	// 16615000).
	it('clearing Sell empties Buy, and Buy typed next is taken as typed', async () => {
		const { st } = mount(
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await typeInto(sellInput(), '0.5');
		await until(() => !!st.expectedOutput);
		await waitFor(() => expect(buyInput().value).not.toBe(''));
		await typeInto(sellInput(), '');
		await waitFor(() => expect(buyInput().value).toBe(''));
		await typeInto(buyInput(), '7');
		await until(() => !!st.fromAmount && st.fromAmount !== '0');
		await new Promise((r) => setTimeout(r, 300));
		expect(buyInput().value).toBe('7');
		expect(Number(st.toAmount)).toBeGreaterThanOrEqual(7);
		expect(sellInput().value).toBe(st.fromAmount);
	});

	it('after Buy was typed and cleared, clearing Sell still empties Buy', async () => {
		const { st } = mount(
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await typeInto(buyInput(), '20');
		await until(() => !!st.fromAmount && st.fromAmount !== '0');
		await typeInto(buyInput(), '');
		await waitFor(() => expect(sellInput().value).toBe(''));
		await typeInto(sellInput(), '0.5');
		await until(() => st.fromAmount === '0.5' && !!st.expectedOutput);
		await waitFor(() => expect(buyInput().value).not.toBe(''));
		await typeInto(sellInput(), '');
		await waitFor(() => expect(buyInput().value).toBe(''));
	});

	it('clearing Buy empties Sell', async () => {
		const { st } = mount(
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			{ coin: Coin.hive, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await typeInto(buyInput(), '20');
		await until(() => !!st.fromAmount && st.fromAmount !== '0');
		await waitFor(() => expect(sellInput().value).toBe(st.fromAmount));
		await typeInto(buyInput(), '');
		await waitFor(() => expect(sellInput().value).toBe(''));
		expect(st.fromAmount === '' || st.fromAmount === '0').toBe(true);
	});

	// Owner 17.12: 10 3SP (about 0.001 HBD) held Review with nothing said;
	// then 1 3SP into LASSECASH showed "Expected output 0.00000000 LASSECASH"
	// and a row of zero fees. The card names the least that buys something,
	// and that amount does.
	it('an amount that buys nothing names the least that does, and shows no zero rows', async () => {
		const { st, editStage } = mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await typeInto(sellInput(), '0.001');
		await waitFor(() => expect(body()).toMatch(/Too small: at least [\d.,]+ HIVE\./));
		expect(st.toAmount === '' || st.toAmount === '0').toBe(true);
		expect(editStage).not.toHaveBeenLastCalledWith(true);
		expect(body()).not.toMatch(/Expected output|Protocol fee|0\.000 HBD/);
		const least = body().match(/Too small: at least ([\d.,]+) HIVE\./)![1];
		await typeInto(sellInput(), least);
		await waitFor(() => expect(body()).not.toMatch(/Too small/));
		expect(Number(st.toAmount)).toBeGreaterThan(0);
		// One step under it still buys nothing: it is the least, not just enough.
		const under = (Number(least) - 0.001).toFixed(3);
		await typeInto(sellInput(), under);
		await waitFor(() => expect(body()).toMatch(/Too small: at least [\d.,]+ HIVE\./));
	});

	it('the Buy box cannot be typed in before there is a route', async () => {
		mount(
			{ coin: Coin.hive, network: Network.hiveMainnet },
			{ coin: Coin.hive, network: Network.magi }
		);
		await new Promise((r) => setTimeout(r, 300));
		expect(buyInput().disabled).toBe(true);
	});
});

describe('Owner 17.12 drive: a swap paid from Ethereum that the bridge would refuse', () => {
	const evmLogin = {
		status: 'authenticated',
		value: {
			did: 'did:pkh:eip155:1:0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
			address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
			provider: 'reown'
		}
	};
	const recipient = () => screen.findByRole('textbox', { name: 'Recipient address' });
	// The USDC deposit floor known (0.1 USDC), so only the bridge's rule can
	// hold Review.
	let minDeposit: typeof import('$lib/stores/currentBalance').evmMinDeposit;
	beforeEach(async () => {
		minDeposit = (await import('$lib/stores/currentBalance')).evmMinDeposit;
		minDeposit.update((m) => ({ ...m, usdc: 100_000 }));
	});
	afterEach(() => minDeposit.update((m) => ({ ...m, usdc: null })));

	it('USDC on Ethereum -> BTC on Bitcoin to a Bitcoin address: Review opens (owner 12-17)', async () => {
		h.auth = evmLogin;
		const { st, editStage } = mount(
			{ coin: Coin.usdc, network: Network.ethMainnet },
			{ coin: Coin.btc, network: Network.btcMainnet }
		);
		await until(() => h.calls.length > 1);
		await new Promise((r) => setTimeout(r, 300));
		await typeInto(sellInput(), '5');
		await until(() => !!st.toAmount && st.toAmount !== '0');
		await fireEvent.input(await recipient(), {
			target: { value: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' }
		});
		await waitFor(() => expect(editStage).toHaveBeenLastCalledWith(true));
		expect(body()).not.toMatch(/can settle on/);
	});

	// The short keys (18.12) fit a Bitcoin wallet's Magi account on a P2WPKH
	// address; a taproot one is 128 bytes before the floor's digits even so.
	it('USDC on Ethereum -> HBD on Magi: a taproot receiver is too long for the deposit, bc1q and 0x fit', async () => {
		h.auth = evmLogin;
		const { st, editStage } = mount(
			{ coin: Coin.usdc, network: Network.ethMainnet },
			{ coin: Coin.hbd, network: Network.hiveMainnet }
		);
		await ensureAdvanced();
		// Settled on Magi with the card's own button, as a user does.
		await fireEvent.click(await screen.findByRole('button', { name: 'Buy on Magi' }));
		await waitFor(() => expect(buyChain()).toMatch(/on Magi/));
		await until(() => h.calls.length > 0);
		await typeInto(sellInput(), '5');
		await until(() => !!st.toAmount && st.toAmount !== '0');
		const box = await recipient();
		await fireEvent.input(box, {
			target: { value: 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297' }
		});
		await waitFor(() =>
			expect(body()).toMatch(
				/Too long for a USDC deposit \(\d+ of 128 bytes\)\. Send to a Hive username instead\./
			)
		);
		await new Promise((r) => setTimeout(r, 400));
		expect(editStage).not.toHaveBeenLastCalledWith(true);
		// A P2WPKH receiver fits with the short keys: the refusal goes and
		// Review opens.
		await fireEvent.input(box, { target: { value: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' } });
		await waitFor(() => expect(body()).not.toMatch(/Too long for a USDC deposit/));
		await waitFor(() => expect(editStage).toHaveBeenLastCalledWith(true));
		// So does a 0x receiver.
		await fireEvent.input(box, {
			target: { value: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' }
		});
		await waitFor(() => expect(body()).not.toMatch(/Too long for a USDC deposit/));
		await waitFor(() => expect(editStage).toHaveBeenLastCalledWith(true));
	});
});

describe('Owner 17.12 drive: ETH amounts on the card show 8 places, as the fee rows', () => {
	it('10 HBD -> ETH on Magi: Expected output and Min received have 8 decimals, not 18', async () => {
		const pool = {
			contractId: 'pool-hbd-eth',
			asset0: 'hbd',
			asset1: 'eth',
			reserve0: 100_000_000n,
			reserve1: 50_000_000_000_000_000_000n
		};
		h.pools['HBD/ETH'] = pool;
		h.pools['ETH/HBD'] = {
			...pool,
			asset0: 'eth',
			asset1: 'hbd',
			reserve0: pool.reserve1,
			reserve1: pool.reserve0
		};
		try {
			const { st } = mount(
				{ coin: Coin.hbd, network: Network.hiveMainnet },
				{ coin: Coin.hive, network: Network.hiveMainnet }
			);
			await pickWithAdvanced(st, undefined, { coin: Coin.eth, network: Network.magi });
			await typeInto(sellInput(), '10');
			await until(() => !!st.toAmount && st.toAmount !== '0');
			// The two StatRows around the fee rows, read by their label.
			const stat = (label: string) =>
				[...document.querySelectorAll('.fee-details > *')]
					.find((e) => (e.textContent ?? '').trim().startsWith(label))
					?.querySelector('.stack > span')
					?.textContent?.trim();
			await waitFor(() => expect(stat('Expected output')).toMatch(/ ETH$/));
			for (const label of ['Expected output', 'Min received']) {
				expect(stat(label), label).toMatch(/^0\.\d{8} ETH$/);
			}
		} finally {
			delete h.pools['HBD/ETH'];
			delete h.pools['ETH/HBD'];
		}
	});
});
