/**
 * Deposits from Ethereum into the Magi EVM bridge.
 *
 * The bridge credits a plain ETH or ERC-20 transfer to the active vault to the
 * SENDER's Magi account (did:pkh:eip155), and a plain ETH transfer may carry
 * UTF-8 calldata "deposit_to=<Magi account>" to credit someone else
 * (evm-mapping-contract handlers.go parseCalldataInstructions). So:
 *  - logged in with an Ethereum wallet: a plain transfer from that wallet, sent
 *    here through wagmi, lands on the same account;
 *  - any login (Hive included): ETH or USDC through the MagiDeposit contract,
 *    whose call names the account to credit (sendMagiDepositFromBrowserWallet);
 *    The page lists the wallets installed in the browser (EIP-6963) and asks the
 *    chosen one to sign; no address or hex data is shown to copy.
 */
import {
	estimateGas,
	getAccount,
	getBalance,
	getGasPrice,
	readContract,
	sendTransaction,
	switchChain,
	waitForTransactionReceipt,
	writeContract
} from '@wagmi/core';
import {
	encodeFunctionData,
	erc20Abi,
	formatEther,
	formatUnits,
	getAddress,
	isAddress,
	toHex,
	type Hex
} from 'viem';
import { SimulateContractCallsStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { initModal, wagmiConfig } from '$lib/auth/reown';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { toChainUnits } from '$lib/currency/chainAmount';
import { Coin } from '$lib/sendswap/utils/sendOptions';
import { ETH_CHAIN_ID, EVM_BRIDGE_CONTRACT_ID, USDC_TOKEN_ADDRESS } from '$lib/constants';

/**
 * The address deposits go to: the bridge's active vault generation, read with
 * a vaultInfo dry run (null if the node cannot say or no generation is active).
 */
export async function fetchActiveVaultAddress(callerDid: string): Promise<string | null> {
	try {
		const res = await queryOnce(new SimulateContractCallsStore(), {
			variables: {
				account: callerDid,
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
			policy: 'NetworkOnly'
		});
		const sim = res.data?.simulateContractCalls?.[0];
		if (!sim?.success || !sim.ret) return null;
		const info = JSON.parse(sim.ret) as {
			active?: number;
			generations?: { generation: number; address?: string; status?: string }[];
		};
		const gen = info.generations?.find((g) => g.generation === info.active);
		return gen?.address ? getAddress(gen.address) : null;
	} catch (err) {
		console.error('vaultInfo dry run failed', err);
		return null;
	}
}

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
							action: 'depositAddress',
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
		console.error('depositAddress dry run failed', err);
		return null;
	}
}

/**
 * Send ETH or USDC from the connected Ethereum wallet to the vault, credited to
 * that wallet's own Magi account. Returns the Ethereum transaction hash once it
 * is mined (the bridge credits it after finality and a header proof).
 */
export async function sendBridgeDepositFromWallet(
	amount: CoinAmount<Coin>,
	vaultAddress: string,
	/** The address the user is logged in with: the deposit is credited to the
	 *  sender, so a wallet switched to another account must not send. */
	expectedAddress: string,
	/**
	 * Routing intent as UTF-8 calldata, for a swap paid with ETH
	 * (evmSwapDeposit.ts). ETH only: an ERC-20 Transfer carries no
	 * depositor-signed intent, so the bridge never reads it and the deposit
	 * would settle to the sender while the user was told it swapped.
	 */
	instruction?: string
): Promise<Hex> {
	initModal();
	const config = wagmiConfig;
	if (!config) throw new Error('The Ethereum wallet is not ready. Reload and try again.');
	const account = getAccount(config);
	if (!account.address) throw new Error('Connect your Ethereum wallet first.');
	if (account.address.toLowerCase() !== expectedAddress.toLowerCase()) {
		throw new Error(
			`Your wallet is on ${account.address}, not ${expectedAddress} that you are logged in with. ` +
				'Switch back to that account: a deposit is credited to the address that sends it.'
		);
	}
	if (account.chainId !== ETH_CHAIN_ID) await switchChain(config, { chainId: ETH_CHAIN_ID });
	const vault = getAddress(vaultAddress);
	const value = BigInt(toChainUnits(amount));
	const isEth = amount.coin.value === Coin.eth.value;
	if (!isEth && amount.coin.value !== Coin.usdc.value)
		throw new Error(`${amount.coin.label} cannot be deposited through the EVM bridge`);
	if (instruction && !isEth)
		throw new Error(
			`A swap cannot be paid with ${amount.coin.label} from Ethereum: only a plain ETH ` +
				'transfer carries routing intent the bridge reads. Deposit it first, then swap on Magi.'
		);
	// The bridge reads this as the raw tx data field, so it goes on the wire as
	// the hex of its UTF-8 bytes — not as an ABI-encoded call.
	const instructionData: Hex | undefined = instruction ? toHex(instruction) : undefined;
	// The same checks as the browser-wallet deposit (magiDeposit.ts): the wallet
	// must hold the amount and the ETH for the gas, and the transfer must
	// simulate, before anything is signed. A transfer the wallet cannot cover
	// can only be priced with a fallback gas limit (owner 11-20: "$11 ... $79").
	const from = account.address;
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
	let gas: bigint;
	try {
		gas = await estimateGas(config, {
			account: from,
			to: isEth ? vault : usdc,
			value: isEth ? value : 0n,
			data: isEth
				? instructionData
				: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [vault, value] }),
			chainId: ETH_CHAIN_ID
		});
	} catch (err) {
		const m = (err as { shortMessage?: string; message?: string })?.shortMessage ?? String(err);
		throw new Error(`The deposit would fail on Ethereum (${m}), so nothing was sent.`);
	}
	const gasPrice = await getGasPrice(config, { chainId: ETH_CHAIN_ID });
	const needEth = (gas * gasPrice * 12n) / 10n + (isEth ? value : 0n);
	if (ethHeld < needEth)
		throw new Error(
			`The wallet holds ${formatEther(ethHeld)} ETH; ${isEth ? 'the deposit plus its gas' : 'the gas'} needs about ${formatEther(needEth)} ETH, so nothing was sent.`
		);
	let hash: Hex;
	if (amount.coin.value === Coin.eth.value) {
		hash = await sendTransaction(config, {
			to: vault,
			value,
			data: instructionData,
			chainId: ETH_CHAIN_ID
		});
	} else if (amount.coin.value === Coin.usdc.value) {
		hash = await writeContract(config, {
			address: getAddress(USDC_TOKEN_ADDRESS),
			abi: erc20Abi,
			functionName: 'transfer',
			args: [vault, value],
			chainId: ETH_CHAIN_ID
		});
	} else {
		throw new Error(`${amount.coin.label} cannot be deposited through the EVM bridge`);
	}
	const receipt = await waitForTransactionReceipt(config, { hash, chainId: ETH_CHAIN_ID });
	if (receipt.status !== 'success') throw new Error(`The deposit transaction reverted (${hash}).`);
	return hash;
}

/** Block explorer link for an Ethereum transaction (Sepolia on testnet). */
export function etherscanTxUrl(hash: string): string {
	return ETH_CHAIN_ID === 1
		? `https://etherscan.io/tx/${hash}`
		: `https://sepolia.etherscan.io/tx/${hash}`;
}
