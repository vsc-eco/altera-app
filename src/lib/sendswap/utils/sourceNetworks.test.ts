import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	canPayFrom,
	isSourceOffered,
	mustMoveSourceToMagi,
	needsHiveConnection
} from './sourceNetworks';
import { Network } from './sendOptions';

const hive = { provider: 'aioha', did: 'hive:alice' };
const evm = {
	provider: 'reown',
	did: 'did:pkh:eip155:1:0x00000000000000000000000000000000000000b2'
};
const btc = { provider: 'reown', did: 'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qalice' };

describe('canPayFrom: the sources each login can pay a swap from', () => {
	it('Magi: every login', () => {
		for (const a of [hive, evm, btc]) expect(canPayFrom(Network.magi.value, a)).toBe(true);
	});
	/**
	 * Hive is fundable from ANY login: the HIVE/HBD leave a Hive account in the
	 * same Hive transaction as the swap, so a Hive signature is required — and a
	 * login that cannot give one can connect a Hive account that can (type the
	 * username, sign with Keychain, HiveAuth, Ledger, Peak Vault, MetaMask
	 * Snap). Refusing the source instead left a BTC or EVM login no route to the
	 * HIVE it holds on Hive: the card hid Hive Mainnet and offered Magi, where
	 * that balance is not. `needsHiveConnection` is what says the step is still
	 * outstanding.
	 */
	it('Hive: every login, because a Hive account can be connected to sign', () => {
		for (const a of [hive, evm, btc]) expect(canPayFrom(Network.hiveMainnet.value, a)).toBe(true);
	});
	/**
	 * Bitcoin is payable from ANY login. Only a Bitcoin wallet login can have the
	 * app send the BTC, but the swap is funded by paying an address the mapping
	 * bot issues — a Hive or EVM user pays it by hand or by QR, and a failed swap
	 * goes back to the address that sent it (proven by the bot), so the login not
	 * being a Bitcoin one costs nothing. Gating it here left those users picking a
	 * source that dead-ended with no explanation.
	 */
	it('Bitcoin: every login, because the sender need not be the login', () => {
		for (const a of [btc, hive, evm]) expect(canPayFrom(Network.btcMainnet.value, a)).toBe(true);
	});
	it('Ethereum: only an EVM login, whose signature carries the instruction', () => {
		expect(canPayFrom(Network.ethMainnet.value, evm)).toBe(true);
		expect(canPayFrom(Network.ethMainnet.value, hive)).toBe(false);
		expect(canPayFrom(Network.ethMainnet.value, btc)).toBe(false);
	});
	it('nothing without a login, and no unknown network', () => {
		expect(canPayFrom(Network.ethMainnet.value, undefined)).toBe(false);
		expect(canPayFrom('somewhere', hive)).toBe(false);
	});
});

