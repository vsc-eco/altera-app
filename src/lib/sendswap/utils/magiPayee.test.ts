import { describe, it, expect } from 'vitest';
import { otherMagiPayee } from './magiPayee';

const BTC = 'bc1qm882035g7sx8mva7808g8zuup65k9j87fv9hlk';
const BTC_DID = `did:pkh:bip122:000000000019d6689c085ae165831e93:${BTC}`;
const EVM = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const EVM_DID = `did:pkh:eip155:1:${EVM}`;

describe('otherMagiPayee: who a Magi-settled swap actually credits', () => {
	it('says nothing when the recipient is the signer, in any of the three forms', () => {
		const same = [
			{ recipient: BTC, ownDid: BTC_DID },
			{ recipient: BTC_DID, ownDid: BTC_DID },
			{ recipient: EVM, ownDid: EVM_DID },
			// A checksum is only casing: one account, not two.
			{ recipient: EVM.toLowerCase(), ownDid: EVM_DID },
			{ recipient: 'alice', ownDid: 'hive:alice' },
			{ recipient: '@alice', ownDid: 'hive:alice' },
			{ recipient: 'hive:alice', ownDid: 'hive:alice' }
		];
		for (const { recipient, ownDid } of same) {
			expect(otherMagiPayee({ settlesOnMagi: true, recipient, ownDid }), recipient).toBeNull();
		}
	});

	it('names the account when it is somebody else, Bitcoin, EVM or Hive', () => {
		expect(
			otherMagiPayee({
				settlesOnMagi: true,
				recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				ownDid: BTC_DID
			})
		).toBe(
			'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'
		);
		// Another EVM wallet. (A MIS-typed one does not reach here: a mixed-case
		// address whose checksum fails is refused under the field, before
		// Review, so `magiRecipient` returns no DID for it at all.)
		const otherEvm = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd';
		expect(
			otherMagiPayee({ settlesOnMagi: true, recipient: otherEvm, ownDid: EVM_DID })?.toLowerCase()
		).toBe(`did:pkh:eip155:1:${otherEvm}`);
		expect(otherMagiPayee({ settlesOnMagi: true, recipient: 'bob', ownDid: 'hive:alice' })).toBe(
			'hive:bob'
		);
		// A BTC wallet paying a Hive account, and the other way round.
		expect(otherMagiPayee({ settlesOnMagi: true, recipient: 'bob', ownDid: BTC_DID })).toBe(
			'hive:bob'
		);
		expect(otherMagiPayee({ settlesOnMagi: true, recipient: BTC, ownDid: 'hive:alice' })).toBe(
			BTC_DID
		);
	});

	it('says nothing off Magi, with nothing typed, with no login, or for a value that is no recipient', () => {
		expect(
			otherMagiPayee({ settlesOnMagi: false, recipient: 'bob', ownDid: 'hive:alice' })
		).toBeNull();
		expect(
			otherMagiPayee({ settlesOnMagi: true, recipient: '  ', ownDid: 'hive:alice' })
		).toBeNull();
		expect(otherMagiPayee({ settlesOnMagi: true, recipient: 'bob', ownDid: undefined })).toBeNull();
		// Refused by the card before Review; the field says why.
		expect(
			otherMagiPayee({ settlesOnMagi: true, recipient: 'x', ownDid: 'hive:alice' })
		).toBeNull();
	});

	it('is network-aware: a testnet Bitcoin address resolves on a testnet app', () => {
		const tb = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
		expect(
			otherMagiPayee({ settlesOnMagi: true, recipient: tb, ownDid: 'hive:alice', testnet: true })
		).toContain(`:${tb}`);
	});
});
