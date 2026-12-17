/**
 * HIVE on Hive -> HBD on Hive (and back) on the /swap page, through the same
 * decision the page uses (decideBroadcast -> send). It used to rail "through
 * Hive": send() signed a Hive transfer of the OUTPUT coin from the wallet to the
 * receiver, so the wallet paid HBD it held and no swap ran. It is a deposit plus
 * a router swap paid out on Hive, refunded to the Hive wallet when it fails.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Coin, Network } from './sendOptions';
import { SWAP_CONTRACT_ID } from '$lib/magiTransactions/hive/vscOperations/swap';

const exec = vi.fn();
vi.mock('$lib/magiTransactions/hive', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/hive')>()),
	executeTx: (...args: unknown[]) => exec(...args)
}));
vi.mock('$lib/tokens/customTokens', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/tokens/customTokens')>()),
	fetchCustomTokens: async () => []
}));
vi.mock('$lib/magiTransactions/hive/vscOperations/rcSizing', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/hive/vscOperations/rcSizing')>()),
	fetchAccountRc: async () => 50_000
}));

const { send } = await import('./sendUtils');
const { decideBroadcast } = await import('./broadcastDecision');
const { accountBalance } = await import('$lib/stores/currentBalance');
const { SwapTxState } = await import('./txState.svelte');

const hive = {
	status: 'authenticated',
	value: { provider: 'aioha', username: 'alice', did: 'hive:alice', aioha: {} }
};
const evm = {
	status: 'authenticated',
	value: {
		provider: 'reown',
		address: '0x00000000000000000000000000000000000000b2',
		did: 'did:pkh:eip155:1:0x00000000000000000000000000000000000000b2'
	}
};

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => void store.set(k, v),
	removeItem: (k: string) => void store.delete(k)
};

beforeEach(() => {
	store.clear();
	accountBalance.update((b) => ({ ...b, bal: { ...b.bal, resource_credits: 50_000 } }));
	exec.mockReset();
	exec.mockResolvedValue({ success: true, result: 'tx1' });
});

function hiveSwap(from: typeof Coin.hive, to: typeof Coin.hive, receiver: string) {
	const s = new SwapTxState();
	s.from = { coin: from, network: Network.hiveMainnet };
	s.to = { coin: to, network: Network.hiveMainnet };
	s.fromAmount = '1';
	s.toAmount = '0.035';
	s.toUsername = receiver;
	s.minAmountOut = '34';
	s.swapFeeBps = 30;
	return s;
}

type Op = [string, Record<string, string>];
const ops = (): Op[] => exec.mock.calls[0][1] as Op[];

async function sendLikeThePage(s: InstanceType<typeof SwapTxState>, auth: unknown = hive) {
	const d = decideBroadcast(s as never, 'swap');
	if (d.action !== 'send') throw new Error(`not a send: ${d.action}`);
	return { d, res: await send(s as never, auth as never, d.intermediary, () => {}, undefined) };
}

describe('send(): a swap from Hive paid out on Hive', () => {
	for (const [from, to] of [
		[Coin.hive, Coin.hbd],
		[Coin.hbd, Coin.hive]
	]) {
		it(`${from.label} -> ${to.label}: deposit + router, paid on Hive, refund to the Hive wallet`, async () => {
			const { d } = await sendLikeThePage(hiveSwap(from, to, 'bob'));
			expect(d.intermediary.value).toBe(Network.magi.value);
			const [deposit, call] = ops();
			// The only Hive transfer is the INPUT going to the gateway: nothing is
			// paid to the receiver from the wallet.
			expect(deposit[0]).toBe('transfer');
			expect(deposit[1].amount).toBe(`1.000 ${from.unit}`);
			expect(deposit[1].to).not.toBe('bob');
			expect(ops().filter(([t, o]) => t === 'transfer' && o.to === 'bob')).toEqual([]);
			const op = JSON.parse(call[1].json);
			expect(op.contract_id).toBe(SWAP_CONTRACT_ID);
			expect(JSON.parse(op.payload)).toMatchObject({
				asset_in: from.value.toUpperCase(),
				asset_out: to.value.toUpperCase(),
				destination_chain: 'HIVE',
				recipient: 'hive:bob',
				return_address: { chain: 'HIVE', address: 'hive:alice' }
			});
		});
	}

	it('the same coin on Hive is still a plain Hive transfer', () => {
		const s = hiveSwap(Coin.hbd, Coin.hbd, 'bob');
		const d = decideBroadcast(s as never, 'swap');
		expect(d.action === 'send' && d.intermediary.value).toBe(Network.hiveMainnet.value);
	});

	it('a wallet login cannot pay a swap from Hive: refused before signing', async () => {
		const { res } = await sendLikeThePage(hiveSwap(Coin.hive, Coin.hbd, 'bob'), evm);
		expect(res).toBeInstanceOf(Error);
		expect(String(res)).toBe('Error: Connect a Hive wallet to swap HIVE.');
		expect(exec).not.toHaveBeenCalled();
	});
});
