import { describe, it, expect } from 'vitest';
import { connectedIdentity, BTC_MAINNET_CAIP, BTC_TESTNET_CAIP } from './btcCaip';

const BTC_SEGWIT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const BTC_P2SH = '3FupZp77ySr7jwoLYEJ9mwzJpvoNBXsBnE';
const BTC_P2PKH = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
const BTC_TAPROOT = 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297';
const BTC_TESTNET = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const EVM = '0x31160b3fF46E7406D7B28af9128b0407e05C376e';

describe('connectedIdentity', () => {
	it('logs an EVM wallet in on eip155', () => {
		expect(
			connectedIdentity({
				address: EVM,
				caipAddress: `eip155:1:${EVM}`,
				btcTestnet: false,
				appTestnet: false
			})
		).toEqual({ kind: 'eip155', address: EVM });
	});

	it('logs a Bitcoin wallet in on bip122 when AppKit says so', () => {
		expect(
			connectedIdentity({
				address: BTC_SEGWIT,
				caipAddress: `bip122:${BTC_MAINNET_CAIP}:${BTC_SEGWIT}`,
				btcTestnet: false,
				appTestnet: false
			})
		).toEqual({ kind: 'bip122', did: `did:pkh:bip122:${BTC_MAINNET_CAIP}:${BTC_SEGWIT}` });
	});

	// The silent failure: AppKit can report `address` before `caipAddress`
	// settles. The old code then built an eip155 DID via viem's getAddress,
	// which throws on a Bitcoin address, inside a catch-all — so nothing
	// happened at all and the user saw no balances.
	it.each([
		['native segwit', BTC_SEGWIT],
		['P2SH', BTC_P2SH],
		['P2PKH', BTC_P2PKH]
	])('still logs a Bitcoin wallet in when caipAddress is missing (%s)', (_label, address) => {
		const got = connectedIdentity({
			address,
			caipAddress: undefined,
			btcTestnet: false,
			appTestnet: false
		});
		expect(got).toEqual({ kind: 'bip122', did: `did:pkh:bip122:${BTC_MAINNET_CAIP}:${address}` });
	});

	it('uses the testnet chain id for a testnet address', () => {
		expect(
			connectedIdentity({
				address: BTC_TESTNET,
				caipAddress: undefined,
				btcTestnet: true,
				appTestnet: true
			})
		).toEqual({ kind: 'bip122', did: `did:pkh:bip122:${BTC_TESTNET_CAIP}:${BTC_TESTNET}` });
	});

	// Still refused, but with a reason the UI can show instead of a bare
	// console.warn and a bounce back to signed-out.
	it('refuses Taproot with a message naming what to do', () => {
		const got = connectedIdentity({
			address: BTC_TAPROOT,
			caipAddress: `bip122:${BTC_MAINNET_CAIP}:${BTC_TAPROOT}`,
			btcTestnet: false,
			appTestnet: false
		});
		expect(got.kind).toBe('reject');
		expect(got.kind === 'reject' && got.message).toMatch(/taproot/i);
		expect(got.kind === 'reject' && got.message).toMatch(/bc1q/);
	});

	it('refuses Taproot however it is cased, and whatever CAIP says', () => {
		expect(
			connectedIdentity({
				address: BTC_TAPROOT.toUpperCase(),
				caipAddress: undefined,
				btcTestnet: false,
				appTestnet: false
			}).kind
		).toBe('reject');
	});

	it('refuses a wallet that reported no address', () => {
		for (const address of [undefined, '', '   ']) {
			expect(
				connectedIdentity({ address, caipAddress: undefined, btcTestnet: false, appTestnet: false })
					.kind
			).toBe('reject');
		}
	});

	// The bug this was reported as: signed in with a tb1… account, switched
	// the network to mainnet in App Preferences, and was asked to approve the
	// SAME testnet account again — on a network where no Bitcoin path can use
	// it. Refused now, with both networks named.
	it('refuses a Bitcoin testnet address while OsaSwap is on Magi mainnet', () => {
		const got = connectedIdentity({
			address: BTC_TESTNET,
			caipAddress: `bip122:${BTC_TESTNET_CAIP}:${BTC_TESTNET}`,
			btcTestnet: true,
			appTestnet: false
		});
		expect(got.kind).toBe('reject');
		expect(got.kind === 'reject' && got.message).toContain('Bitcoin testnet address');
		expect(got.kind === 'reject' && got.message).toContain('OsaSwap is on Mainnet');
	});

	it('refuses a testnet address on mainnet even before caipAddress settles', () => {
		for (const address of [
			'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
			'n2eMqTT929pb1RDNuqEnxdaLau1rxy3efi'
		]) {
			expect(
				connectedIdentity({ address, caipAddress: undefined, btcTestnet: true, appTestnet: false })
					.kind
			).toBe('reject');
		}
	});

	// The other way round, which was allowed at first and should not have
	// been: a real mainnet wallet connected to a testnet OsaSwap.
	it('refuses a Bitcoin mainnet address while OsaSwap is on Magi testnet', () => {
		const got = connectedIdentity({
			address: BTC_SEGWIT,
			caipAddress: `bip122:${BTC_MAINNET_CAIP}:${BTC_SEGWIT}`,
			btcTestnet: false,
			appTestnet: true
		});
		expect(got.kind).toBe('reject');
		expect(got.kind === 'reject' && got.message).toContain('Bitcoin mainnet address');
		expect(got.kind === 'reject' && got.message).toContain('OsaSwap is on Testnet');
	});

	it.each([
		['mainnet address, mainnet app', BTC_SEGWIT, false, false, BTC_MAINNET_CAIP],
		['testnet address, testnet app', BTC_TESTNET, true, true, BTC_TESTNET_CAIP]
	])('logs in when the two agree (%s)', (_label, address, btcTestnet, appTestnet, caip) => {
		expect(connectedIdentity({ address, caipAddress: undefined, btcTestnet, appTestnet })).toEqual({
			kind: 'bip122',
			did: `did:pkh:bip122:${caip}:${address}`
		});
	});

	it('leaves an EVM login alone on either network', () => {
		for (const appTestnet of [false, true]) {
			expect(
				connectedIdentity({
					address: EVM,
					caipAddress: `eip155:1:${EVM}`,
					btcTestnet: false,
					appTestnet
				})
			).toEqual({ kind: 'eip155', address: EVM });
		}
	});

	it('never returns an eip155 identity for a non-EVM address', () => {
		for (const address of [BTC_SEGWIT, BTC_P2SH, BTC_P2PKH, BTC_TESTNET, 'garbage']) {
			expect(
				connectedIdentity({ address, caipAddress: undefined, btcTestnet: false, appTestnet: false })
					.kind
			).not.toBe('eip155');
		}
	});
});
