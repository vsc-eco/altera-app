/**
 * Deposits from Ethereum into the Magi EVM bridge.
 *
 * Every deposit names what it is for (EXPLICIT-1, the THORChain memo rule): the
 * bridge credits or swaps a deposit only on its depositor's own signed
 * instructions and sends anything else back on Ethereum. ETH carries them as
 * UTF-8 calldata to the vault ("deposit_to=<Magi account>", or a swap); a token
 * goes through MagiDeposit.depositToken, which names the account. So:
 *  - logged in with an Ethereum wallet: sent here through wagmi, naming the
 *    login's own account (sendBridgeDepositFromWallet);
 *  - any login (Hive included): ETH or USDC through the MagiDeposit contract,
 *    whose call names the account to credit (sendMagiDepositFromBrowserWallet);
 *    The page lists the wallets installed in the browser (EIP-6963) and asks the
 *    chosen one to sign; no address or hex data is shown to copy.
 */
import {
	estimateGas,
	getAccount,
	getBalance,
	getBytecode,
	getGasPrice,
	readContract,
	sendTransaction,
	switchChain,
	waitForTransactionReceipt
} from '@wagmi/core';
import { erc20Abi, formatEther, formatUnits, getAddress, isAddress, toHex, type Hex } from 'viem';
import { SimulateContractCallsStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { initModal, wagmiConfig } from '$lib/auth/reown';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { sentNotSeen } from '../outcomeUnknown';
import { toChainUnits } from '$lib/currency/chainAmount';
import { Coin } from '$lib/sendswap/utils/sendOptions';
import { ETH_CHAIN_ID, EVM_BRIDGE_CONTRACT_ID, USDC_TOKEN_ADDRESS } from '$lib/constants';
import { readAgreed } from '$lib/nodeSelection/agreedRead';
import {
	DEPOSIT_TOKEN_GAS_BEFORE_APPROVE,
	depositTiming,
	depositRecipientCapFor,
	magiDepositTxs
} from './magiDeposit';

/**
 * The address deposits go to: the bridge's active vault generation, as nodes of
 * two operators name it (readAgreed; null otherwise).
 *
 * ALTERA-SINGLE-NODE-DEPOSIT-DEST-1: it used to come from one node's vaultInfo
 * dry run, so one lying or hijacked node could name its own "vault" (and, by
 * CREATE2, its own MagiDeposit) and every ETH/USDC deposit and ETH-paid swap
 * went there.
 */
export async function fetchActiveVaultAddress(callerDid: string): Promise<string | null> {
	return readAgreed<{ simulateContractCalls?: { success?: boolean; ret?: string | null }[] }>(
		'vault',
		VAULT_QUERY,
		{
			input: {
				tx_id: `altera-vault-${Date.now()}`,
				required_auths: [callerDid],
				calls: [
					{
						contract_id: EVM_BRIDGE_CONTRACT_ID,
						action: 'vaultInfo',
						payload: '{}',
						rc_limit: 5000
					}
				]
			}
		},
		(data) => {
			const sim = data.simulateContractCalls?.[0];
			if (!sim?.success || !sim.ret) throw new Error('no vaultInfo');
			const info = JSON.parse(sim.ret) as {
				active?: number;
				generations?: { generation: number; address?: string }[];
			};
			const gen = info.generations?.find((g) => g.generation === info.active);
			return gen?.address && isAddress(gen.address) ? getAddress(gen.address) : null;
		}
	);
}

const VAULT_QUERY = `query VaultCheck($input: SimulateContractCallsInput!) {
	localNodeInfo { last_processed_block }
	simulateContractCalls(input: $input) { success ret }
}`;

/** The calldata a plain ETH deposit carries to credit `recipient` (e.g. "hive:alice"). */
export function depositToCalldata(recipient: string): Hex {
	return toHex(`deposit_to=${recipient}`);
}

/**
 * The active vault generation's MagiDeposit contract (account-mapping
 * l1-deposit/MagiDeposit.sol), read with a depositAddress dry run: null until the
 * bridge has attested its code. Its deposit(recipient) and
 * depositToken(token, amount, recipient) credit ANY Magi account the call names
 * (RP-7), so a Hive account can be credited ETH and USDC without hex data.
 */
export async function fetchDepositContractAddress(callerDid: string): Promise<string | null> {
	return readDepositContract(callerDid, 'depositAddress');
}

/**
 * The active vault generation's MagiDepositV2 (256-byte recipient,
 * AFFILIATE-HBD-1), read with a depositAddressV2 dry run: null until the bridge
 * has attested its code, and on a bridge from before it (no such action). A
 * USDC swap uses it when it is there, so the OsaSwap fee fits every receiver.
 */
export async function fetchDepositContractV2Address(callerDid: string): Promise<string | null> {
	return readDepositContract(callerDid, 'depositAddressV2');
}

async function readDepositContract(
	callerDid: string,
	action: 'depositAddress' | 'depositAddressV2'
): Promise<string | null> {
	try {
		const res = await queryOnce(new SimulateContractCallsStore(), {
			variables: {
				account: callerDid,
				input: {
					tx_id: `altera-deposit-contract-${Date.now()}`,
					required_auths: [callerDid],
					calls: [
						{
							contract_id: EVM_BRIDGE_CONTRACT_ID,
							action,
							payload: '',
							rc_limit: 5000
						}
					]
				}
			},
			policy: 'NetworkOnly'
		});
		const sim = res.data?.simulateContractCalls?.[0];
		const ret = sim?.success ? (sim.ret ?? '').trim().replace(/^"|"$/g, '') : '';
		return isAddress(ret) ? getAddress(ret) : null;
	} catch (err) {
		console.error(`${action} dry run failed`, err);
		return null;
	}
}

/**
 * What a deposit from the Ethereum-wallet login carries. The bridge credits or
 * swaps a deposit ONLY on its depositor's own signed instructions (EXPLICIT-1,
 * THORChain's memo rule); a deposit with none is sent back on Ethereum, never
 * credited, so nothing is ever sent here without one:
 *  - `creditTo`: the Magi account to credit (the login's own did:pkh).
 *    ETH: the transfer to the vault carries "deposit_to=<account>" as calldata.
 *    USDC: MagiDeposit.depositToken(USDC, amount, <account>), after an approve
 *    when the allowance is short (a plain ERC-20 transfer cannot carry one).
 *    `depositContract` is the active MagiDeposit (read here when absent).
 *  - `instruction`: a swap paid with ETH (evmSwapDeposit.ts), as calldata.
 * Both work on the bridge as it is today and after its EXPLICIT-1 update.
 */
export type WalletDepositRoute =
	| { creditTo: string; depositContract?: string }
	/** A swap. ETH carries the instruction as calldata and needs nothing else;
	 *  USDC carries it as MagiDeposit.depositToken's `recipient`, so it needs
	 *  that contract's address — there is no `creditTo` to derive it from. */
	| { instruction: string; depositContract?: string };

/** A Magi account a deposit may name: a Hive account or an Ethereum did:pkh.
 *  Nothing else, so the calldata can never carry a second instruction. */
export function isCreditableAccount(account: string): boolean {
	return (
		/^hive:[a-z][a-z0-9.-]{2,15}$/.test(account) ||
		/^did:pkh:eip155:[0-9]+:0x[0-9a-fA-F]{40}$/.test(account)
	);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Send ETH or USDC from the connected Ethereum wallet into the bridge, credited
 * to the account `route` names or swapped by its instruction. Returns the hash
 * of the transaction that carries the deposit once it is mined (the bridge acts
 * on it after finality and a header proof).
 */
export async function sendBridgeDepositFromWallet(
	amount: CoinAmount<Coin>,
	vaultAddress: string,
	/** The address the user is logged in with: a refund of anything that does
	 *  not go through goes back to the sending address, so a wallet switched to
	 *  another account must not send. */
	expectedAddress: string,
	route: WalletDepositRoute
): Promise<Hex> {
	initModal();
	const config = wagmiConfig;
	if (!config) throw new Error('The Ethereum wallet is not ready. Reload and try again.');
	const account = getAccount(config);
	if (!account.address) throw new Error('Connect an EVM wallet to deposit.');
	if (account.address.toLowerCase() !== expectedAddress.toLowerCase()) {
		throw new Error(
			`Your wallet is on ${account.address}, not ${expectedAddress} that you are logged in with. ` +
				'Switch back to that account: anything that cannot be credited is refunded to the address that sent it.'
		);
	}
	const isEth = amount.coin.value === Coin.eth.value;
	if (!isEth && amount.coin.value !== Coin.usdc.value)
		throw new Error(`${amount.coin.label} cannot be deposited through the EVM bridge`);
	const instruction = 'instruction' in route ? route.instruction.trim() : undefined;
	const creditTo = 'creditTo' in route ? route.creditTo.trim() : '';
	if (instruction === undefined && !isCreditableAccount(creditTo))
		throw new Error('The deposit does not name a Magi account to credit, so nothing was sent.');
	if (instruction !== undefined && !instruction)
		throw new Error('The swap has no instructions, so nothing was sent.');
	// USDC used to be refused here: an ERC-20 Transfer carries no
	// depositor-signed intent, so there was no channel for it. There is now —
	// MagiDeposit.depositToken's `recipient`, which the depositor signs as part
	// of their own call and which the bridge has read since account-mapping
	// PR #35 went live on mainnet (2026-12-06). The USDC branch below passes
	// the instruction where the account normally goes.
	// The bound is the deposit contract's (MagiDeposit 128, MagiDepositV2 256),
	// checked once the contract is known, below.
	if (account.chainId !== ETH_CHAIN_ID) await switchChain(config, { chainId: ETH_CHAIN_ID });
	const vault = getAddress(vaultAddress);
	const value = BigInt(toChainUnits(amount));
	// The same checks as the browser-wallet deposit (magiDeposit.ts): the wallet
	// must hold the amount and the ETH for the gas, and every transaction must
	// simulate, before anything is signed (owner 11-20: "$11 ... $79").
	const from = account.address;
	// A contract wallet (a Safe) pays from inside another transaction: the bridge
	// reads only transactions sent to the vault, so its ETH is never credited.
	// Nor can it sign on Magi (EthDID.Verify), so what it deposits or swaps to its
	// own account stays there for good. 0xef0100 is a normal account with a delegate (EIP-7702).
	if (isEth || (instruction ?? creditTo).toLowerCase().includes(from.toLowerCase())) {
		const code = await getBytecode(config, { address: from, chainId: ETH_CHAIN_ID }).catch(() => {
			throw new Error(
				'Your Ethereum account could not be checked just now, so nothing was sent. Try again in a moment.'
			);
		});
		if (code && code !== '0x' && !code.startsWith('0xef0100'))
			throw new Error(
				`${from} is a contract wallet, which the bridge cannot credit, so nothing was sent. Log in with a normal Ethereum account instead.`
			);
	}
	const usdc = getAddress(USDC_TOKEN_ADDRESS);
	const ethHeld = (await getBalance(config, { address: from, chainId: ETH_CHAIN_ID })).value;
	const held = isEth
		? ethHeld
		: await readContract(config, {
				address: usdc,
				abi: erc20Abi,
				functionName: 'balanceOf',
				args: [from],
				chainId: ETH_CHAIN_ID
			});
	if (held < value) {
		const d = amount.coin.decimalPlaces;
		throw new Error(
			`The wallet holds ${formatUnits(held, d)} ${amount.coin.label}, less than the ${formatUnits(value, d)} ${amount.coin.label} to deposit, so nothing was sent.`
		);
	}
	const failed = (err: unknown) => {
		const m = (err as { shortMessage?: string; message?: string })?.shortMessage ?? String(err);
		return new Error(`The deposit would fail on Ethereum (${m}), so nothing was sent.`);
	};
	const gasPrice = await getGasPrice(config, { chainId: ETH_CHAIN_ID });
	const coverGas = (gas: bigint) => {
		const needEth = (gas * gasPrice * 12n) / 10n + (isEth ? value : 0n);
		if (ethHeld < needEth)
			throw new Error(
				`The wallet holds ${formatEther(ethHeld)} ETH; ${isEth ? 'the deposit plus its gas' : 'the gas'} needs about ${formatEther(needEth)} ETH, so nothing was sent.`
			);
	};
	const mined = async (hash: Hex) => {
		const receipt = await waitForTransactionReceipt(config, { hash, chainId: ETH_CHAIN_ID }).catch(
			(err) => {
				throw sentNotSeen(hash, err);
			}
		);
		if (receipt.status !== 'success')
			throw new Error(`The deposit transaction reverted (${hash}).`);
		return hash;
	};

	if (isEth) {
		// The instructions ride as the raw tx data field: the hex of their UTF-8
		// bytes, not an ABI-encoded call (parseCalldataInstructions).
		const data = toHex(instruction ?? `deposit_to=${creditTo}`);
		let gas: bigint;
		try {
			gas = await estimateGas(config, {
				account: from,
				to: vault,
				value,
				data,
				chainId: ETH_CHAIN_ID
			});
		} catch (err) {
			throw failed(err);
		}
		coverGas(gas);
		return mined(await sendTransaction(config, { to: vault, value, data, chainId: ETH_CHAIN_ID }));
	}

	// USDC through the MagiDeposit contract, whose depositToken names the account
	// — or, for a swap, carries the instruction in that same argument.
	const routeContract = 'depositContract' in route ? route.depositContract : undefined;
	// A swap route has no `creditTo` to derive the contract from, so its caller
	// has to supply it (ReviewSwap reads it alongside the vault).
	const found =
		routeContract ??
		(instruction === undefined ? await fetchDepositContractAddress(creditTo) : null);
	if (!found)
		throw new Error(
			'The bridge deposit contract could not be read just now. Try again in a moment.'
		);
	const dc = getAddress(found);
	// Only ever the MagiDeposit the bridge derives for its own vault (CREATE2), as
	// on the any-login path (sendMagiDepositFromBrowserWallet).
	const cap = depositRecipientCapFor(vault, dc);
	if (cap === null)
		throw new Error(
			`The deposit contract ${dc} is not the bridge's MagiDeposit for its vault ${vault}, so nothing was sent.`
		);
	const recipientBytes = new TextEncoder().encode(instruction ?? creditTo).length;
	if (recipientBytes > cap)
		throw new Error(
			`The swap instructions are ${recipientBytes} bytes and a USDC deposit can carry ` +
				`${cap}, so nothing was sent.`
		);
	const allowanceOf = () =>
		readContract(config, {
			address: usdc,
			abi: erc20Abi,
			functionName: 'allowance',
			args: [from, dc],
			chainId: ETH_CHAIN_ID
		});
	// The instruction goes exactly where the account would: `depositToken`'s
	// `recipient`. The bridge reads a recipient that is not a bare identity as
	// an instruction list (`contractDepositInstructions`), and one that IS an
	// identity still means "credit this account" (RP-7), so the two uses of the
	// field cannot be confused for one another.
	const txs = magiDepositTxs(amount, dc, instruction ?? creditTo, await allowanceOf());
	const approve = txs.length > 1 ? txs[0] : undefined;
	const deposit = txs[txs.length - 1];
	let gas = DEPOSIT_TOKEN_GAS_BEFORE_APPROVE;
	try {
		if (approve) {
			gas += await estimateGas(config, {
				account: from,
				to: approve.to,
				data: approve.data,
				chainId: ETH_CHAIN_ID
			});
		} else {
			gas = await estimateGas(config, {
				account: from,
				to: deposit.to,
				data: deposit.data,
				chainId: ETH_CHAIN_ID
			});
		}
	} catch (err) {
		throw failed(err);
	}
	coverGas(gas);
	if (approve) {
		await mined(
			await sendTransaction(config, { to: approve.to, data: approve.data, chainId: ETH_CHAIN_ID })
		);
		// A load-balanced RPC can lag the approve's receipt (Sepolia 11-21).
		for (let i = 0; i < depositTiming.allowanceReads && (await allowanceOf()) < value; i++) {
			await sleep(depositTiming.allowanceReadGapMs);
		}
	}
	return mined(
		await sendTransaction(config, { to: deposit.to, data: deposit.data, chainId: ETH_CHAIN_ID })
	);
}

/** Block explorer link for an Ethereum transaction (Sepolia on testnet). */
export function etherscanTxUrl(hash: string): string {
	return ETH_CHAIN_ID === 1
		? `https://etherscan.io/tx/${hash}`
		: `https://sepolia.etherscan.io/tx/${hash}`;
}
