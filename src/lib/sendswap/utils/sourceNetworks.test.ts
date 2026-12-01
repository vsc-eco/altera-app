import { describe, expect, it } from 'vitest';
import { canPayFrom } from './sourceNetworks';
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
	it('Hive: only a Hive login', () => {
		expect(canPayFrom(Network.hiveMainnet.value, hive)).toBe(true);
		expect(canPayFrom(Network.hiveMainnet.value, evm)).toBe(false);
		expect(canPayFrom(Network.hiveMainnet.value, btc)).toBe(false);
	});
	it('Bitcoin: only a Bitcoin wallet login', () => {
		expect(canPayFrom(Network.btcMainnet.value, btc)).toBe(true);
		expect(canPayFrom(Network.btcMainnet.value, hive)).toBe(false);
		expect(canPayFrom(Network.btcMainnet.value, evm)).toBe(false);
	});
	it('nothing without a login, and no unknown network', () => {
		expect(canPayFrom(Network.hiveMainnet.value, undefined)).toBe(false);
		expect(canPayFrom('somewhere', hive)).toBe(false);
	});
});
