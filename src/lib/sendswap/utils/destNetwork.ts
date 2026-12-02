/**
 * Where a swap's output settles, decided apart from who is paid.
 *
 * The card used to answer both questions with one switch. "Keep on Magi"
 * meant "pay me", and the destination effect pinned `Network.magi` whenever
 * the recipient was the user's own wallet, so the normal swap — pay from your
 * own mainnet balance, receive on mainnet — could not be expressed at all.
 * `destNetworkChoice` already existed and already defaulted to 'mainnet'; it
 * was simply unreachable for that branch, so the only route to a mainnet
 * payout was "Send to address" and typing your own address.
 *
 * Splitting them turns up two cases a single switch could hide, and both are
 * reasons rather than dead buttons:
 *
 *   - the asset has no mainnet form (a custom token, sHBD), so there is
 *     nowhere for it to settle but Magi;
 *   - the signed-in wallet cannot receive on that chain. "Pay myself" resolves
 *     to `getUsernameFromAuth`, a Hive name under aioha and an address under
 *     reown, so a wallet login settling to Hive L1 would be addressed
 *     `hive:bc1q…` — which reverts the router call on chain and spends the RC
 *     for nothing. Typing an address is exempt: that is the user naming a
 *     recipient rather than the app assuming one.
 *
 * Kept out of the card because getting it wrong misroutes money, and a pure
 * function can be tested for each pair instead of driven through the UI.
 */
import { Network, getToOption } from './sendOptions';

export type DestRecipient = 'wallet' | 'address';
export type DestNetworkChoice = 'mainnet' | 'magi';

export type DestResolution = {
	/** The network the output will actually settle on. */
	network: Network;
	/**
	 * Why mainnet settlement is unavailable, when it is. The card turns this
	 * into a sentence, because the asset's display name and the chain's label
	 * live there and differ on testnet.
	 */
	blocked?: 'magi-only-asset' | 'wallet-cannot-receive';
};

/**
 * The mainnet a coin can settle ON, or Magi when it has none.
 *
 * Lightning is excluded deliberately: it is a rail the app bridges over, not
 * a network a swap output is delivered to.
 */
export function mainnetSwapDest(coinValue: string | undefined): Network {
	const opt = getToOption(coinValue);
	const external = opt?.networks.find(
		(n) => n.value !== Network.magi.value && n.value !== Network.lightning.value
	);
	return external ?? Network.magi;
}

/**
 * Whether the signed-in login can be PAID on `network` without being told an
 * address — i.e. whether `getUsernameFromAuth` yields an identity that chain
 * can deliver to.
 *
 * A Hive login is a Hive account, so it can receive on Hive and nowhere else.
 * A reown login is an address, and which chain it belongs to is in its DID:
 * `did:pkh:bip122:…` is a Bitcoin address, `did:pkh:eip155:…` an EVM one.
 */
export function canUseMainnetSelf(
	network: string,
	did: string | undefined,
	provider: string | undefined
): boolean {
	if (network === Network.hiveMainnet.value) return provider === 'aioha';
	if (network === Network.btcMainnet.value) return !!did?.startsWith('did:pkh:bip122:');
	if (network === Network.ethMainnet.value) return !!did?.startsWith('did:pkh:eip155:');
	return false;
}

/**
 * The network the output settles on, and why mainnet is unavailable when it is.
 *
 * It never overwrites the user's stored preference: selecting a Magi-only
 * token and then HBD again returns to mainnet rather than sticking on Magi,
 * because the block is reported here and the choice is left where it was.
 */
export function resolveDestNetwork(args: {
	toCoin: string | undefined;
	choice: DestNetworkChoice;
	recipient: DestRecipient;
	did: string | undefined;
	provider: string | undefined;
}): DestResolution {
	const mainnet = mainnetSwapDest(args.toCoin);
	if (mainnet.value === Network.magi.value) {
		return { network: Network.magi, blocked: 'magi-only-asset' };
	}
	if (args.recipient === 'wallet' && !canUseMainnetSelf(mainnet.value, args.did, args.provider)) {
		return { network: Network.magi, blocked: 'wallet-cannot-receive' };
	}
	return { network: args.choice === 'magi' ? Network.magi : mainnet };
}
