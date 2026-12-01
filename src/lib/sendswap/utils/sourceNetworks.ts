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
	if (network === Network.btcMainnet.value) return !!auth?.did?.startsWith('did:pkh:bip122:');
	return false;
}
