import { describe, expect, it } from 'vitest';
import {
	RECEIVE_KIND_LABEL,
	receiveLink,
	receivePath,
	receiveTarget,
	recipientParam
} from './receiveLink';
import type { Auth } from '$lib/auth/store';

const EVM = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee';
const BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

const authed = (did: string, extra: Record<string, unknown> = {}) =>
	({
		status: 'authenticated',
		value: { did, address: 'ignored', provider: 'aioha', ...extra }
	}) as unknown as Auth;

describe('receiveTarget: the payee shown on the Receive tab', () => {
	it('names a Hive login by its username', () => {
		expect(receiveTarget(authed('hive:alice'))).toEqual({
			did: 'hive:alice',
			address: 'alice',
			kind: 'hive'
		});
	});

	/**
	 * From the DID, not from `auth.value.address`: a wallet reports whatever
	 * casing it likes, and the indexer matches DIDs exactly — so the address
	 * handed out has to be the checksummed one the ledger credits.
	 */
	it('names an EVM login by its checksummed address', () => {
		const lower = EVM.toLowerCase();
		const target = receiveTarget(
			authed(`did:pkh:eip155:1:${EVM}`, { provider: 'reown', address: lower })
		);
		expect(target).toEqual({ did: `did:pkh:eip155:1:${EVM}`, address: EVM, kind: 'evm' });
		expect(target!.address).not.toBe(lower);
	});

	it('names a Bitcoin login by its address', () => {
		const did = `did:pkh:bip122:000000000019d6689c085ae165831e93:${BTC}`;
		expect(receiveTarget(authed(did, { provider: 'reown' }))).toEqual({
			did,
			address: BTC,
			kind: 'btc'
		});
	});

	it('shows nothing before a login resolves, or without one', () => {
		expect(receiveTarget(undefined)).toBeUndefined();
		expect(receiveTarget({ status: 'none' } as Auth)).toBeUndefined();
		expect(receiveTarget({ status: 'pending' } as Auth)).toBeUndefined();
		expect(receiveTarget({ status: 'authenticated' } as Auth)).toBeUndefined();
	});

	/** An address under "pay me here" has to be right or not be there: a DID
	 *  shape we cannot read is not guessed at. */
	it('shows nothing for a login shape it does not recognise', () => {
		expect(receiveTarget(authed('did:key:z6Mk…'))).toBeUndefined();
		expect(receiveTarget(authed('did:pkh:solana:xyz:somebody'))).toBeUndefined();
	});

	it('labels every kind it can return', () => {
		for (const kind of ['hive', 'evm', 'btc'] as const) {
			expect(RECEIVE_KIND_LABEL[kind]).toBeTruthy();
		}
	});
});

describe('the link the QR carries', () => {
	it('opens the transfer flow with the payee filled in', () => {
		expect(receivePath('alice')).toBe('/transfer?to=alice');
		expect(receiveLink('https://alterawallet.com', 'alice')).toBe(
			'https://alterawallet.com/transfer?to=alice'
		);
	});

	// `QR.svelte` only renders a tappable link for an https:// payload
	// (APP-19), and a phone camera needs an origin to open anything at all.
	it('is absolute and https, which is what a camera and the QR both need', () => {
		const link = receiveLink('https://dev.alterawallet.com', EVM);
		expect(link.startsWith('https://')).toBe(true);
		expect(new URL(link).pathname).toBe('/transfer');
	});

	it('survives a trailing slash on the origin', () => {
		expect(receiveLink('https://alterawallet.com/', 'alice')).toBe(
			'https://alterawallet.com/transfer?to=alice'
		);
	});

	it('round-trips every address kind through the query string', () => {
		for (const address of ['alice', EVM, BTC]) {
			const url = new URL(receiveLink('https://alterawallet.com', address));
			expect(recipientParam(url.searchParams.get('to'))).toBe(address);
		}
	});
});

describe('recipientParam: what a link from someone else may fill in', () => {
	it('accepts the three forms a Magi account can be reached as', () => {
		expect(recipientParam('alice')).toBe('alice');
		expect(recipientParam(EVM)).toBe(EVM);
		expect(recipientParam(BTC)).toBe(BTC);
	});

	it('accepts a testnet Bitcoin address, which a testnet build hands out', () => {
		const tb = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
		expect(recipientParam(tb)).toBe(tb);
	});

	/** The decoration people paste along with a name, not a reason to refuse. */
	it('strips @ and hive:', () => {
		expect(recipientParam('@alice')).toBe('alice');
		expect(recipientParam('hive:alice')).toBe('alice');
		expect(recipientParam('  alice  ')).toBe('alice');
	});

	it('accepts a DID pasted whole', () => {
		const did = `did:pkh:eip155:1:${EVM}`;
		expect(recipientParam(did)).toBe(did);
	});

	/**
	 * A value from a stranger's link that the field cannot pay would read as
	 * the app's own error — the recipient box would open pre-filled with
	 * something it then refuses.
	 */
	it('refuses what is not payable on Magi', () => {
		for (const bad of ['', null, undefined, 'not an address', 'UPPERCASE', 'ab', '0xdeadbeef']) {
			expect(recipientParam(bad)).toBeUndefined();
		}
	});

	/** `validateRecipient` only checks the `did:pkh:` prefix, so the bound is
	 *  here: a Bitcoin DID is the longest legitimate value at ~111 chars. */
	it('refuses an absurdly long value', () => {
		expect(recipientParam(`did:pkh:${'a'.repeat(400)}`)).toBeUndefined();
		const btcDid = `did:pkh:bip122:000000000019d6689c085ae165831e93:${BTC}`;
		expect(recipientParam(btcDid)).toBe(btcDid);
	});
});
