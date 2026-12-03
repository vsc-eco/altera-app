import { Network } from './sendOptions';

type AuthLike = { provider?: string; did?: string } | undefined | null;

/**
 * Whether the signed-in wallet can pay a swap from `network`.
 *
 * - Magi: any login (the swap is a Magi call it signs).
 * - Hive: only a Hive login; the HIVE/HBD leave the Hive wallet in the same
 *   Hive transaction as the swap (the gateway deposit).
 * - Bitcoin: a Bitcoin wallet login, which sends the BTC from the app.
 *
 * Anything else ("Mainnet 0 available" for a source the wallet cannot sign)
 * used to be offered and then failed at the balance check or, for a wallet
 * login on Hive, reached an op builder that moves nothing from Hive.
 */
export function canPayFrom(network: string, auth: AuthLike): boolean {
	if (network === Network.magi.value) return true;
	if (network === Network.hiveMainnet.value) return auth?.provider === 'aioha';
	// Bitcoin: ANY login. Only a Bitcoin wallet login can have the app send the
	// BTC, but the swap is funded by paying an address the mapping bot issues,
	// which a Hive or EVM user pays by hand or by QR. A failed swap goes back to
	// the address that sent it, proven by the bot, so the login not being a
	// Bitcoin one costs nothing (BtcSwapDeposit, swapDeposit.ts).
	if (network === Network.btcMainnet.value) return true;
	// Ethereum: an EVM wallet login, which signs the transfer to the bridge
	// vault carrying the swap in its calldata (eth/evmSwapDeposit.ts). Only
	// native ETH for now: a USDC swap from Ethereum goes through MagiDeposit once
	// the bridge reads instructions there (EXPLICIT-1), never as a deposit first.
	//
	// Unlike BTC this DOES need the matching login: the instruction rides in the
	// calldata of a transfer the depositor signs, so there is no address a user
	// on another chain could pay instead.
	if (network === Network.ethMainnet.value) return !!auth?.did?.startsWith('did:pkh:eip155:');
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
