/**
 * The fee limit shown before signing is the one that is signed: every route a
 * payout on Bitcoin or Ethereum takes carries it as max_fee, and nothing else
 * does. The router reads a whole number (int64); the EVM bridge's own withdrawal
 * reads a string; a deposit's instruction is text.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Coin, Network } from './sendOptions';
import { buildBtcSwapInstruction } from '$lib/magiTransactions/bitcoin/swapDeposit';
import {
	buildEvmSwapInstruction,
	MAX_DEPOSIT_RECIPIENT_BYTES
} from '$lib/magiTransactions/eth/evmSwapDeposit';

const hiveExec = vi.fn();
const walletSign = vi.fn();
vi.mock('$lib/magiTransactions/hive', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/hive')>()),
	executeTx: (...args: unknown[]) => hiveExec(...args)
}));
vi.mock('$lib/magiTransactions/eth/client', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/eth/client')>()),
	createClient: () => ({}),
	signAndBrodcastTransaction: (...args: unknown[]) => walletSign(...args)
}));
vi.mock('$lib/auth/reown', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/reown')>()),
	wagmiConfig: {}
}));
vi.mock('$lib/tokens/customTokens', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/tokens/customTokens')>()),
	fetchCustomTokens: async () => [],
	fetchTransferableTokens: async () => []
}));
vi.mock('$lib/magiTransactions/hive/vscOperations/rcSizing', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/hive/vscOperations/rcSizing')>()),
	fetchAccountRc: async () => 50_000
}));
vi.mock('./btcAddressGuard', () => ({ assertBtcRecipientAllowed: async () => {} }));

const { send } = await import('./sendUtils');
const { accountBalance } = await import('$lib/stores/currentBalance');
const { SwapTxState, TransferTxState, WithdrawTxState } = await import('./txState.svelte');

const hive = {
	status: 'authenticated',
	value: { provider: 'aioha', username: 'alice', did: 'hive:alice', aioha: {} }
};
const wallet = {
	status: 'authenticated',
	value: {
		provider: 'reown',
		did: 'did:pkh:eip155:1:0x00000000000000000000000000000000000000a1',
		address: '0xa1'
	}
};
const ETH_TO = '0x00000000000000000000000000000000000000b2';
const BTC_TO = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const TAPROOT = 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297';
const LIMIT = { units: 660_000_000_000_000, maxFee: '660000000000000' };

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => void store.set(k, v),
	removeItem: (k: string) => void store.delete(k)
};
beforeEach(() => {
	store.clear();
	accountBalance.update((b) => ({ ...b, bal: { ...b.bal, resource_credits: 50_000 } }));
	hiveExec.mockReset().mockResolvedValue({ success: true, result: 'tx1' });
	walletSign.mockReset().mockResolvedValue({ id: 'tx1' });
});

type AnyNet = (typeof Network)[keyof typeof Network];
function swap(to: Coin, toNet: AnyNet, toUsername: string) {
	const s = new SwapTxState();
	s.from = { coin: Coin.hbd, network: Network.magi };
	s.to = { coin: to, network: toNet };
	s.fromAmount = '20';
	s.toAmount = '1';
	s.toUsername = toUsername;
	s.minAmountOut = '900000';
	s.swapFeeBps = 30;
	s.payoutFeeLimit = LIMIT;
	return s;
}
/** The call each login signs last (an allowance may come first). */
async function signed(details: unknown, auth: typeof hive | typeof wallet) {
	const res = await send(details as never, auth as never, Network.magi, () => {}, undefined);
	expect(res).toEqual({ id: 'tx1' });
	const call =
		auth === hive
			? JSON.parse(
					(hiveExec.mock.calls[0][1] as [string, { id: string; json: string }][])
						.filter(([, op]) => op.id === 'vsc.call')
						.at(-1)![1].json
				)
			: (walletSign.mock.calls[0][0] as { payload: { action: string; payload: string } }[]).at(-1)!
					.payload;
	return {
		action: call.action as string,
		body: (typeof call.payload === 'string' ? JSON.parse(call.payload) : call.payload) as Record<
			string,
			unknown
		>
	};
}

describe.each([
	['a Hive login', hive],
	['a wallet login', wallet]
])('a swap signed by %s', (_, auth) => {
	it.each([
		['ETH on Ethereum', Coin.eth, Network.ethMainnet, ETH_TO],
		['USDC on Ethereum', Coin.usdc, Network.ethMainnet, ETH_TO],
		['BTC on Bitcoin', Coin.btc, Network.btcMainnet, BTC_TO]
	])('%s: the limit shown is signed, as a number', async (_n, coin, net, to) => {
		const { action, body } = await signed(swap(coin as Coin, net as AnyNet, to), auth);
		expect(action).toBe('execute');
		expect(body.max_fee).toBe(660_000_000_000_000);
	});
	it('kept on Magi: none', async () => {
		const own = auth === hive ? 'alice' : wallet.value.did;
		const { body } = await signed(swap(Coin.usdc, Network.magi, own), auth);
		expect(body).not.toHaveProperty('max_fee');
	});
	it('no limit could be set: the field is left out, never 0', async () => {
		const s = swap(Coin.usdc, Network.ethMainnet, ETH_TO);
		s.payoutFeeLimit = undefined;
		expect((await signed(s, auth)).body).not.toHaveProperty('max_fee');
	});
});

