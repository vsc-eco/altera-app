/**
 * Whether a typed receiver suits the asset it will be paid in.
 *
 * One owner, because the quick-swap card checked these rules twice: once in
 * `validateSwap()` on submit, and nowhere as the user typed. The field asked
 * for "username or address" whatever the output was, so a BTC payout gave no
 * sign that a Hive name is not a destination and no word that an address was
 * malformed until Swap was pressed — while an Ethereum payout already named its
 * format. A mistyped address is the one input here with no second chance: the
 * swap pays it on chain, and nothing downstream can tell a stranger's valid
 * address from the one that was meant.
 *
 * An empty receiver is `ok` here. Emptiness is the required-field state and the
 * card already renders it; reporting it as a bad format as well would put two
 * errors on one field.
 */
import { Coin } from './sendOptions';
import { isEthAddress } from './magiRecipient';
import { validate as validateBtcAddr, Network as BtcNetwork } from 'bitcoin-address-validation';

export type ReceiverCheck = { ok: true } | { ok: false; reason: string };

/** What the field should ask for, so the placeholder names the format. */
export function receiverPlaceholder(args: {
	toCoin: string | undefined;
	isEvmPayout: boolean;
	ethNetworkLabel: string;
	testnet: boolean;
}): string {
	if (args.isEvmPayout) return `${args.ethNetworkLabel} address (0x...)`;
	if (args.toCoin === Coin.btc.value) {
		return args.testnet ? 'Bitcoin testnet address (tb1...)' : 'Bitcoin address (bc1...)';
	}
	return 'username or address';
}

export function checkReceiverFormat(args: {
	address: string | undefined;
	toCoin: string | undefined;
	isEvmPayout: boolean;
	ethNetworkLabel: string;
	testnet: boolean;
}): ReceiverCheck {
	const addr = (args.address ?? '').trim();
	if (!addr) return { ok: true };

	// A Hive name is typed bare: "@name" used to pass as "name", two spellings
	// of one account in a field that pays it (owner, 17.12).
	if (addr.startsWith('@')) {
		return { ok: false, reason: `Type the name without the @: ${addr.replace(/^@+/, '')}` };
	}

	if (args.toCoin === Coin.btc.value) {
		const net = args.testnet ? BtcNetwork.testnet : BtcNetwork.mainnet;
		if (validateBtcAddr(addr, net)) return { ok: true };
		return {
			ok: false,
			reason: args.testnet
				? 'That is not a Bitcoin testnet address.'
				: 'That is not a Bitcoin address. It starts with 1, 3 or bc1.'
		};
	}

	if (args.isEvmPayout) {
		// The zero address is well-formed and unspendable, so it is refused with
		// the malformed ones rather than passed to the bridge.
		if (isEthAddress(addr) && !/^0x0{40}$/i.test(addr)) return { ok: true };
		return {
			ok: false,
			reason: `That is not an ${args.ethNetworkLabel} address. It starts with 0x.`
		};
	}

	return { ok: true };
}