describe('mustMoveSourceToMagi: only replaces a source for a login we know', () => {
	const authed = (value: object) => ({ status: 'authenticated', value });

	// Ethereum is the one source that genuinely cannot be funded from another
	// login: the swap rides in the calldata of a transfer the depositor signs,
	// so there is no address somebody on another chain could pay instead.
	it('replaces a source the signed-in wallet cannot pay from', () => {
		expect(mustMoveSourceToMagi(Network.ethMainnet.value, authed(hive))).toBe(true);
		expect(mustMoveSourceToMagi(Network.ethMainnet.value, authed(btc))).toBe(true);
	});

	it('leaves a Bitcoin source alone on any login — it is funded externally', () => {
		for (const a of [btc, hive, evm])
			expect(mustMoveSourceToMagi(Network.btcMainnet.value, authed(a))).toBe(false);
	});

	/**
	 * And leaves a HIVE source alone on any login, for the same reason the card
	 * offers it: a wallet login connects a Hive account to sign it. Rewriting it
	 * to Magi here would be worse than hiding it — SendSwap persists what this
	 * causes to be written, so the preference would be lost for good.
	 */
	it('leaves a Hive source alone on any login — a Hive account can be connected', () => {
		for (const a of [hive, evm, btc])
			expect(mustMoveSourceToMagi(Network.hiveMainnet.value, authed(a))).toBe(false);
	});

	it('leaves a source the signed-in wallet can pay from', () => {
		expect(mustMoveSourceToMagi(Network.hiveMainnet.value, authed(hive))).toBe(false);
		expect(mustMoveSourceToMagi(Network.btcMainnet.value, authed(btc))).toBe(false);
		expect(mustMoveSourceToMagi(Network.ethMainnet.value, authed(evm))).toBe(false);
		for (const a of [hive, evm, btc])
			expect(mustMoveSourceToMagi(Network.magi.value, authed(a))).toBe(false);
	});

	/**
	 * The regression this function exists for. `_hiveAuthStore` starts
	 * `{ status: 'pending' }` with no `value`, and the stored source is restored
	 * synchronously at mount, so the first effect run of a Hive login sees a Hive
	 * source and no login. Rewriting it there lost the preference: Magi is
	 * payable by every login, so nothing moved it back, and SendSwap persisted
	 * the Magi source to localStorage.
	 */
	it('replaces nothing while the login is still resolving', () => {
		expect(mustMoveSourceToMagi(Network.ethMainnet.value, { status: 'pending' })).toBe(false);
		expect(mustMoveSourceToMagi(Network.hiveMainnet.value, { status: 'pending' })).toBe(false);
		expect(mustMoveSourceToMagi(Network.btcMainnet.value, { status: 'pending' })).toBe(false);
	});

	it('replaces nothing when logged out, or with no auth object at all', () => {
		expect(mustMoveSourceToMagi(Network.ethMainnet.value, { status: 'none' })).toBe(false);
		expect(mustMoveSourceToMagi(Network.hiveMainnet.value, { status: 'none' })).toBe(false);
		expect(mustMoveSourceToMagi(Network.btcMainnet.value, { status: 'none' })).toBe(false);
		expect(mustMoveSourceToMagi(Network.ethMainnet.value, undefined)).toBe(false);
	});

	it('an authenticated login with no value replaces nothing either', () => {
		// Defensive: `canPayFrom(..., undefined)` is false for everything but
		// Magi, so a half-built auth object must not trigger a write.
		expect(mustMoveSourceToMagi(Network.ethMainnet.value, { status: 'authenticated' })).toBe(false);
	});
});

/**
 * Drift guard, in the style of pools/swapCalcConsumers.test.ts: the rule above
 * only protects the stored source while the card actually routes through it.
 * The source step may filter with `canPayFrom` (it only hides options), but the
 * effect that REWRITES `txState.from` must use `mustMoveSourceToMagi`, because
 * SendSwap persists whatever it writes.
 */
