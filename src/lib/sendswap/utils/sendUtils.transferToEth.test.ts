/**
 * The Transfer page sending ETH or USDC from Magi to an Ethereum address
 * (18.12: "I can't transfer USDC from Magi to a wallet on Ethereum"). The card
 * offered Magi only, because the receiver's networks for an 0x and the asset's
 * networks both left Ethereum out. `send()` already built the bridge's
 * unmapETH / unmapERC20 for a transfer; these pin the routes and the call.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Coin, Network } from './sendOptions';
import { EVM_BRIDGE_CONTRACT_ID } from '$lib/constants';

const exec = vi.fn();
vi.mock('$lib/magiTransactions/hive', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/magiTransactions/hive')>()),
	executeTx: (...args: unknown[]) => exec(...args)
}));
vi.mock('$lib/tokens/customTokens', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/tokens/customTokens')>()),
	fetchCustomTokens: async () => [],
	fetchTransferableTokens: async () => []
}));
vi.mock('./btcAddressGuard', () => ({ assertBtcRecipientAllowed: async () => {} }));
// solveToNetworks asks who is signed in (to drop a route to oneself).
vi.mock('$lib/auth/store', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/auth/store')>()),
	getAuth: () => () => ({
		status: 'authenticated',
		value: { username: 'alice', did: 'hive:alice' }
	})
}));

const { send, solveToNetworks } = await import('./sendUtils');
const { decideBroadcast } = await import('./broadcastDecision');
const { accountBalance } = await import('$lib/stores/currentBalance');
const { TransferTxState } = await import('./txState.svelte');

const hive = {
	status: 'authenticated',
	value: { provider: 'aioha', username: 'alice', did: 'hive:alice', aioha: {} }
};
const ETH_TO = '0x00000000000000000000000000000000000000b2';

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

function transfer(
	coin: typeof Coin.usdc,
	toNet: (typeof Network)[keyof typeof Network],
	to: string,
	amount: string,
	deductFee = true
) {
	const s = new TransferTxState();
	s.from = { coin, network: Network.magi };
	s.to = { coin, network: toNet };
	s.fromAmount = amount;
	s.toAmount = amount;
	s.toUsername = to;
	s.deductFee = deductFee;
	return s;
}

type Call = { contract_id: string; action: string; payload: string | Record<string, unknown> };
const calls = (): Call[] =>
	(exec.mock.calls[0][1] as [string, { id: string; json: string }][])
		.filter(([, op]) => op.id === 'vsc.call')
		.map(([, op]) => JSON.parse(op.json));
const body = (c: Call) => (typeof c.payload === 'string' ? JSON.parse(c.payload) : c.payload);
const run = (s: unknown) => send(s as never, hive as never, Network.magi, () => {}, undefined);

describe('Transfer page: the routes ETH and USDC on Magi can take', () => {
	const values = (s: InstanceType<typeof TransferTxState>) =>
		solveToNetworks(s).map((n) => n.value);

	it('USDC to an 0x address: Magi or Ethereum', () => {
		expect(values(transfer(Coin.usdc, Network.magi, ETH_TO, '1'))).toEqual([
			Network.magi.value,
			Network.ethMainnet.value
		]);
	});
	it('ETH to an 0x address: Magi or Ethereum', () => {
		expect(values(transfer(Coin.eth, Network.magi, ETH_TO, '0.01'))).toEqual([
			Network.magi.value,
			Network.ethMainnet.value
		]);
	});
	it('USDC to a Hive account: Magi only (Ethereum needs an 0x address)', () => {
		expect(values(transfer(Coin.usdc, Network.magi, 'bob', '1'))).toEqual([Network.magi.value]);
	});
	it('HBD and BTC to an 0x address: Magi only, as before', () => {
		expect(values(transfer(Coin.hbd as never, Network.magi, ETH_TO, '1'))).toEqual([
			Network.magi.value
		]);
		expect(values(transfer(Coin.btc as never, Network.magi, ETH_TO, '0.0001'))).toEqual([
			Network.magi.value
		]);
	});
	it('a transfer to Ethereum is sent through Magi', () => {
		const d = decideBroadcast(
			transfer(Coin.usdc, Network.ethMainnet, ETH_TO, '5') as never,
			'transfer'
		);
		expect(d).toMatchObject({ action: 'send' });
		expect(d.action === 'send' && d.intermediary.value).toBe(Network.magi.value);
	});
});

describe('send(): a Hive wallet transferring ETH or USDC from Magi to Ethereum', () => {
	it('USDC: the bridge unmapERC20 to the 0x address, gas taken from the amount', async () => {
		await run(transfer(Coin.usdc, Network.ethMainnet, ETH_TO, '5'));
		const [c] = calls();
		expect(c.contract_id).toBe(EVM_BRIDGE_CONTRACT_ID);
		expect(c.action).toBe('unmapERC20');
		expect(body(c)).toMatchObject({
			to: ETH_TO,
			amount: '5000000',
			asset: 'usdc',
			deduct_fee: true
		});
	});

	it('a receiver named by its DID (a contact) is paid at the bare address', async () => {
		await run(transfer(Coin.usdc, Network.ethMainnet, `did:pkh:eip155:1:${ETH_TO}`, '5'));
		expect(body(calls()[0]).to).toBe(ETH_TO);
	});

	it('ETH with the box off: unmapETH, no deduct_fee', async () => {
		await run(transfer(Coin.eth, Network.ethMainnet, ETH_TO, '0.01', false));
		const [c] = calls();
		expect(c.action).toBe('unmapETH');
		const p = body(c);
		expect(p.to).toBe(ETH_TO);
		expect(p.deduct_fee).toBeUndefined();
	});
});
