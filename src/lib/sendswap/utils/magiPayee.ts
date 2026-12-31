import { magiRecipient, sameMagiAccount } from './magiRecipient';

/**
 * The Magi account a swap kept on Magi will credit, when that is NOT the
 * account signing it — otherwise null.
 *
 * Why Review needs this: a payout settling on Magi is a ledger credit, final
 * the moment it lands and with no address on any chain to recognise it by. The
 * card fills the recipient field with the signer's own account
 * (`SwapOptions.selfRecipient`), so an address in there that resolves
 * elsewhere was typed or pasted — one wrong character in a `bc1q…`, a `0x…`
 * copied from the wrong row — and the Review screen printed it as plainly as
 * the right one.
 *
 * Every recipient form the router takes is compared, not just the typed
 * shape: `magiRecipient` turns a Hive name, an EVM address and a Bitcoin
 * address alike into the DID the swap will credit, and `sameMagiAccount`
 * compares an EVM pair without case (a checksum is only casing, so
 * `0xAB…` and `0xab…` are one account and must not be warned about).
 *
 * null — no warning — when: the payout does not settle on Magi (it is then a
 * real address on a real chain, warned about elsewhere), nothing is typed yet,
 * the signer is unknown, or the value is not a recipient at all (the card
 * refuses those before Review, with the reason under the field).
 */
export function otherMagiPayee(args: {
	settlesOnMagi: boolean;
	recipient: string | undefined;
	ownDid: string | undefined;
	testnet?: boolean;
}): string | null {
	if (!args.settlesOnMagi) return null;
	const raw = (args.recipient ?? '').trim();
	const own = (args.ownDid ?? '').trim();
	if (!raw || !own) return null;
	const resolved = magiRecipient(raw, !!args.testnet);
	if (!resolved.ok) return null;
	return sameMagiAccount(resolved.did, own) ? null : resolved.did;
}
