import { describe, expect, it } from 'vitest';
import { recipientHint, validateRecipient } from './recipientValidation';
import { EVM_VAULT_ADDRESS, MAGI_DEPOSIT_ADDRESSES, USDC_TOKEN_ADDRESS } from '$lib/constants';

const HIVE = 'tibfox';
const EVM = '0x1111111111111111111111111111111111111111';
const BTC = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

describe('validateRecipient', () => {
	it('asks for something rather than failing silently when empty', () => {
		const r = validateRecipient('', 'btc');
		expect(r.ok).toBe(false);
		expect(!r.ok && r.reason).toContain('Bitcoin address');
	});

	describe('Bitcoin target', () => {
		it('accepts a mainnet address', () => {
			expect(validateRecipient(BTC, 'btc').ok).toBe(true);
		});
		/** The only case the card used to check — and only this one. */
		it('rejects a Hive name', () => {
			expect(validateRecipient(HIVE, 'btc').ok).toBe(false);
		});
		it('rejects a mainnet address when the app is on testnet', () => {
			expect(validateRecipient(BTC, 'btc', { testnet: true }).ok).toBe(false);
		});
	});

	describe('Hive target', () => {
		it('accepts a username, with or without decoration', () => {
			expect(validateRecipient(HIVE, 'hive').ok).toBe(true);
			expect(validateRecipient('@' + HIVE, 'hive').ok).toBe(true);
			expect(validateRecipient('hive:' + HIVE, 'hive').ok).toBe(true);
		});
		it('accepts a dotted account', () => {
			expect(validateRecipient('tibfox.vsc', 'hive').ok).toBe(true);
		});
		/** Used to accept any non-empty string; a malformed name reverts the
		 *  whole router transaction on chain and burns the RC. */
		it('rejects what Hive cannot be', () => {
			for (const bad of ['x', 'UPPERCASE', 'has space', '-leading', BTC, EVM]) {
				expect(validateRecipient(bad, 'hive').ok).toBe(false);
			}
		});
	});

	describe('Magi target', () => {
		it('accepts the three ways to name a Magi account', () => {
			expect(validateRecipient(HIVE, 'magi').ok).toBe(true);
			expect(validateRecipient(EVM, 'magi').ok).toBe(true);
			expect(validateRecipient(BTC, 'magi').ok).toBe(true);
			expect(validateRecipient('did:pkh:eip155:1:' + EVM, 'magi').ok).toBe(true);
		});
		/** Used to accept anything, because the address was ignored entirely. */
		it('rejects nonsense', () => {
			expect(validateRecipient('not an address', 'magi').ok).toBe(false);
			expect(validateRecipient('0xzzzz', 'magi').ok).toBe(false);
		});
	});

	it('gives each target its own hint', () => {
		expect(recipientHint('btc')).toContain('Bitcoin');
		expect(recipientHint('hive')).toContain('Hive');
		expect(recipientHint('magi')).toContain('EVM');
	});
});

describe('an Ethereum payout to a contract', () => {
	it('refuses the token contract the bridge itself refuses', () => {
		// mainnet 404e7f8b, 2026-12-28: the router call went out and the bridge
		// answered "refusing withdrawal to the token contract itself".
		const check = validateRecipient(USDC_TOKEN_ADDRESS, 'eth');
		expect(check.ok).toBe(false);
		expect(check.ok === false && check.reason).toMatch(/stuck/i);
	});

	it('refuses it however it is cased', () => {
		expect(validateRecipient(USDC_TOKEN_ADDRESS.toLowerCase(), 'eth').ok).toBe(false);
		expect(validateRecipient(USDC_TOKEN_ADDRESS.toUpperCase().replace('0X', '0x'), 'eth').ok).toBe(
			false
		);
	});

	it('refuses the bridge vault and the deposit contracts', () => {
		if (EVM_VAULT_ADDRESS) expect(validateRecipient(EVM_VAULT_ADDRESS, 'eth').ok).toBe(false);
		for (const addr of MAGI_DEPOSIT_ADDRESSES) {
			expect(validateRecipient(addr, 'eth').ok).toBe(false);
		}
	});

	it('still takes an ordinary wallet address', () => {
		expect(validateRecipient('0x42d6781528dD894a9536862ec6FB039D55e262ba', 'eth').ok).toBe(true);
	});
});
