import { Network } from './sendOptions';

type AuthLike = { provider?: string; did?: string } | undefined | null;

/**
 * Whether a swap can be FUNDED from `network` by the person behind this login
 * — not "can this wallet sign there itself", which is a narrower question and
 * the one this used to answer.
 *
 * - Magi: any login (the swap is a Magi call it signs).
 * - Hive: ANY login. The HIVE/HBD leave a Hive account in the same Hive
 *   transaction as the swap (the gateway deposit), so a Hive signature is
 *   required — but a login that cannot give one can connect a Hive account to
 *   give it: type the username, sign with Keychain, HiveAuth, Ledger, Peak
 *   Vault or MetaMask Snap. `needsHiveConnection` below says when that step is
 *   still outstanding, and the swap card asks for it inline on the source.
 *   Refusing the source instead left a wallet login with no route to the HIVE
 *   it holds on Hive: the card hid Hive Mainnet and offered Magi, where that
 *   balance is not.
 * - Bitcoin: ANY login. Only a Bitcoin wallet login can have the app send the
 *   BTC, but the swap is funded by paying an address the mapping bot issues,
 *   which a Hive or EVM user pays by hand or by QR. A failed swap goes back to
 *   the address that sent it, proven by the bot, so the login not being a
 *   Bitcoin one costs nothing (BtcSwapDeposit, swapDeposit.ts).
 * - Ethereum: ANY login but a Reown Bitcoin one. An EVM signature IS required
 *   here — the swap rides in the calldata of a transfer the depositor signs,
 *   so unlike BTC there is no address someone on another chain could pay
 *   instead — but that signature does not have to come from the LOGIN. A
 *   wallet installed in this browser can sign beside a Hive login without
 *   becoming it, which is what the Ethereum deposit page already does
 *   (EthereumDeposit.svelte, inside `withSideWallet`). `needsEvmWallet` below
 *   says when that signature is still outstanding.
 */
export function canPayFrom(network: string, auth: AuthLike): boolean {
	if (network === Network.magi.value) return true;
	if (network === Network.hiveMainnet.value) return true;
	if (network === Network.btcMainnet.value) return true;
	// Ethereum. The instruction rides in the calldata of a transfer to the
	// bridge vault (eth/evmSwapDeposit.ts), or in `MagiDeposit.depositToken`'s
	// recipient for USDC, so an EVM signature is genuinely required — but the
	// EVM wallet need not be the login:
	//
	//  - an EVM login signs it itself, through Reown;
	//  - any other login has a wallet installed in this browser sign it beside
	//    the login, never becoming it (sideWallet.ts). This is the same route
	//    the Ethereum deposit page takes for a Hive login, and it is why
	//    refusing the source here was wrong: it left a Hive user holding ETH on
	//    Ethereum no way to swap it, while the card offered Magi, where that
	//    balance is not.
	//
	// A Reown BITCOIN login is the exception, and not for the signature's sake:
	// asking a browser Ethereum wallet to sign while Reown holds the login lets
	// Reown's own connectors adopt that wallet and replace the login
	// (sideWallet.ts). The deposit page refuses the same combination for the
	// same reason and says to use Hive or the Ethereum wallet itself.
	if (network === Network.ethMainnet.value) {
		if (auth?.did?.startsWith('did:pkh:eip155:')) return true;
		return auth?.provider !== 'reown';
	}
	return false;
}

/** The whole auth object, not just its value: `status` says whether `value`
 *  being absent means "logged out" or "not known yet". */
type AuthStateLike = { status?: string; value?: AuthLike } | undefined | null;

/**
 * Whether a source held in state must be moved to the same coin on Magi,
 * because the signed-in wallet cannot pay from it.
 *
 * Only ever true for a login we have actually resolved. `_hiveAuthStore`
 * starts `{ status: 'pending' }` with no `value` (auth/store.ts), and
 * `SendSwap.applyStartDetails` restores the stored source synchronously at
 * mount, so a "pending" login plus a stored Hive source reads exactly like a
 * wallet login that cannot pay from Hive. Acting on it rewrote the source to
 * Magi before the login landed, nothing put it back (Magi is payable by
 * everyone, so this never fires again), and SendSwap's persistence effect
 * wrote the result to localStorage — losing the preference for good rather
 * than for the session.
 *
 * Logged out ('none') nothing is replaced either: there is no wallet for the
 * source to be incompatible with, and the balance check already blocks Review.
 */
export function mustMoveSourceToMagi(network: string, auth: AuthStateLike): boolean {
	// `value` as well as `status`: without it there is no wallet to judge the
	// source against, and `canPayFrom` would refuse everything but Magi — the
	// same bad write, from a half-built auth object instead of a pending one.
	if (auth?.status !== 'authenticated' || !auth.value) return false;
	if (network === Network.magi.value) return false;
	return !canPayFrom(network, auth.value);
}

/**
 * Whether the source step should OFFER `network` for the login as it stands.
 *
 * `canPayFrom` answers for a wallet that exists. This answers when one does
 * not yet: until the login resolves — `{ status: 'pending' }` at mount, or
 * 'none' on the logged-out swap screen, which is the app's front door — nothing
 * is hidden. There is no wallet for the source to be incompatible with, the
 * balance check and Review already refuse what cannot be signed, and hiding it
 * instead told a logged-out visitor that HIVE and HBD cannot be swapped from
 * Hive at all: the only source left was Magi, so "mainnet" could not be picked.
 *
 * Same guard as `mustMoveSourceToMagi`, for the same reason — one half decides
 * what is offered, the other what a stale selection is moved to, and they have
 * to agree about a login that is not there.
 */
