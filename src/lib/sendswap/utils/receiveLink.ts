/**
 * The Receive tab's two strings: the address a payer types, and the
 * `/transfer?to=…` link its QR carries.
 *
 * OsaSwap has no camera anywhere in it, so "scan with OsaSwap" cannot mean a
 * scanner of our own. The QR holds an `https://` link to this app's own
 * transfer page instead — every phone camera opens one of those without any
 * app being installed — and the transfer flow fills its recipient field from
 * the query string. A payer who uses a different wallet still gets something
 * they can act on: they land on OsaSwap with the recipient already in place.
 *
 * Receive is NOT a deposit address. Everything here names the Magi account,
 * which is where a transfer from another OsaSwap user arrives; bringing funds
 * in from Bitcoin or Hive L1 is the Deposit tab, which issues an address of
 * its own per deposit.
 */
import type { Auth } from '$lib/auth/store';
import { getUsernameFromDid } from '$lib/getAccountName';
import { validateRecipient } from './recipientValidation';

export type ReceiveKind = 'hive' | 'evm' | 'btc';

export type ReceiveTarget = {
	/** The Magi account being paid. */
	did: string;
	/** What a payer types into a recipient field to reach that account. */
	address: string;
	kind: ReceiveKind;
};

/** Names `address`, so the reader can tell it is the thing they expected. */
export const RECEIVE_KIND_LABEL: Record<ReceiveKind, string> = {
	hive: 'Your Hive username',
	evm: 'Your Ethereum address',
	btc: 'Your Bitcoin address'
};

/**
 * Who to show as the payee.
 *
 * Taken from the DID rather than from `auth.value.address`, because the DID is
 * the account the ledger actually credits and is already normalised: an EVM
 * wallet reports whatever casing it likes, while `did:pkh:eip155:…` is always
 * EIP-55 checksummed. A login shape we do not recognise returns nothing — an
 * address shown under "pay me here" has to be right or not be there at all.
 */
export function receiveTarget(auth: Auth | undefined): ReceiveTarget | undefined {
	const did = auth?.value?.did;
	if (!did) return undefined;
	const address = getUsernameFromDid(did);
	if (!address) return undefined;
	if (did.startsWith('hive:')) return { did, address, kind: 'hive' };
	if (did.startsWith('did:pkh:eip155:')) return { did, address, kind: 'evm' };
	if (did.startsWith('did:pkh:bip122:')) return { did, address, kind: 'btc' };
	return undefined;
}

/** The query parameter `/transfer` reads a prefilled recipient from. */
export const RECIPIENT_PARAM = 'to';

/** In-app, for a link the reader clicks here. */
export function receivePath(address: string): string {
	return `/transfer?${RECIPIENT_PARAM}=${encodeURIComponent(address)}`;
}

/** Absolute, for the QR: a camera needs an origin to open anything. */
export function receiveLink(origin: string, address: string): string {
	return `${origin.replace(/\/+$/, '')}${receivePath(address)}`;
}

/**
 * A `did:pkh:` DID is accepted whole (a payer may paste one), and that branch
 * of `validateRecipient` only checks the prefix — so the length is bounded
 * here. The longest thing this can legitimately carry is a Bitcoin DID:
 * `did:pkh:bip122:` + a 32-char chain hash + a 62-char bech32m address.
 */
const MAX_RECIPIENT_LENGTH = 150;

/**
 * The `?to=` value, if it is something that can actually be paid on Magi.
 *
 * Validated rather than trusted: this arrives from a link somebody else made,
 * and an unusable value typed into the recipient field by the page itself
 * would read as the app's own error. `@` and `hive:` are the decoration people
 * paste along with a name, so they are stripped instead of rejected.
 */
export function recipientParam(param: string | null | undefined): string | undefined {
	if (!param) return undefined;
	const addr = param
		.trim()
		.replace(/^@/, '')
		.replace(/^hive:/, '');
	if (!addr || addr.length > MAX_RECIPIENT_LENGTH) return undefined;
	// Testnet is checked too: a Bitcoin login on a testnet build has a testnet
	// address, and this page is the one handing it out.
	if (validateRecipient(addr, 'magi').ok) return addr;
	if (validateRecipient(addr, 'magi', { testnet: true }).ok) return addr;
	return undefined;
}
