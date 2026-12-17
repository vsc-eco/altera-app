import { Coin } from '$lib/sendswap/utils/sendOptions';
import { fromChainUnits } from '$lib/currency/chainAmount';
import { ETH_CHAIN_ID, USDC_TOKEN_ADDRESS } from '$lib/constants';
import { isVscTestnet } from '../../../client';

/**
 * What an EVM wallet holds ON ETHEREUM — as opposed to what the bridge holds
 * for it on Magi, which is a different number read from a different place
 * (`fetchEvmBalances` in `$lib/stores/currentBalance`, which reads the
 * bridge's ledger keys). Nothing used to read the first number at all, so the
 * swap card's "Ethereum Mainnet" source offered a confident 0.
 *
 * In the app's smallest units, via `fromChainUnits`, exactly as the Magi
 * column and `connectedBal`'s sats are: the two columns sit beside each other
 * on screen and a difference in convention between them is a wrong balance.
 *
 * An asset is `undefined` when its read FAILED, and `0` only when the chain
 * said zero. Those must stay distinguishable all the way to the screen: a zero
 * balance is the one thing a user acts on without checking, so a failed read
 * has to read as "not known", never as "you have none".
 *
 * Its own module rather than a function in `connectedWalletBalances.ts`,
 * because `currentBalance.ts` needs it too and that file is already imported
 * BY `connectedWalletBalances.ts` — putting it there would be a cycle.
 */
export type EvmOnChainBalances = { eth?: number; usdc?: number };

/**
 * Read both balances on `chainId` — the chain in the user's DID, not whichever
 * chain the wallet is currently switched to, so the figure always belongs to
 * the identity they signed in as. Funds on L2s are out of scope.
 *
 * The two reads settle independently: a USDC hiccup must not blank out an ETH
 * balance that came back fine.
 */
export async function fetchEvmOnChainBalances(
	address: string,
	chainId = ETH_CHAIN_ID
): Promise<EvmOnChainBalances> {
	// initModal() ensures wagmiConfig exists (it is created lazily, and a reload
	// may not have re-created it yet). Safe to call repeatedly.
	//
	// The config is read OFF THE NAMESPACE, after the call. Destructuring it
	// out of the import — which is what this did — copies the value as it
	// stands, so on the first call of a visit the copy is the null that
	// `initModal()` is here to replace, and every balance read as zero.
	const reown = await import('$lib/auth/reown');
	reown.initModal();
	const wagmiConfig = reown.wagmiConfig;
	if (!wagmiConfig) return {};
	const [{ getBalance, readContract }, { erc20Abi, getAddress }] = await Promise.all([
		import('@wagmi/core'),
		import('viem')
	]);
	let owner: `0x${string}`;
	try {
		owner = getAddress(address);
	} catch {
		return {};
	}
	const [native, usdcUnits] = await Promise.allSettled([
		getBalance(wagmiConfig, { address: owner, chainId }),
		readContract(wagmiConfig, {
			address: getAddress(USDC_TOKEN_ADDRESS),
			abi: erc20Abi,
			functionName: 'balanceOf',
			args: [owner],
			chainId
		})
	]);
	const out: EvmOnChainBalances = {};
	if (native.status === 'fulfilled') out.eth = fromChainUnits(native.value.value, Coin.eth);
	else console.warn('On-chain ETH balance read failed:', native.reason);
	if (usdcUnits.status === 'fulfilled') out.usdc = fromChainUnits(usdcUnits.value, Coin.usdc);
	else console.warn('On-chain USDC balance read failed:', usdcUnits.reason);
	return out;
}

/**
 * `did:pkh:eip155:<chainId>:<address>` → chainId, else Ethereum L1.
 *
 * Magi names every Ethereum identity `eip155:1`, on the testnet too (the
 * testnet's own relayer is `did:pkh:eip155:1:0x5979…`), so on the testnet
 * chain 1 means the chain the testnet bridges: Sepolia. Read as mainnet, a
 * Sepolia wallet showed 0 ETH and 0 USDC and could not pay for a swap.
 */
export function chainIdFromDid(did: string | undefined): number {
	const chainId = Number(did?.split(':')[3]);
	if (!chainId || (chainId === 1 && isVscTestnet())) return ETH_CHAIN_ID;
	return chainId;
}
