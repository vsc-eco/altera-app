import { Buffer } from 'buffer';

/**
 * Node's `Buffer` does not exist in a browser, but several wallet libraries we
 * depend on reach for it anyway. The one that bites is Reown's Bitcoin adapter:
 * every connector converts the wallet's answer with `Buffer`, e.g.
 * `WalletStandardConnector.signMessage()` ends with
 *
 *     return Buffer.from(response.signature).toString('base64')
 *
 * so a BTC transfer signed in MetaMask (a Wallet Standard wallet) came back
 * from the wallet correctly and then died in the adapter with
 * "Failed to sign transaction: Buffer is not defined". Leather, Unisat, OKX and
 * the WalletConnect connector all have the same line.
 *
 * Installing the `buffer` package as `globalThis.Buffer` fixes every connector
 * at once and is what Vite's own Node-polyfill plugins do.
 *
 * Deliberately a no-op when a `Buffer` already exists (SSR, tests, Node), so we
 * never shadow the real implementation.
 */
export function installBufferPolyfill(): void {
	const scope = globalThis as typeof globalThis & { Buffer?: typeof Buffer };
	if (typeof scope.Buffer === 'undefined') {
		scope.Buffer = Buffer;
	}
}
