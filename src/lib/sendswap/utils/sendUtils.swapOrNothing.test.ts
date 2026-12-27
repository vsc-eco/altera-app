/**
 * A swap request builds a swap or nothing.
 *
 * send() reads the routable token list when the user presses Swap. A custom
 * token whose router read fails right then is withheld from that list, and the
 * pair no longer read as a swap: send() went on to the transfer branches and
 * asked the wallet for a deposit or transfer of the OUTPUT amount, while Review
 * showed the swap. On mainnet 23.12: 1 HBD to 3SP asked for a deposit of
 * "7525 HIVE" to vsc.gateway; 3SP to STARPRO asked for a vsc.transfer of the
 * STARPRO amount from the account to itself.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Coin, Network } from './sendOptions';
import { SWAP_CONTRACT_ID } from '$lib/magiTransactions/hive/vscOperations/swap';
import type { CustomToken } from '$lib/tokens/customTokens';

const T3SP: CustomToken = {
	symbol: '3sp',
	label: '3SP',
	name: '3Speak',
	decimals: 3,
	contractId: 'vsc1Token3sp',
	poolContractId: 'vsc1Pool3sp',
	routerRegistered: true
};
const TSTAR: CustomToken = {
	symbol: 'starpro',
	label: 'STARPRO',
	name: 'Star Pro',
	decimals: 5,
	contractId: 'vsc1TokenStarpro',
	poolContractId: 'vsc1PoolStarpro',
	routerRegistered: true
};

/** The routable list as send() reads it at Swap time. */
let routable: CustomToken[] = [];
const exec = vi.fn();
const sign = vi.fn();
vi.mock('$lib/magiTransactions/hive', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/hive')>()),
	executeTx: (...args: unknown[]) => exec(...args)
}));
vi.mock('$lib/magiTransactions/eth/client', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/eth/client')>()),
	createClient: () => ({}),
	signAndBrodcastTransaction: (...args: unknown[]) => sign(...args)
}));
// The name is asked on Hive before it is paid: never the live nodes in a test.
vi.mock('$lib/magiTransactions/dhive', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/dhive')>()),
	hiveAccountAnswers: async () => ({ asked: 3, answers: [true, true, true] })
}));
vi.mock('$lib/auth/reown', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/reown')>()),
	wagmiConfig: {}
}));
vi.mock('$lib/tokens/customTokens', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/tokens/customTokens')>()),
	fetchCustomTokens: async () => routable,
	// The transfer list comes from a different read (the token registry), which
	// answered: both tokens resolve as assets either way.
	fetchTransferableTokens: async () => [T3SP, TSTAR]
}));
vi.mock('$lib/magiTransactions/hive/vscOperations/rcSizing', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/hive/vscOperations/rcSizing')>()),
	fetchAccountRc: async () => 50_000
}));
vi.mock('./btcAddressGuard', () => ({ assertBtcRecipientAllowed: async () => {} }));

const { send, swapNotBuiltMessage } = await import('./sendUtils');
const { SwapTxState, TransferTxState, WithdrawTxState } = await import('./txState.svelte');
const { customTokenCoin } = await import('$lib/tokens/customTokens');
const { accountBalance } = await import('$lib/stores/currentBalance');

const C3SP = customTokenCoin(T3SP);
const CSTAR = customTokenCoin(TSTAR);
const hive = {
	status: 'authenticated',
	value: { provider: 'aioha', username: 'alice', did: 'hive:alice', aioha: {} }
};
const EVM_DID = 'did:pkh:eip155:1:0x00000000000000000000000000000000000000a1';
const evm = {
	status: 'authenticated',
	value: { provider: 'reown', did: EVM_DID, address: '0xa1' }
};

type Side = { coin: typeof Coin.hbd; network: (typeof Network)[keyof typeof Network] };
function state<T extends { from?: unknown; to?: unknown }>(
	s: T & { fromAmount?: string; toAmount?: string; toUsername?: string },
	from: Side,
	to: Side,
	fromAmount: string,
	toAmount: string,
	toUsername: string
): T {
	s.from = from;
	s.to = to;
	s.fromAmount = fromAmount;
	s.toAmount = toAmount;
	s.toUsername = toUsername;
	return s;
}
function swap(from: Side, to: Side, fromAmount: string, toAmount: string, min: string) {
	const s = state(new SwapTxState(), from, to, fromAmount, toAmount, 'alice');
	s.minAmountOut = min;
	s.swapFeeBps = 30;
	return s;
}

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => void store.set(k, v),
	removeItem: (k: string) => void store.delete(k)
};

const statuses: string[] = [];
beforeEach(() => {
	store.clear();
	statuses.length = 0;
	routable = [];
	accountBalance.update((b) => ({ ...b, bal: { ...b.bal, resource_credits: 50_000 } }));
	exec.mockReset();
	exec.mockResolvedValue({ success: true, result: 'tx1' });
	sign.mockReset();
	sign.mockResolvedValue({ id: 'tx1' });
});
const run = (details: unknown, auth: unknown = hive, intermediary = Network.magi) =>
	send(
		details as never,
		auth as never,
		intermediary as never,
		(m: string) => void statuses.push(m)
	);

type Op = [string, Record<string, unknown>];
const hiveOps = () => exec.mock.calls[0][1] as Op[];
const vscCalls = () =>
	hiveOps()
		.filter(([, op]) => op.id === 'vsc.call')
		.map(([, op]) => JSON.parse(op.json as string) as { contract_id: string; action: string });

