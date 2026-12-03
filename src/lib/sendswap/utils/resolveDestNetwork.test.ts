import { describe, expect, it } from 'vitest';
import { canUseMainnetSelf, resolveDestNetwork } from './recipientValidation';
import { Coin, Network, mainnetSwapDest } from './sendOptions';

const hive = { provider: 'aioha', did: 'hive:alice' };
const btc = {
	provider: 'reown',
	did: 'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qalice'
};
const evm = {
	provider: 'reown',
	did: 'did:pkh:eip155:1:0x00000000000000000000000000000000000000b2'
};

/** resolveDestNetwork's arguments, with the login spread in. */
const resolve = (
	toCoin: string | undefined,
	choice: 'mainnet' | 'magi',
	recipient: 'wallet' | 'address',
	login: { provider?: string; did?: string } | undefined = undefined
) =>
	resolveDestNetwork({
		toCoin,
		choice,
		recipient,
		did: login?.did,
		provider: login?.provider
	});

describe('mainnetSwapDest: the mainnet a coin can settle on', () => {
	it('names the external network for a bridged asset', () => {
		expect(mainnetSwapDest(Coin.hive.value).value).toBe(Network.hiveMainnet.value);
		expect(mainnetSwapDest(Coin.hbd.value).value).toBe(Network.hiveMainnet.value);
		expect(mainnetSwapDest(Coin.btc.value).value).toBe(Network.btcMainnet.value);
	});

	it('is Magi for an asset with no mainnet form, and for one it does not know', () => {
		expect(mainnetSwapDest(Coin.shbd?.value).value).toBe(Network.magi.value);
		expect(mainnetSwapDest('lassecash').value).toBe(Network.magi.value);
		expect(mainnetSwapDest(undefined).value).toBe(Network.magi.value);
	});

	/**
	 * ETH and USDC settle on Ethereum through the EVM bridge. They are listed
	 * on Magi alone in `swapOptions.to` — that table also drives the deposit,
	 * withdraw and transfer pages — so `mainnetSwapDest` carries the exception,
	 * as the swap card already does with `toOptions`. Without it the settlement
	 * toggle called ETH a Magi-only asset and a payout on Ethereum could not be
	 * selected, though the whole route behind it was built.
	 */
	it('settles the EVM bridge coins on Ethereum, not Magi', () => {
		expect(mainnetSwapDest(Coin.eth.value).value).toBe(Network.ethMainnet.value);
		expect(mainnetSwapDest(Coin.usdc.value).value).toBe(Network.ethMainnet.value);
	});

	it('lets an EVM login be paid ETH on Ethereum without typing an address', () => {
		expect(resolve(Coin.eth.value, 'mainnet', 'wallet', evm)).toEqual({
			network: Network.ethMainnet
		});
		// and a Hive login cannot be, so it is told why instead of being stranded
		expect(resolve(Coin.eth.value, 'mainnet', 'wallet', hive)).toEqual({
			network: Network.magi,
			blocked: 'wallet-cannot-receive'
		});
		// typing an address is always allowed: that is the user naming a payee
		expect(resolve(Coin.eth.value, 'mainnet', 'address', hive)).toEqual({
			network: Network.ethMainnet
		});
	});

	it('never answers Lightning, which is a rail and not a destination', () => {
		// BTC lists Lightning among its networks; a payout is not delivered there.
		expect(mainnetSwapDest(Coin.btc.value).value).not.toBe(Network.lightning.value);
	});
});

