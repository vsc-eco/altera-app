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
 *
 * And a third, which is a network mismatch rather than a silent failure:
 *
 *  3. A Bitcoin testnet address while Altera is on Magi mainnet. The wallet
 *     session survives a network change in App Preferences, so switching to
 *     mainnet left the tb1… login in place and AppKit asked the wallet to
 *     approve it again — on a network where nothing can use it. Every other
 *     part of the app switches Bitcoin network on `isVscTestnet()`: the
 *     mapping contract (`constants.ts`), the mempool links, the refund-address
 *     check a deposit makes (`swapDeposit.ts`). It is refused here too.
 */
export type ConnectedIdentity =
	| { kind: 'eip155'; address: string }
	| { kind: 'bip122'; did: string }
	| { kind: 'reject'; message: string };

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function connectedIdentity(args: {
	address: string | undefined;
	caipAddress: string | undefined;
	/** Is the address a Bitcoin TESTNET one? (`isBtcTestnetAddress`) */
	btcTestnet: boolean;
	/** Is ALTERA on the Magi testnet? (`isVscTestnet`) */
	appTestnet: boolean;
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

	// A Bitcoin testnet address cannot be a Magi mainnet identity: its DID
	// carries the testnet chain hash, and every Bitcoin path in the app —
	// balances, deposit addresses, refunds, explorer links — is on mainnet
	// here. Refused with the two networks named, because the wallet and the
	// app each think they are right and the reader has to pick one.
	//
	// Not symmetrical: a MAINNET address on Magi testnet is left alone. The
	// connect popup is deliberately opened mainnet-first there (see
	// `auth/reown`, for Xverse), a mainnet Bitcoin DID is the form
	// go-vsc-node knows, and such a login still works for everything that is
	// not a Bitcoin deposit — which the deposit itself then refuses, by name.
	if (args.btcTestnet && !args.appTestnet) {
		return {
			kind: 'reject',
			// Two sentences, because it goes in a dialog: what is wrong, then
			// the two ways out. "Mainnet" and "Testnet" are capitalised to
			// name the control in App Preferences that switches them.
			message:
				"That's a Bitcoin testnet address, but Altera is on Mainnet. Switch accounts in " +
				'your wallet, or switch Altera to Testnet in App Preferences.'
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