const HBD_ON_HIVE = { coin: Coin.hbd, network: Network.hiveMainnet };

describe('send(): a swap request builds a swap or nothing', () => {
	it('Hive-paid HBD -> 3SP, 3SP routable: deposit + router execute (control)', async () => {
		routable = [T3SP];
		const res = await run(
			swap(HBD_ON_HIVE, { coin: C3SP, network: Network.magi }, '1', '7525', '7400000')
		);
		expect(res).toEqual({ id: 'tx1' });
		expect(hiveOps()[0][0]).toBe('transfer');
		expect(
			vscCalls().some((c) => c.contract_id === SWAP_CONTRACT_ID && c.action === 'execute')
		).toBe(true);
	});

	it('Hive-paid HBD -> 3SP, 3SP withheld (router read failed): refused, nothing signed', async () => {
		routable = [];
		const res = await run(
			swap(HBD_ON_HIVE, { coin: C3SP, network: Network.magi }, '1', '7525', '7400000')
		);
		expect(exec).not.toHaveBeenCalled();
		expect(res).toBeInstanceOf(Error);
		expect((res as Error).message).toBe(swapNotBuiltMessage(Coin.hbd, C3SP));
		expect(statuses.at(-1)).toBe((res as Error).message);
	});

	it('Magi 3SP -> STARPRO, both routable: a router execute (control)', async () => {
		routable = [T3SP, TSTAR];
		const res = await run(
			swap(
				{ coin: C3SP, network: Network.magi },
				{ coin: CSTAR, network: Network.magi },
				'2000',
				'0.02545',
				'2500'
			)
		);
		expect(res).toEqual({ id: 'tx1' });
		expect(
			vscCalls().some((c) => c.contract_id === SWAP_CONTRACT_ID && c.action === 'execute')
		).toBe(true);
	});

	it('Magi 3SP -> STARPRO, STARPRO withheld: refused, no transfer of STARPRO to oneself', async () => {
		routable = [T3SP];
		const res = await run(
			swap(
				{ coin: C3SP, network: Network.magi },
				{ coin: CSTAR, network: Network.magi },
				'2000',
				'0.02545',
				'2500'
			)
		);
		expect(exec).not.toHaveBeenCalled();
		expect((res as Error).message).toBe(swapNotBuiltMessage(C3SP, CSTAR));
	});

	it('Magi HBD -> HIVE on Hive with the whole token list unread: native pairs still swap', async () => {
		routable = [];
		const res = await run(
			swap(
				{ coin: Coin.hbd, network: Network.magi },
				{ coin: Coin.hive, network: Network.hiveMainnet },
				'1',
				'3',
				'2900'
			)
		);
		expect(res).toEqual({ id: 'tx1' });
		expect(
			vscCalls().some((c) => c.contract_id === SWAP_CONTRACT_ID && c.action === 'execute')
		).toBe(true);
	});

	it('a swap request on the plain Hive rail is refused, nothing signed', async () => {
		const res = await run(
			swap(HBD_ON_HIVE, HBD_ON_HIVE, '1', '1', '1000'),
			hive,
			Network.hiveMainnet
		);
		expect(exec).not.toHaveBeenCalled();
		expect((res as Error).message).toBe(swapNotBuiltMessage(Coin.hbd, Coin.hbd));
	});

	it('a wallet login asked to swap a coin for itself on Magi is refused, nothing signed', async () => {
		const res = await run(
			swap(
				{ coin: Coin.hbd, network: Network.magi },
				{ coin: Coin.hbd, network: Network.hiveMainnet },
				'1',
				'1',
				'1000'
			),
			evm
		);
		expect(sign).not.toHaveBeenCalled();
		expect((res as Error).message).toBe(swapNotBuiltMessage(Coin.hbd, Coin.hbd));
	});
});

describe('send(): transfers are not swap requests and go through as before', () => {
	it('Hive transfer of HBD to bob on the Hive rail', async () => {
		const t = state(new TransferTxState(), HBD_ON_HIVE, HBD_ON_HIVE, '1', '1', 'bob');
		const res = await run(t, hive, Network.hiveMainnet);
		expect(res).toEqual({ id: 'tx1' });
		expect(hiveOps()[0]).toEqual([
			'transfer',
			expect.objectContaining({ to: 'bob', amount: '1.000 HBD' })
		]);
	});

	it('3SP sent to bob on Magi with the routable list unread: the token contract transfer', async () => {
		routable = [];
		const t = state(
			new TransferTxState(),
			{ coin: C3SP, network: Network.magi },
			{ coin: C3SP, network: Network.magi },
			'5',
			'5',
			'bob'
		);
		const res = await run(t);
		expect(res).toEqual({ id: 'tx1' });
		expect(vscCalls()[0]).toMatchObject({ contract_id: T3SP.contractId, action: 'transfer' });
	});

	it('a wallet login withdrawing HBD from Magi to Hive still signs it', async () => {
		const w = state(
			new WithdrawTxState(),
			{ coin: Coin.hbd, network: Network.magi },
			{ coin: Coin.hbd, network: Network.hiveMainnet },
			'1',
			'1',
			'bob'
		);
		const res = await run(w, evm);
		expect(res).toEqual({ id: 'tx1' });
		expect(sign).toHaveBeenCalledTimes(1);
	});
});
