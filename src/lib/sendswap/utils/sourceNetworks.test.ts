import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	canPayFrom,
	isSourceOffered,
	mustMoveSourceToMagi,
	needsEvmWallet,
	needsHiveConnection,
	walletNeededToPay,
	walletOwnSource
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
	/**
	 * Ethereum needs an EVM SIGNATURE — the instruction rides in the calldata of
	 * a transfer the depositor signs, so unlike BTC there is no address someone
	 * on another chain could pay instead — but not an EVM LOGIN. A wallet
	 * installed in this browser signs beside a Hive login without becoming it
	 * (sideWallet.ts), which is what the Ethereum deposit page already does.
	 * Refusing the source cost a Hive user holding ETH on Ethereum every route
	 * to it: the card hid Ethereum and offered Magi, where that balance is not.
	 */
	it('Ethereum: a Hive login too, which has a browser wallet sign beside it', () => {
		expect(canPayFrom(Network.ethMainnet.value, evm)).toBe(true);
		expect(canPayFrom(Network.ethMainnet.value, hive)).toBe(true);
	});
	/**
	 * The one login that cannot: a browser Ethereum wallet asked to sign while
	 * Reown holds the login is adopted by Reown's own connectors and can replace
	 * it, so paying for a swap would log a Bitcoin user out of their account.
	 * The deposit page refuses the same combination for the same reason.
	 */
	it('Ethereum: not a Reown Bitcoin login, whose login the wallet could replace', () => {
		expect(canPayFrom(Network.ethMainnet.value, btc)).toBe(false);
	});
	it('no unknown network, whatever the login', () => {
		expect(canPayFrom('somewhere', hive)).toBe(false);
		expect(canPayFrom('somewhere', undefined)).toBe(false);
	});
	/**
	 * With no login there is nothing to refuse, exactly as for the other three
	 * sources — `isSourceOffered` is what holds the logged-out and still-
	 * resolving cases, and it hides nothing. Ethereum used to be the exception
	 * here only because it demanded a matching login.
	 */
	it('refuses no mainnet when there is no login to judge', () => {
		for (const net of [
			Network.hiveMainnet.value,
			Network.btcMainnet.value,
			Network.ethMainnet.value
		]) {
			expect(canPayFrom(net, undefined)).toBe(true);
		}
	});
});