export function isSourceOffered(network: string, auth: AuthStateLike): boolean {
	if (auth?.status !== 'authenticated' || !auth.value) return true;
	return canPayFrom(network, auth.value);
}

/**
 * Is a Hive signature still missing for a source on Hive L1?
 *
 * `canPayFrom` says Hive Mainnet can fund a swap from any login, because any
 * login can connect a Hive account to sign the gateway deposit. This says
 * whether that has happened yet — i.e. whether the card should ask for a Hive
 * username and a Hive wallet signature before Review.
 *
 * Only ever true for a login we have actually resolved, for the same reason
 * `mustMoveSourceToMagi` is: `{ status: 'pending' }` at mount reads exactly
 * like a wallet login, and asking a Hive user to connect Hive for the first
 * frame of every page load is worse than asking a frame late.
 *
 * `send()` keeps its own refusal for this case (sendUtils: a reown login with
 * a Hive-L1 source), which is the backstop — this is what puts the reason, and
 * the way out of it, on screen before anything is signed.
 */
export function needsHiveConnection(network: string, auth: AuthStateLike): boolean {
	if (network !== Network.hiveMainnet.value) return false;
	if (auth?.status !== 'authenticated' || !auth.value) return false;
	return auth.value.provider !== 'aioha';
}

/**
 * Is an Ethereum wallet signature still missing for a source on Ethereum?
 *
 * The mirror of `needsHiveConnection`, one chain over. `canPayFrom` says
 * Ethereum can fund a swap from any login but a Reown Bitcoin one, because a
 * wallet installed in this browser can sign the transfer to the bridge vault
 * beside the login. This says whether that signature still has to be asked
 * for — i.e. whether the card should name the wallet step before Review, and
 * whether Review signs through Reown (the login's own wallet) or through a
 * browser wallet picked there.
 *
 * It is NOT a refusal and must not gate Review: unlike the Hive case there is
 * nothing for the user to connect first. The wallet is chosen at the moment of
 * signing, from the wallets this browser announces (EIP-6963), and the deposit
 * itself re-checks the account, its balance and its gas before anything is
 * signed (`sendMagiDepositFromBrowserWallet`, `sendVaultSwapFromBrowserWallet`).
 *
 * Only ever true for a login we have actually resolved, for the same reason the
 * three rules above are: `{ status: 'pending' }` is the first frame of every
 * page load and reads exactly like a non-EVM login.
 */
export function needsEvmWallet(network: string, auth: AuthStateLike): boolean {
	if (network !== Network.ethMainnet.value) return false;
	if (auth?.status !== 'authenticated' || !auth.value) return false;
	// Never ask about a source that is not offered: a Reown Bitcoin login is
	// refused by `canPayFrom` and must not be shown a wallet step instead.
	if (!canPayFrom(network, auth.value)) return false;
	return !auth.value.did?.startsWith('did:pkh:eip155:');
}

/** The wallet a source chain is paid from, as the card names it. */
export type SourceWallet = 'hive' | 'evm' | 'btc';

/**
 * Which wallet has to be the login before a swap can be paid from `network`,
 * or `undefined` when the login already is that wallet (or the source is Magi).
 *
 * The owner's rule (17.12): the asset being paid must be in the wallet that is
 * connected. HIVE/HBD on Hive are paid by a Hive login, ETH/USDC on Ethereum by
 * an EVM wallet login, BTC on Bitcoin by a Bitcoin wallet login. Any other
 * pairing gets one instruction, to connect that wallet, and Review stays shut
 * until it is. It replaces the two routes that let a login pay from a chain it
 * is not on: a browser Ethereum wallet signing beside a Hive login at Review,
 * and a hand-paid Bitcoin deposit address for a Hive or EVM login.
 *
 * Only for a login we have actually resolved, as the rules above:
 * `{ status: 'pending' }` is the first frame of every page load, and logged out
 * the card's own Connect button is the instruction.
 */
export function walletNeededToPay(network: string, auth: AuthStateLike): SourceWallet | undefined {
	if (auth?.status !== 'authenticated' || !auth.value) return undefined;
	const did = auth.value.did ?? '';
	if (network === Network.hiveMainnet.value) {
		return auth.value.provider === 'aioha' ? undefined : 'hive';
	}
	if (network === Network.ethMainnet.value) {
		return did.startsWith('did:pkh:eip155:') ? undefined : 'evm';
	}
	if (network === Network.btcMainnet.value) {
		return did.startsWith('did:pkh:bip122:') ? undefined : 'btc';
	}
	return undefined;
}

/**
 * The asset the swap card opens on for the connected wallet (owner 17.12):
 * HIVE on Hive for a Hive wallet (Keychain, HiveAuth, HiveSigner, Ledger,
 * Peak Vault, MetaMask Snap), ETH on Ethereum for an EVM wallet (MetaMask,
 * WalletConnect, Coinbase and the rest Reown connects), BTC on Bitcoin for a
 * Bitcoin wallet (Leather, Xverse, ...).
 *
 * Decided by the wallet's family, not its brand, through `walletNeededToPay`:
 * the same rule that asks for a wallet to be connected, so the card can never
 * open on an asset it would then say needs another wallet. `undefined` until
 * a login has resolved.
 */
export function walletOwnSource(
	auth: AuthStateLike
): { coin: 'hive' | 'eth' | 'btc'; network: Network } | undefined {
	if (auth?.status !== 'authenticated' || !auth.value) return undefined;
	const own: [Network, 'hive' | 'eth' | 'btc'][] = [
		[Network.hiveMainnet, 'hive'],
		[Network.ethMainnet, 'eth'],
		[Network.btcMainnet, 'btc']
	];
	for (const [network, coin] of own) {
		if (walletNeededToPay(network.value, auth) === undefined) return { coin, network };
	}
	return undefined;
}