describe('SwapOptions wires the write through mustMoveSourceToMagi', () => {
	const rel = 'src/lib/sendswap/stages/SwapOptions.svelte';
	const src = readFileSync(resolve(process.cwd(), rel), 'utf-8');

	it('imports it', () => {
		expect(src).toMatch(/\bmustMoveSourceToMagi\b/);
	});

	it('assigns txState.from from a mustMoveSourceToMagi branch', () => {
		const effect = src.slice(src.indexOf('mustMoveSourceToMagi('));
		expect(effect.slice(0, 400)).toMatch(/txState\.from\s*=/);
	});

	it('never guards a txState.from write with a bare canPayFrom', () => {
		// `canPayFrom(` immediately followed, within the same block, by a write.
		for (const m of src.matchAll(/canPayFrom\(/g)) {
			const after = src.slice(m.index, m.index + 200);
			expect(after, 'canPayFrom must not gate a write to txState.from').not.toMatch(
				/txState\.from\s*=/
			);
		}
	});
});

describe('isSourceOffered: what the source step shows before a login resolves', () => {
	const hiveLogin = { provider: 'aioha', did: 'hive:alice' };
	const evmLogin = {
		provider: 'reown',
		did: 'did:pkh:eip155:1:0x00000000000000000000000000000000000000b2'
	};

	// The regression this exists for: the logged-out swap screen is the app's
	// front door, and filtering it through `canPayFrom` left Magi as the only
	// source for HIVE and HBD — so "Hive Mainnet" could not be selected at all.
	it('hides nothing when nobody is logged in', () => {
		for (const auth of [
			undefined,
			{ status: 'none' as const },
			{ status: 'pending' as const },
			// authenticated but half-built: no wallet to judge against either
			{ status: 'authenticated' as const }
		]) {
			expect(isSourceOffered(Network.hiveMainnet.value, auth)).toBe(true);
			expect(isSourceOffered(Network.ethMainnet.value, auth)).toBe(true);
			expect(isSourceOffered(Network.magi.value, auth)).toBe(true);
		}
	});

	it('defers to canPayFrom once a wallet is known', () => {
		const hive = { status: 'authenticated' as const, value: hiveLogin };
		const evm = { status: 'authenticated' as const, value: evmLogin };
		expect(isSourceOffered(Network.hiveMainnet.value, hive)).toBe(true);
		// Offered to a wallet login too: it brings a Hive account along to sign.
		expect(isSourceOffered(Network.hiveMainnet.value, evm)).toBe(true);
		expect(isSourceOffered(Network.ethMainnet.value, evm)).toBe(true);
		expect(isSourceOffered(Network.ethMainnet.value, hive)).toBe(false);
		expect(isSourceOffered(Network.magi.value, evm)).toBe(true);
	});

	// The two halves have to agree about a login that is not there, or a source
	// is offered and then rewritten, or hidden and then kept.
	it('agrees with mustMoveSourceToMagi on every login state', () => {
		for (const auth of [
			undefined,
			{ status: 'none' as const },
			{ status: 'pending' as const },
			{ status: 'authenticated' as const, value: hiveLogin },
			{ status: 'authenticated' as const, value: evmLogin }
		]) {
			for (const net of [Network.hiveMainnet.value, Network.ethMainnet.value]) {
				expect(isSourceOffered(net, auth)).toBe(!mustMoveSourceToMagi(net, auth));
			}
		}
	});
});

/**
 * The other half of making Hive Mainnet fundable from any login: the card has
 * to ask for the Hive signature it now assumes can be obtained. `canPayFrom`
 * says the source is allowed; this says the step is still owed, and the swap
 * card turns it into the inline prompt, a suppressed balance (there is no
 * account yet to have one) and a disabled Review.
 */
describe('needsHiveConnection: when the Hive signature is still missing', () => {
	const authed = (value: object) => ({ status: 'authenticated' as const, value });

	it('is true for a wallet login paying from Hive L1', () => {
		expect(needsHiveConnection(Network.hiveMainnet.value, authed(evm))).toBe(true);
		expect(needsHiveConnection(Network.hiveMainnet.value, authed(btc))).toBe(true);
	});

	it('is false for a Hive login, which already signs there', () => {
		expect(needsHiveConnection(Network.hiveMainnet.value, authed(hive))).toBe(false);
	});

	it('is false for every other source network', () => {
		for (const net of [Network.magi.value, Network.btcMainnet.value, Network.ethMainnet.value]) {
			expect(needsHiveConnection(net, authed(evm))).toBe(false);
		}
	});

	/**
	 * Same guard as the two rules above, for the same reason: `{ status:
	 * 'pending' }` is the first frame of every page load and reads exactly like
	 * a wallet login, so acting on it would flash "connect a Hive account" at
	 * the Hive user whose login is about to land.
	 */
	it('claims nothing about a login that has not resolved', () => {
		for (const auth of [
			undefined,
			{ status: 'none' as const },
			{ status: 'pending' as const },
			{ status: 'authenticated' as const }
		]) {
			expect(needsHiveConnection(Network.hiveMainnet.value, auth)).toBe(false);
		}
	});

	// A source that is offered and then cannot be paid, with nothing on screen
	// asking for what is missing, is the dead end this pair exists to avoid.
	it('only ever asks about a source that is actually offered', () => {
		for (const a of [hive, evm, btc]) {
			if (needsHiveConnection(Network.hiveMainnet.value, authed(a))) {
				expect(isSourceOffered(Network.hiveMainnet.value, authed(a))).toBe(true);
			}
		}
	});
});