describe('mustMoveSourceToMagi: only replaces a source for a login we know', () => {
	const authed = (value: object) => ({ status: 'authenticated', value });

	// A Reown Bitcoin login is now the only one an Ethereum source is taken
	// away from, and not over the signature: a browser Ethereum wallet asked to
	// sign beside that login can replace it (sideWallet.ts). A Hive login keeps
	// the source — it has that wallet sign beside it, which is the whole point.
	it('replaces a source the signed-in wallet cannot pay from', () => {
		expect(mustMoveSourceToMagi(Network.ethMainnet.value, authed(btc))).toBe(true);
	});

	it('leaves an Ethereum source alone on a Hive login — a browser wallet signs it', () => {
		expect(mustMoveSourceToMagi(Network.ethMainnet.value, authed(hive))).toBe(false);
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
		// Offered to a Hive login too: a wallet in this browser signs beside it.
		expect(isSourceOffered(Network.ethMainnet.value, hive)).toBe(true);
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

/**
 * The other half of making Ethereum fundable from a Hive login — and NOT the
 * twin of `needsHiveConnection`, which is the trap here.
 *
 * Hive needs its signature before the swap can be built, so that rule holds
 * Review back and the card carries a Connect button. Ethereum's signature is
 * taken AT Review, from a wallet this browser announces, so this rule blocks
 * nothing: it says which of the two signing routes Review will take, and lets
 * the card explain why no balance is shown for an address nobody has named.
 */
describe('needsEvmWallet: when a browser wallet signs beside the login', () => {
	const authed = (value: object) => ({ status: 'authenticated' as const, value });

	it('is true for a Hive login paying from Ethereum', () => {
		expect(needsEvmWallet(Network.ethMainnet.value, authed(hive))).toBe(true);
	});

	it('is false for an EVM login, which signs there itself through Reown', () => {
		expect(needsEvmWallet(Network.ethMainnet.value, authed(evm))).toBe(false);
	});

	/**
	 * A Reown Bitcoin login is refused the source outright, so it must not be
	 * offered a wallet step either — that would be a prompt for a source the
	 * card does not show.
	 */
	it('is false for a Reown Bitcoin login, which is not offered the source at all', () => {
		expect(needsEvmWallet(Network.ethMainnet.value, authed(btc))).toBe(false);
	});

	it('is false for every other source network', () => {
		for (const net of [Network.magi.value, Network.hiveMainnet.value, Network.btcMainnet.value]) {
			expect(needsEvmWallet(net, authed(hive))).toBe(false);
		}
	});

	/** `{ status: 'pending' }` is the first frame of every page load and reads
	 *  exactly like a non-EVM login, so acting on it would flash the wallet
	 *  step at the EVM user whose login is about to land. */
	it('claims nothing about a login that has not resolved', () => {
		for (const auth of [
			undefined,
			{ status: 'none' as const },
			{ status: 'pending' as const },
			{ status: 'authenticated' as const }
		]) {
			expect(needsEvmWallet(Network.ethMainnet.value, auth)).toBe(false);
		}
	});

	// Same invariant the Hive pair keeps: never ask about a source that is not
	// offered.
	it('only ever asks about a source that is actually offered', () => {
		for (const a of [hive, evm, btc]) {
			if (needsEvmWallet(Network.ethMainnet.value, authed(a))) {
				expect(isSourceOffered(Network.ethMainnet.value, authed(a))).toBe(true);
			}
		}
	});

	// The two signing routes are exclusive and together cover every login the
	// source is offered to: exactly one of them signs.
	it('is the complement of an EVM login among the logins offered the source', () => {
		for (const a of [hive, evm, btc]) {
			const offered = canPayFrom(Network.ethMainnet.value, a);
			const signsItself = !!a.did?.startsWith('did:pkh:eip155:');
			expect(needsEvmWallet(Network.ethMainnet.value, authed(a))).toBe(offered && !signsItself);
		}
	});
});

/**
 * The owner's rule (17.12): the asset paid must be in the connected wallet.
 * Each source chain names the one wallet that pays it; a login that is not that
 * wallet is told to connect it.
 */
describe('walletNeededToPay: the wallet each source chain is paid from', () => {
	const authed = (value: object) => ({ status: 'authenticated' as const, value });

	it('Hive is paid by a Hive login only', () => {
		expect(walletNeededToPay(Network.hiveMainnet.value, authed(hive))).toBeUndefined();
		expect(walletNeededToPay(Network.hiveMainnet.value, authed(evm))).toBe('hive');
		expect(walletNeededToPay(Network.hiveMainnet.value, authed(btc))).toBe('hive');
	});

	it('Ethereum is paid by an EVM wallet login only', () => {
		expect(walletNeededToPay(Network.ethMainnet.value, authed(evm))).toBeUndefined();
		expect(walletNeededToPay(Network.ethMainnet.value, authed(hive))).toBe('evm');
		expect(walletNeededToPay(Network.ethMainnet.value, authed(btc))).toBe('evm');
	});

	it('Bitcoin is paid by a Bitcoin wallet login only', () => {
		expect(walletNeededToPay(Network.btcMainnet.value, authed(btc))).toBeUndefined();
		expect(walletNeededToPay(Network.btcMainnet.value, authed(hive))).toBe('btc');
		expect(walletNeededToPay(Network.btcMainnet.value, authed(evm))).toBe('btc');
	});

	it('Magi needs nothing: any login pays from its Magi balance', () => {
		for (const a of [hive, evm, btc]) {
			expect(walletNeededToPay(Network.magi.value, authed(a))).toBeUndefined();
		}
	});

	it('says nothing before a login has resolved', () => {
		for (const auth of [{ status: 'pending' }, { status: 'none' }, undefined]) {
			for (const net of [Network.hiveMainnet, Network.ethMainnet, Network.btcMainnet]) {
				expect(walletNeededToPay(net.value, auth)).toBeUndefined();
			}
		}
	});
});

/** Drift guard: the card routes every Review gate through the rule. */
describe('SwapOptions holds Review until the paying wallet is connected', () => {
	const rel = 'src/lib/sendswap/stages/SwapOptions.svelte';
	const src = readFileSync(resolve(process.cwd(), rel), 'utf-8');

	it('reads the rule and renders the connect notice', () => {
		expect(src).toMatch(/\bwalletNeededToPay\(/);
		expect(src).toMatch(/<WalletSourceConnectNotice/);
		expect(src).not.toMatch(/EvmSourceWalletNotice/);
	});

	it('every gate that held Review for Hive now holds it for any missing wallet', () => {
		expect(src).not.toMatch(/hiveSourceNeedsConnect\s*\)/);
		const gates = [...src.matchAll(/\bsourceBlocked\b/g)];
		expect(gates.length).toBeGreaterThanOrEqual(5);
	});
});

describe('walletOwnSource: the asset the card opens on for each wallet family', () => {
	const authed = (value: { provider?: string; did?: string }) => ({
		status: 'authenticated',
		value
	});
	it('a Hive wallet: HIVE on Hive', () => {
		expect(walletOwnSource(authed({ provider: 'aioha', did: 'hive:alice' }))).toEqual({
			coin: 'hive',
			network: Network.hiveMainnet
		});
	});
	it('an EVM wallet: ETH on Ethereum', () => {
		expect(walletOwnSource(authed({ provider: 'reown', did: 'did:pkh:eip155:1:0xabc' }))).toEqual({
			coin: 'eth',
			network: Network.ethMainnet
		});
	});
	it('a Bitcoin wallet: BTC on Bitcoin', () => {
		expect(
			walletOwnSource(authed({ provider: 'reown', did: 'did:pkh:bip122:000000:bc1qxyz' }))
		).toEqual({ coin: 'btc', network: Network.btcMainnet });
	});
	it('no wallet yet: nothing', () => {
		expect(walletOwnSource({ status: 'pending' })).toBeUndefined();
		expect(walletOwnSource({ status: 'none' })).toBeUndefined();
		expect(walletOwnSource(null)).toBeUndefined();
	});
});
