import { describe, expect, it } from 'vitest';
import { magiRecipient, magiSettlementMismatch } from './magiRecipient';

const GOOD = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const TYPO = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee'; // one character off, checksum wrong

describe('magiRecipient ("Send to address" on Magi)', () => {
	it('a Hive name, with or without @ or hive:', () => {
		expect(magiRecipient('altera.app')).toEqual({ ok: true, did: 'hive:altera.app' });
		expect(magiRecipient('@bob-1')).toEqual({ ok: true, did: 'hive:bob-1' });
		expect(magiRecipient('hive:lordbutterfly')).toEqual({ ok: true, did: 'hive:lordbutterfly' });
	});

	it('an invalid Hive name is refused, never sent as hive:@x or hive:Bob', () => {
		expect(magiRecipient('Bob')).toMatchObject({ ok: false, error: expect.stringMatching(/lower case/) });
		expect(magiRecipient('ab').ok).toBe(false);
		expect(magiRecipient('a.verylongnameeeeeee').ok).toBe(false);
	});

	it('a 0x address: checksummed did:pkh; a wrong checksum is refused (it would pay an address nobody owns)', () => {
		expect(magiRecipient(GOOD.toLowerCase())).toEqual({ ok: true, did: `did:pkh:eip155:1:${GOOD}` });
		expect(magiRecipient(GOOD)).toEqual({ ok: true, did: `did:pkh:eip155:1:${GOOD}` });
		expect(magiRecipient(TYPO)).toMatchObject({ ok: false, error: expect.stringMatching(/checksum/) });
		expect(magiRecipient(`did:pkh:eip155:1:${TYPO}`).ok).toBe(false);
		expect(magiRecipient(`did:pkh:eip155:1:${GOOD.toLowerCase()}`)).toEqual({
			ok: true,
			did: `did:pkh:eip155:1:${GOOD}`
		});
	});

	it('an all-upper-case 0x address is valid (EIP-55 unchecksummed) and paid checksummed', () => {
		expect(magiRecipient('0x' + GOOD.slice(2).toUpperCase())).toEqual({
			ok: true,
			did: `did:pkh:eip155:1:${GOOD}`
		});
	});

	it('a Bitcoin address becomes its did:pkh:bip122', () => {
		const r = magiRecipient('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq');
		expect(r).toMatchObject({ ok: true, did: expect.stringMatching(/^did:pkh:bip122:.*:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq$/) });
	});

	it('anything else is refused instead of paying the sender', () => {
		expect(magiRecipient('XmP9oTH6bN2GpBk9WNtk7kQpzrhtjtuWHC').ok).toBe(false); // a DASH address
		expect(magiRecipient('   ').ok).toBe(false);
	});
});

/**
 * A swap kept on Magi, paid to a chain address.
 *
 * The case these pin: mainnet HIVE -> ETH to `0x42d6…`, settlement left on
 * Magi by the persisted toggle. The payload carried no `destination_chain`,
 * the router credited `did:pkh:eip155:1:0x42d6…` on the Magi ledger, and
 * 0.00388 ETH sat under the bridge's 0.01 minimum withdrawal — safe, and
 * unmovable. Nothing on the way there said a word.
 */
describe('magiSettlementMismatch', () => {
	const ETH = '0x42d6781528dD894a9536862ec6FB039D55e262ba';
	const BTC = 'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5';

	it('refuses an Ethereum address for ETH settling on Magi', () => {
		const msg = magiSettlementMismatch({ toCoin: 'eth', recipient: ETH });
		expect(msg).toMatch(/Ethereum address/);
		expect(msg).toMatch(/settles on Magi/);
		// It says how to get what was meant, both ways round.
		expect(msg).toMatch(/Set the destination to Ethereum/);
		expect(msg).toContain(`did:pkh:eip155:1:${ETH}`);
	});

	it('refuses it for USDC too', () => {
		expect(magiSettlementMismatch({ toCoin: 'usdc', recipient: ETH })).toMatch(/USDC/);
	});

	it('takes an unchecksummed address, which magiRecipient accepts as well', () => {
		expect(magiSettlementMismatch({ toCoin: 'eth', recipient: ETH.toLowerCase() })).toBeTruthy();
	});

	it('refuses a Bitcoin address for BTC settling on Magi', () => {
		expect(magiSettlementMismatch({ toCoin: 'btc', recipient: BTC })).toMatch(/Bitcoin address/);
	});

	it('allows the explicit DID: that names a Magi account on purpose', () => {
		expect(
			magiSettlementMismatch({ toCoin: 'eth', recipient: `did:pkh:eip155:1:${ETH}` })
		).toBeNull();
		expect(
			magiSettlementMismatch({
				toCoin: 'btc',
				recipient: `did:pkh:bip122:000000000019d6689c085ae165831e93:${BTC}`
			})
		).toBeNull();
	});

	it('allows your own address: keeping your own ETH on Magi is the normal case', () => {
		expect(
			magiSettlementMismatch({
				toCoin: 'eth',
				recipient: ETH,
				ownDid: `did:pkh:eip155:1:${ETH}`
			})
		).toBeNull();
		// Compared without case, as `sameMagiAccount` does: a checksum is casing.
		expect(
			magiSettlementMismatch({
				toCoin: 'eth',
				recipient: ETH.toLowerCase(),
				ownDid: `did:pkh:eip155:1:${ETH}`
			})
		).toBeNull();
	});

	it('does not fire for an address that is not the output chain', () => {
		// HBD paid to an EVM account on Magi is ordinary: HBD has no Ethereum
		// form, so there is no chain the address could have meant instead.
		expect(magiSettlementMismatch({ toCoin: 'hbd', recipient: ETH })).toBeNull();
		expect(magiSettlementMismatch({ toCoin: 'hive', recipient: BTC })).toBeNull();
	});

	it('is silent on a Hive name and on an empty field', () => {
		expect(magiSettlementMismatch({ toCoin: 'eth', recipient: 'tibfox' })).toBeNull();
		expect(magiSettlementMismatch({ toCoin: 'eth', recipient: '   ' })).toBeNull();
		expect(magiSettlementMismatch({ toCoin: 'eth', recipient: undefined })).toBeNull();
	});

	it('reads a testnet Bitcoin address only on testnet', () => {
		const tb = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
		expect(magiSettlementMismatch({ toCoin: 'btc', recipient: tb })).toBeNull();
		expect(magiSettlementMismatch({ toCoin: 'btc', recipient: tb, btcTestnet: true })).toMatch(
			/Bitcoin address/
		);
	});
});