describe('canUseMainnetSelf: which chain a login can be paid on unaddressed', () => {
	it('a Hive login on Hive only', () => {
		expect(canUseMainnetSelf(Network.hiveMainnet.value, hive.did, hive.provider)).toBe(true);
		expect(canUseMainnetSelf(Network.btcMainnet.value, hive.did, hive.provider)).toBe(false);
		expect(canUseMainnetSelf(Network.ethMainnet.value, hive.did, hive.provider)).toBe(false);
	});

	it('a Bitcoin wallet login on Bitcoin only', () => {
		expect(canUseMainnetSelf(Network.btcMainnet.value, btc.did, btc.provider)).toBe(true);
		expect(canUseMainnetSelf(Network.hiveMainnet.value, btc.did, btc.provider)).toBe(false);
		expect(canUseMainnetSelf(Network.ethMainnet.value, btc.did, btc.provider)).toBe(false);
	});

	it('an EVM login on Ethereum only', () => {
		expect(canUseMainnetSelf(Network.ethMainnet.value, evm.did, evm.provider)).toBe(true);
		expect(canUseMainnetSelf(Network.hiveMainnet.value, evm.did, evm.provider)).toBe(false);
	});

	it('nothing without a login', () => {
		expect(canUseMainnetSelf(Network.hiveMainnet.value, undefined, undefined)).toBe(false);
		expect(canUseMainnetSelf('nonsense', hive.did, hive.provider)).toBe(false);
	});

	// Magi is not a mainnet, so resolveDestNetwork never asks about it — it
	// returns Magi before this is reached. The answer is true because every
	// login has a Magi ledger account; see swapSourceGate.test.ts, which pins
	// that, and the duplicate rule this file used to test alongside it.
	it('is true for Magi, which every login can be paid on', () => {
		expect(canUseMainnetSelf(Network.magi.value, hive.did, hive.provider)).toBe(true);
	});
});

describe('resolveDestNetwork', () => {
	/**
	 * The regression this exists for: paying yourself used to pin Magi, so the
	 * normal swap — out of your own mainnet balance, received on mainnet — had
	 * no way to be expressed. A Hive login settling HBD to Hive is that swap.
	 */
	it('pays a matching login on mainnet — the case that was unreachable', () => {
		const r = resolve(Coin.hbd.value, 'mainnet', 'wallet', hive);
		expect(r.network.value).toBe(Network.hiveMainnet.value);
		expect(r.blocked).toBeUndefined();
	});

	it('honours an explicit Magi choice without calling it blocked', () => {
		const r = resolve(Coin.hbd.value, 'magi', 'wallet', hive);
		expect(r.network.value).toBe(Network.magi.value);
		expect(r.blocked).toBeUndefined();
	});

	/**
	 * "Pay myself" resolves to getUsernameFromAuth: a Hive name under aioha, an
	 * address under reown. A wallet login settling to Hive L1 would be addressed
	 * `hive:bc1q…`, which reverts the router call and spends the RC for nothing.
	 */
	it('refuses mainnet-to-self when the login is not on that chain, with a reason', () => {
		const r = resolve(Coin.hbd.value, 'mainnet', 'wallet', btc);
		expect(r.network.value).toBe(Network.magi.value);
		expect(r.blocked).toBe('wallet-cannot-receive');
	});

	it('exempts a typed address: that is the user naming a recipient', () => {
		const r = resolve(Coin.hbd.value, 'mainnet', 'address', btc);
		expect(r.network.value).toBe(Network.hiveMainnet.value);
		expect(r.blocked).toBeUndefined();
	});

	it('reports a Magi-only asset for either recipient', () => {
		for (const recipient of ['wallet', 'address'] as const) {
			const r = resolve('lassecash', 'mainnet', recipient, hive);
			expect(r.network.value, recipient).toBe(Network.magi.value);
			expect(r.blocked, recipient).toBe('magi-only-asset');
		}
	});

	/**
	 * The block is REPORTED, never written back. Selecting a Magi-only token and
	 * then HBD again has to return to mainnet; if a block overwrote the stored
	 * choice, it would stick on Magi and every later session would open wrong.
	 */
	it('leaves the choice alone, so a blocked asset does not strand the preference', () => {
		expect(resolve('lassecash', 'mainnet', 'wallet', hive).blocked).toBe('magi-only-asset');
		// Same stored choice ('mainnet'), a settleable asset: mainnet again.
		expect(resolve(Coin.hbd.value, 'mainnet', 'wallet', hive).network.value).toBe(
			Network.hiveMainnet.value
		);
	});

	it('a Bitcoin wallet login can be paid BTC on Bitcoin', () => {
		const r = resolve(Coin.btc.value, 'mainnet', 'wallet', btc);
		expect(r.network.value).toBe(Network.btcMainnet.value);
		expect(r.blocked).toBeUndefined();
	});

	it('logged out, mainnet-to-self is blocked rather than assumed', () => {
		expect(resolve(Coin.hbd.value, 'mainnet', 'wallet', undefined).blocked).toBe(
			'wallet-cannot-receive'
		);
	});
});
