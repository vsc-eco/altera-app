/**
 * CAIP-2 chain identifiers for Bitcoin networks.
 *
 * A CAIP-2 chain ID is the first 32 hex characters of the chain's genesis
 * block hash. These constants are used to build `did:pkh:bip122:...` DIDs —
 * the go-vsc-node verifier (see `lib/dids/btc.go`) accepts mainnet; the
 * testnet hash is carried end-to-end from the Altera auth layer.
 */
export const BTC_MAINNET_CAIP = '000000000019d6689c085ae165831e93';
export const BTC_TESTNET_CAIP = '000000000933ea01ad0ee984209779ba';

/**
 * What identity a freshly connected reown wallet should log in as.
 *
 * Pure and exported so it can be tested: the failures it exists to fix are
 * only reachable by connecting a real Bitcoin wallet in a browser, which no
 * test here can do. `btcTestnet` is the caller's `isBtcTestnetAddress` verdict,
 * passed in rather than imported so this module stays dependency-free.
 *
 * Two silent failures it replaces, both of which presented as "I connected my
 * Bitcoin wallet and no numbers appeared":
 *
 *  1. A Taproot (bc1p) address was rejected with nothing but a console.warn
 *     and a logout, so the UI simply went back to signed-out with no reason
 *     given. It is still refused — the node derives a Magi identity for
 *     P2PKH/P2SH/P2WPKH only — but now with a message the caller can show.
 *
 *  2. The DID was chosen on `caipAddress` alone and fell through to
 *     `did:pkh:eip155:1:${getAddress(address)}` otherwise. `getAddress` throws
 *     InvalidAddressError on every Bitcoin address form, and that throw was
 *     inside the subscribe callback's catch-all, so the auth store was never
 *     set and nothing at all happened. AppKit can report `address` before
 *     `caipAddress` settles, so a Bitcoin login could take that branch. The
 *     address shape now decides when CAIP does not say.
 */
export type ConnectedIdentity =
	| { kind: 'eip155'; address: string }
	| { kind: 'bip122'; did: string }
	| { kind: 'reject'; message: string };

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function connectedIdentity(args: {
	address: string | undefined;
	caipAddress: string | undefined;
	btcTestnet: boolean;
}): ConnectedIdentity {
	const address = (args.address ?? '').trim();
	if (!address) return { kind: 'reject', message: 'That wallet reported no address.' };

	// Taproot is refused wherever it comes from, before anything else: a bc1p
	// login cannot be mapped to a Magi identity at all.
	if (address.toLowerCase().startsWith('bc1p')) {
		return {
			kind: 'reject',
			message:
				'Altera cannot use a Taproot (bc1p…) Bitcoin address yet. Switch your wallet to its ' +
				'payment address — one starting with bc1q, 1 or 3 — and connect again.'
		};
	}

	const saysBitcoin = args.caipAddress?.startsWith('bip122:') ?? false;
	if (!saysBitcoin && EVM_ADDRESS.test(address)) {
		return { kind: 'eip155', address };
	}
	if (saysBitcoin || !EVM_ADDRESS.test(address)) {
		// Either AppKit said bip122, or it has not said yet and this is plainly
		// not an EVM address. Build the Bitcoin DID rather than handing a
		// Bitcoin address to a function that only accepts 0x ones.
		const caip = args.btcTestnet ? BTC_TESTNET_CAIP : BTC_MAINNET_CAIP;
		return { kind: 'bip122', did: `did:pkh:bip122:${caip}:${address}` };
	}
	return { kind: 'reject', message: 'That wallet gave an address Altera does not recognise.' };
}
