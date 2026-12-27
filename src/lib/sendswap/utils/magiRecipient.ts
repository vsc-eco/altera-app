import { getAddress, isAddress } from 'viem';
import { validate as validateBtc, Network as BtcNetwork } from 'bitcoin-address-validation';
import { getDidFromUsername } from '$lib/getAccountName';

export type MagiRecipient = { ok: true; did: string } | { ok: false; error: string };

/** A valid Ethereum address: checksummed, or all lower / all upper case
 *  (EIP-55's unchecksummed forms; viem's isAddress refuses all upper case). */
export function isEthAddress(s: string): boolean {
	return isAddress(s) || /^0x[0-9A-F]{40}$/.test(s);
}

/** What to say about one that is not. */
export const ETH_ADDRESS_WRONG =
	'That is not an Ethereum address: a letter is wrong or missing. Copy it again.';

/** The same Magi account: an Ethereum address compares without case (its
 *  checksum is only casing), anything else exactly. */
export function sameMagiAccount(a: string, b: string): boolean {
	const evm = /^did:pkh:eip155:/i;
	return evm.test(a) && evm.test(b) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** A Hive account name: 3-16 characters, dot-separated parts of at least 3,
 *  each starting with a letter and ending with a letter or digit. */
const HIVE_PART = /^[a-z][a-z0-9-]*[a-z0-9]$/;
function isHiveName(name: string): boolean {
	if (name.length < 3 || name.length > 16) return false;
	return name.split('.').every((p) => p.length >= 3 && HIVE_PART.test(p));
}

/**
 * The Magi account a swap kept on Magi pays when "Send to address" is chosen,
 * from what the user typed, or why it cannot be used. Strict on purpose:
 * - a 0x address must pass its checksum (a mixed-case address with one wrong
 *   character re-checksums to a valid address nobody owns, which getAddress
 *   alone would pay);
 * - a Hive name must be a valid one ("@bob" used to become "hive:@bob", which
 *   the router refuses only after the user signed);
 * - anything else is refused (an unrecognised string used to fall back to
 *   paying the sender while Review showed the typed text).
 */
export function magiRecipient(raw: string, btcTestnet = false): MagiRecipient {
	const s = raw.trim();
	if (!s) return { ok: false, error: 'Enter a receiver.' };

	const evm = s.match(/^did:pkh:eip155:1:(0x[0-9a-fA-F]{40})$/); // the only form the node knows
	if (evm) {
		if (!isEthAddress(evm[1])) return { ok: false, error: ETH_ADDRESS_WRONG };
		return { ok: true, did: `did:pkh:eip155:1:${getAddress(evm[1].toLowerCase())}` };
	}
	if (/^0x/i.test(s)) {
		if (!isEthAddress(s)) {
			return {
				ok: false,
				error: 'Not a valid Ethereum address: 0x and 40 hex characters, checksum included.'
			};
		}
		return { ok: true, did: `did:pkh:eip155:1:${getAddress(s.toLowerCase())}` };
	}

	const btcNet = btcTestnet ? BtcNetwork.testnet : BtcNetwork.mainnet;
	const btcAddr = s.startsWith('did:pkh:bip122:') ? s.split(':').at(-1)! : s;
	if (validateBtc(btcAddr, btcNet)) {
		const did = getDidFromUsername(btcAddr);
		if (did) return { ok: true, did };
	}
	if (s.startsWith('did:pkh:bip122:')) {
		return { ok: false, error: 'Not a valid Bitcoin address.' };
	}

	const name = s.replace(/^hive:/, '').replace(/^@/, '');
	if (isHiveName(name)) return { ok: true, did: `hive:${name}` };
	if (isHiveName(name.toLowerCase())) {
		return { ok: false, error: `Hive account names are lower case: ${name.toLowerCase()}?` };
	}
	return {
		ok: false,
		error: 'Enter a Hive account, an Ethereum 0x address or a Bitcoin address.'
	};
}

/**
 * Why a swap kept on Magi must not be paid to this address, or null when it
 * can be.
 *
 * `magiRecipient` turns a bare `0x…` into `did:pkh:eip155:1:0x…`, which is a
 * perfectly real Magi account — so an ETH payout whose settlement is Magi
 * credits that account on the Magi ledger and nothing is ever sent to
 * Ethereum. That is what happened on 2026-12-05: a mainnet HIVE -> ETH swap
 * carried `recipient: did:pkh:eip155:1:0x42d6…` and no `destination_chain`,
 * so 0.00388 ETH landed on Magi, under the bridge's 0.01 minimum withdrawal
 * and therefore not withdrawable at all. The settlement toggle was persisted
 * then (`swap-dest-network`), so a single earlier click on "Keep on Magi" made
 * every later session open on it — nothing about typing an Ethereum address
 * says otherwise.
 *
 * The rule is the address FORM: a bare chain address means that chain, and
 * the explicit `did:pkh:…` means that account on Magi. The expert case — an
 * EVM or Bitcoin account credited on Magi deliberately — stays expressible,
 * and the accident is refused.
 *
 * Your own account is exempt: "keep my own ETH on Magi" is what the wallet
 * destination does, and typing your own address means the same thing.
 */
export function magiSettlementMismatch(args: {
	/** The output asset, as `Coin.value` has it. */
	toCoin: string | undefined;
	/** Exactly what the user typed as the receiver. */
	recipient: string | undefined;
	/** The signed-in account's DID, which is never a mismatch. */
	ownDid?: string;
	btcTestnet?: boolean;
}): string | null {
	const raw = (args.recipient ?? '').trim();
	if (!raw) return null;
	// Already a DID: the user named a Magi account outright, not a chain address.
	if (raw.startsWith('did:')) return null;
	const coin = (args.toCoin ?? '').toLowerCase();

	const own = args.ownDid;
	if (own) {
		const r = magiRecipient(raw, args.btcTestnet);
		if (r.ok && sameMagiAccount(r.did, own)) return null;
	}

	if ((coin === 'eth' || coin === 'usdc') && isEthAddress(raw)) {
		return (
			`That is an Ethereum address, but this swap settles on Magi: the ${coin.toUpperCase()} ` +
			`would be credited to it on the Magi ledger, not sent to Ethereum, and a balance under ` +
			`the bridge's minimum withdrawal cannot be taken out at all. Set the destination to ` +
			`Ethereum, or enter did:pkh:eip155:1:${raw} to mean the Magi account on purpose.`
		);
	}
	if (
		coin === 'btc' &&
		validateBtc(raw, args.btcTestnet ? BtcNetwork.testnet : BtcNetwork.mainnet)
	) {
		return (
			'That is a Bitcoin address, but this swap settles on Magi: the BTC would be credited to ' +
			'it on the Magi ledger, not sent to Bitcoin. Set the destination to Bitcoin, or enter ' +
			`did:pkh:bip122:…:${raw} to mean the Magi account on purpose.`
		);
	}
	return null;
}
