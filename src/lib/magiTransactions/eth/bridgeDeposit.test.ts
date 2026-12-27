/**
 * The Ethereum-wallet login's deposit. EXPLICIT-1: it always names what it is
 * for (the login's own Magi account, or a swap), so the bridge never has to
 * guess; nothing is signed unless the wallet holds the amount and the ETH for
 * the gas and the transactions simulate.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeFunctionData, erc20Abi, hexToString, type Hex } from 'viem';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { Coin } from '$lib/sendswap/utils/sendOptions';

const ME = '0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC';
const MY_DID = `did:pkh:eip155:1:${ME}`;
const VAULT = '0x88161a75f8519d0d333c83012df78ada5fff796a';
const DC = '0xc55F271dB1f0Ac7D5FF2FBC08c104CF05343ED08';
const h = vi.hoisted(() => ({
	eth: 10n ** 18n,
	usdc: 100_000_000n,
	allowance: 0n,
	allowanceAfterApprove: 10n ** 30n,
	approved: false,
	gasPrice: 1_000_000_000n,
	estimateFails: false,
	code: undefined as Hex | undefined,
	codeFails: false,
	receiptFails: false
}));

vi.mock('$lib/auth/reown', () => ({ initModal: () => {}, wagmiConfig: {} }));
vi.mock('@wagmi/core', () => ({
	getAccount: () => ({ address: ME, chainId: 1 }),
	switchChain: vi.fn(),
	getBalance: async () => ({ value: h.eth }),
	readContract: async (_c: unknown, a: { functionName: string }) =>
		a.functionName === 'allowance' ? (h.approved ? h.allowanceAfterApprove : h.allowance) : h.usdc,
	estimateGas: vi.fn(async () => {
		if (h.estimateFails)
			throw Object.assign(new Error('x'), { shortMessage: 'execution reverted' });
		return 60_000n;
	}),
	getGasPrice: async () => h.gasPrice,
	getBytecode: async () => {
		if (h.codeFails) throw new Error('fetch failed');
		return h.code;
	},
	sendTransaction: vi.fn(async (_c: unknown, tx: { data?: Hex }) => {
		if (tx.data?.startsWith('0x095ea7b3')) h.approved = true; // approve(address,uint256)
		return '0x' + String((vi.mocked(core.sendTransaction).mock.calls.length % 9) + 1).repeat(64);
	}),
	waitForTransactionReceipt: async () => {
		if (h.receiptFails) throw new Error('fetch failed');
		return { status: 'success' };
	}
}));

const { sendBridgeDepositFromWallet, isCreditableAccount } = await import('./bridgeDeposit');
const { depositTiming, MAGI_DEPOSIT_ABI } = await import('./magiDeposit');
const core = await import('@wagmi/core');
depositTiming.allowanceReadGapMs = 1;

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(h, {
		eth: 10n ** 18n,
		usdc: 100_000_000n,
		allowance: 0n,
		allowanceAfterApprove: 10n ** 30n,
		approved: false,
		gasPrice: 1_000_000_000n,
		estimateFails: false,
		code: undefined,
		codeFails: false,
		receiptFails: false
	});
});

const send = (amt: string, coin: Coin) =>
	sendBridgeDepositFromWallet(new CoinAmount(amt, coin), VAULT, ME, {
		creditTo: MY_DID,
		depositContract: DC
	});
const sent = () =>
	vi
		.mocked(core.sendTransaction)
		.mock.calls.map((c) => c[1] as { to: string; value?: bigint; data?: Hex });

describe('sendBridgeDepositFromWallet (Ethereum-wallet login)', () => {
	it('ETH: one transfer to the vault carrying deposit_to=<own did:pkh>', async () => {
		await send('0.01', Coin.eth);
		const [tx] = sent();
		expect(sent()).toHaveLength(1);
		expect(tx.to.toLowerCase()).toBe(VAULT);
		expect(hexToString(tx.data!)).toBe(`deposit_to=${MY_DID}`);
	});

	it('USDC: approve the MagiDeposit, then depositToken(USDC, amount, own did:pkh); never a plain transfer', async () => {
		await send('5', Coin.usdc);
		const txs = sent();
		expect(txs).toHaveLength(2);
		const approve = decodeFunctionData({ abi: erc20Abi, data: txs[0].data! });
		expect(approve.functionName).toBe('approve');
		expect(String(approve.args[0]).toLowerCase()).toBe(DC.toLowerCase());
		expect(approve.args[1]).toBe(5_000_000n);
		const dep = decodeFunctionData({ abi: MAGI_DEPOSIT_ABI, data: txs[1].data! });
		expect(txs[1].to.toLowerCase()).toBe(DC.toLowerCase());
		expect(dep.functionName).toBe('depositToken');
		expect(dep.args.slice(1)).toEqual([5_000_000n, MY_DID]);
		for (const tx of txs) expect(tx.to.toLowerCase()).not.toBe(VAULT);
	});

	it('USDC to any contract but the MagiDeposit the bridge derives for its vault: nothing is signed', async () => {
		h.allowance = 10n ** 30n;
		const attackerDc = '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0';
		await expect(
			sendBridgeDepositFromWallet(new CoinAmount('5', Coin.usdc), VAULT, ME, {
				creditTo: MY_DID,
				depositContract: attackerDc
			})
		).rejects.toThrow("not the bridge's MagiDeposit for its vault");
		expect(core.sendTransaction).not.toHaveBeenCalled();
		expect(core.estimateGas).not.toHaveBeenCalled();
	});

	it('the endpoint is silent after the payment went out: it is named, not called a failure', async () => {
		h.receiptFails = true;
		await expect(send('0.01', Coin.eth)).rejects.toThrow(
			/^Your transaction 0x2{64} was sent, .*fetch failed.* before you try again; an approval alone moves no money\.$/
		);
	});

	it('USDC with enough allowance: depositToken only', async () => {
		h.allowance = 10n ** 30n;
		await send('5', Coin.usdc);
		expect(sent()).toHaveLength(1);
		expect(decodeFunctionData({ abi: MAGI_DEPOSIT_ABI, data: sent()[0].data! }).functionName).toBe(
			'depositToken'
		);
	});

	it('a deposit that names no account, or one the bridge could misread, is never sent', async () => {
		for (const creditTo of ['', '0xnotadid', 'hive:a&swap_to=hive:b', `deposit_to=${MY_DID}`]) {
			await expect(
				sendBridgeDepositFromWallet(new CoinAmount('0.01', Coin.eth), VAULT, ME, { creditTo })
			).rejects.toThrow('does not name a Magi account');
		}
		expect(core.sendTransaction).not.toHaveBeenCalled();
		expect(isCreditableAccount('hive:lordbutterfly')).toBe(true);
		expect(isCreditableAccount(MY_DID)).toBe(true);
	});

	const SWAP = 'swap_to=hive:alice&asset_out=hbd&min_amount_out=1&destination_chain=MAGI';

	it('a swap paid with ETH rides in the calldata, as raw UTF-8', async () => {
		await sendBridgeDepositFromWallet(new CoinAmount('0.01', Coin.eth), VAULT, ME, {
			instruction: SWAP
		});
		expect(sent()).toHaveLength(1);
		expect(hexToString(sent()[0].data!)).toBe(SWAP);
	});

	// USDC was refused outright until account-mapping PR #35 (live on mainnet
	// 2026-12-06) taught the bridge to read instructions from depositToken's
	// `recipient`. The instruction goes exactly where the account would.
	it('a swap paid with USDC goes through depositToken, instruction in place of the account', async () => {
		await sendBridgeDepositFromWallet(new CoinAmount('5', Coin.usdc), VAULT, ME, {
			instruction: SWAP,
			depositContract: DC
		});
		const txs = sent();
		expect(txs).toHaveLength(2);
		const dep = decodeFunctionData({ abi: MAGI_DEPOSIT_ABI, data: txs[1].data! });
		expect(dep.functionName).toBe('depositToken');
		expect(dep.args.slice(1)).toEqual([5_000_000n, SWAP]);
		// never a plain transfer to the vault: an ERC-20 Transfer carries no intent
		for (const tx of txs) expect(tx.to.toLowerCase()).not.toBe(VAULT);
	});

	it('a USDC swap with no deposit contract signs nothing', async () => {
		// There is no `creditTo` on a swap route to derive it from — the
		// instruction occupies that argument — so the caller must supply it.
		await expect(
			sendBridgeDepositFromWallet(new CoinAmount('5', Coin.usdc), VAULT, ME, {
				instruction: SWAP
			})
		).rejects.toThrow(/deposit contract could not be read/);
		expect(core.sendTransaction).not.toHaveBeenCalled();
	});

	it('a USDC instruction over the 128-byte recipient bound signs nothing', async () => {
		// parseDepositLog refuses a longer recipient outright, so the USDC would
		// arrive unrouted rather than swapped.
		const long = `swap_to=hive:alice&asset_out=hbd&destination_chain=MAGI&min_amount_out=${'9'.repeat(70)}`;
		expect(long.length).toBeGreaterThan(128);
		await expect(
			sendBridgeDepositFromWallet(new CoinAmount('5', Coin.usdc), VAULT, ME, {
				instruction: long,
				depositContract: DC
			})
		).rejects.toThrow(/128/);
		expect(core.sendTransaction).not.toHaveBeenCalled();
	});

	it('less USDC than the amount: nothing is signed', async () => {
		h.usdc = 128_312n;
		await expect(send('1', Coin.usdc)).rejects.toThrow(
			'The wallet holds 0.128312 USDC, less than the 1 USDC to deposit'
		);
		expect(core.sendTransaction).not.toHaveBeenCalled();
	});

	it('not enough ETH for the amount plus gas, or for the gas of a USDC transfer: nothing is signed', async () => {
		h.eth = 10_000_000_000_000_000n; // 0.01 ETH: exactly the amount, nothing for gas
		await expect(send('0.01', Coin.eth)).rejects.toThrow(/the deposit plus its gas needs about/);
		h.eth = 10_000_000_000_000n; // 0.00001 ETH; approve 60k + depositToken 100k at 1 gwei x 1.2 = 0.000192
		await expect(send('5', Coin.usdc)).rejects.toThrow(/the gas needs about 0.000192 ETH/);
		expect(core.sendTransaction).not.toHaveBeenCalled();
	});

	it('a contract wallet is refused (the bridge cannot credit it); a delegated account pays', async () => {
		h.code = '0x6080604052';
		await expect(send('0.01', Coin.eth)).rejects.toThrow('is a contract wallet');
		await expect(send('5', Coin.usdc)).rejects.toThrow('is a contract wallet');
		expect(core.sendTransaction).not.toHaveBeenCalled();
		h.code = `0xef0100${'11'.repeat(20)}`;
		await send('0.01', Coin.eth);
		expect(core.sendTransaction).toHaveBeenCalledTimes(1);
	});

	it('an account whose code cannot be read pays nothing, and the next press works', async () => {
		h.codeFails = true;
		await expect(send('0.01', Coin.eth)).rejects.toThrow('could not be checked just now');
		expect(core.sendTransaction).not.toHaveBeenCalled();
		h.codeFails = false;
		await send('0.01', Coin.eth);
		expect(core.sendTransaction).toHaveBeenCalledTimes(1);
	});

	it('a transfer that would revert: nothing is signed', async () => {
		h.estimateFails = true;
		await expect(send('5', Coin.usdc)).rejects.toThrow(
			'The deposit would fail on Ethereum (execution reverted), so nothing was sent.'
		);
		await expect(send('0.01', Coin.eth)).rejects.toThrow('would fail on Ethereum');
		expect(core.sendTransaction).not.toHaveBeenCalled();
	});
});