describe.each([
	['a Hive login', hive],
	['a wallet login', wallet]
])('a withdrawal signed by %s', (_, auth) => {
	const withdraw = (S: typeof WithdrawTxState | typeof TransferTxState, coin: Coin) => {
		const s = new S();
		const btc = coin.value === Coin.btc.value;
		s.from = { coin, network: Network.magi };
		s.to = { coin, network: btc ? Network.btcMainnet : Network.ethMainnet };
		s.fromAmount = s.toAmount = btc ? '0.001' : coin.value === Coin.eth.value ? '0.02' : '5';
		s.toUsername = btc ? BTC_TO : ETH_TO;
		s.deductFee = true;
		return s;
	};
	it.each([
		['the Withdraw page', WithdrawTxState],
		['the Transfer page', TransferTxState]
	])('%s, BTC: the fee options are signed', async (_n, S) => {
		const s = withdraw(S as typeof WithdrawTxState, Coin.btc);
		s.maxFee = 1_300;
		const { action, body } = await signed(s, auth);
		expect(action).toBe('unmap');
		expect(body).toMatchObject({ to: BTC_TO, deduct_fee: true, max_fee: 1_300 });
	});
	it.each([
		['ETH', Coin.eth, 'unmapETH', 25_200],
		['USDC', Coin.usdc, 'unmapERC20', undefined]
	])('%s: max_fee as text, the gas limit for ETH only', async (_n, coin, action, gas) => {
		const s = withdraw(WithdrawTxState, coin as Coin);
		s.evmWithdrawFee = { maxFee: '660000000000000', gasLimit: 25_200 } as never;
		const r = await signed(s, auth);
		expect(r.action).toBe(action);
		expect(r.body.max_fee).toBe('660000000000000');
		expect(r.body.gas_limit).toBe(gas);
	});
	it('not priced: neither field', async () => {
		const { body } = await signed(withdraw(WithdrawTxState, Coin.eth), auth);
		expect(body).not.toHaveProperty('max_fee');
		expect(body).not.toHaveProperty('gas_limit');
	});
});

describe('a swap paid with Bitcoin', () => {
	const eth = {
		recipient: ETH_TO,
		toCoin: 'eth',
		toNetwork: 'eth_mainnet',
		amountSats: 20_000,
		minAmountOut: '1000000000000000',
		senderRefunds: true,
		payoutMaxFee: LIMIT.maxFee
	};
	it('carries the limit of its Ethereum payout in the instruction', () => {
		for (const toCoin of ['eth', 'usdc']) {
			const r = buildBtcSwapInstruction({ ...eth, toCoin });
			expect(r.ok && new URLSearchParams(r.instruction).get('max_fee')).toBe('660000000000000');
		}
	});
	it('settled on Hive or without a limit: none', () => {
		const h = buildBtcSwapInstruction({
			...eth,
			toCoin: 'hbd',
			toNetwork: Network.hiveMainnet.value,
			recipient: 'alice'
		});
		expect(h.ok).toBe(true);
		expect(h.ok && h.instruction).not.toContain('max_fee');
		const none = buildBtcSwapInstruction({ ...eth, payoutMaxFee: null });
		expect(none.ok && none.instruction).not.toContain('max_fee');
	});
});

describe('a swap paid from Ethereum', () => {
	const toBtc = {
		recipient: BTC_TO,
		toCoin: Coin.btc.value,
		toNetwork: Network.btcMainnet.value,
		minAmountOut: '25000',
		payoutMaxFee: '1300'
	};
	it('ETH: the long key in the calldata, in sats for a Bitcoin payout', () => {
		const r = buildEvmSwapInstruction(toBtc);
		expect(r.ok && r.instruction.split('&')).toContain('max_fee=1300');
	});
	it('USDC: the short key, and the longest address still fits the old deposit contract', () => {
		const r = buildEvmSwapInstruction({
			...toBtc,
			recipient: TAPROOT,
			minAmountOut: '2500000',
			payoutMaxFee: '150000',
			fromCoin: Coin.usdc.value,
			channel: 'deposit_recipient'
		});
		expect(r.ok && r.instruction.split('&')).toContain('f=150000');
		expect(r.ok && r.paysAlteraFee).toBe(true);
		expect(r.ok && r.instruction.length).toBeLessThanOrEqual(MAX_DEPOSIT_RECIPIENT_BYTES);
	});
	it('settled on Hive: none', () => {
		const r = buildEvmSwapInstruction({
			...toBtc,
			recipient: 'alice',
			toCoin: Coin.hbd.value,
			toNetwork: Network.hiveMainnet.value
		});
		expect(r.ok).toBe(true);
		expect(r.ok && r.instruction).not.toContain('max_fee');
	});
});
