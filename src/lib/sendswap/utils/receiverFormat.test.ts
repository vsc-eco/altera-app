import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkReceiverFormat, receiverPlaceholder } from './receiverFormat';
import { Coin } from './sendOptions';

const base = {
	toCoin: Coin.hbd.value,
	isEvmPayout: false,
	ethNetworkLabel: 'Ethereum Mainnet',
	testnet: false
};
const check = (o: Partial<typeof base> & { address?: string }) =>
	checkReceiverFormat({ ...base, ...o });

/** Real mainnet addresses, one per script type the network accepts. */
const BTC_MAINNET = [
	'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5', // P2WPKH
	'1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', // P2PKH
	'3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', // P2SH
	'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297' // Taproot
];

describe('checkReceiverFormat: a BTC payout', () => {
	const btc = { toCoin: Coin.btc.value };

	it('accepts every mainnet script type', () => {
		for (const address of BTC_MAINNET) expect(check({ ...btc, address }).ok, address).toBe(true);
	});

	/**
	 * The case that prompted this: the field asked for "username or address" on a
	 * HBD -> BTC swap, so a Hive name looked like a valid answer. It is paid on
	 * chain, and nothing downstream can tell a wrong address from the right one.
	 */
	it('refuses a Hive name, and says what it wants instead', () => {
		const r = check({ ...btc, address: 'alice' });
		expect(r.ok).toBe(false);
		expect(!r.ok && r.reason).toMatch(/starts with 1, 3 or bc1/);
	});

	it('refuses an Ethereum address and a near-miss', () => {
		for (const address of [
			'0x1111111111111111111111111111111111111111',
			'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr6', // bad checksum
			'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5x' // too long
		]) {
			expect(check({ ...btc, address }).ok, address).toBe(false);
		}
	});

	it('refuses a mainnet address on testnet, and the reverse', () => {
		expect(check({ ...btc, address: BTC_MAINNET[0], testnet: true }).ok).toBe(false);
		expect(
			check({ ...btc, address: 'tb1q0dvh96jwnqsrl8mrk9h5l2h2p4kqxtrfyvzpq2', testnet: false }).ok
		).toBe(false);
	});

	it('names the right network in the reason', () => {
		const t = check({ ...btc, address: 'nope', testnet: true });
		expect(!t.ok && t.reason).toMatch(/testnet/);
		const m = check({ ...btc, address: 'nope', testnet: false });
		expect(!m.ok && m.reason).not.toMatch(/testnet/);
	});
});

describe('checkReceiverFormat: an Ethereum payout', () => {
	const evm = { isEvmPayout: true, toCoin: Coin.eth.value };

	it('accepts a 0x address', () => {
		expect(check({ ...evm, address: '0x1111111111111111111111111111111111111111' }).ok).toBe(true);
	});

	it('refuses the zero address, which is well-formed and unspendable', () => {
		expect(check({ ...evm, address: '0x' + '0'.repeat(40) }).ok).toBe(false);
	});

	it('refuses a Hive name and a Bitcoin address', () => {
		for (const address of ['alice', BTC_MAINNET[0]])
			expect(check({ ...evm, address }).ok, address).toBe(false);
	});
});

describe('checkReceiverFormat: everything else', () => {
	it('accepts a Hive name for a Magi or Hive payout', () => {
		expect(check({ address: 'alice' }).ok).toBe(true);
		expect(check({ address: 'hive:alice' }).ok).toBe(true);
	});

	/**
	 * Emptiness is the required-field state, which the card already renders. If
	 * it were reported here as well, one empty field would show two errors.
	 */
	it('treats an empty receiver as ok, not as a bad format', () => {
		for (const address of [undefined, '', '   ']) {
			expect(check({ address, toCoin: Coin.btc.value }).ok, String(address)).toBe(true);
			expect(check({ address, isEvmPayout: true }).ok, String(address)).toBe(true);
		}
	});

	it('trims before judging, so a pasted address with spaces passes', () => {
		expect(check({ toCoin: Coin.btc.value, address: `  ${BTC_MAINNET[0]}  ` }).ok).toBe(true);
	});
});

/** Owner, 17.12: a Hive name is typed bare; "@alice" is not a second spelling. */
describe('checkReceiverFormat: a leading @ is refused', () => {
	it('refuses "@alice" and says to drop the @', () => {
		const r = check({ address: '@alice' });
		expect(r.ok).toBe(false);
		expect(!r.ok && r.reason).toBe('Type the name without the @: alice');
	});

	it('refuses it for every payout, with the same reason', () => {
		for (const o of [{}, { toCoin: Coin.btc.value }, { isEvmPayout: true }]) {
			const r = check({ ...o, address: '  @@alice ' });
			expect(r.ok).toBe(false);
			expect(!r.ok && r.reason).toBe('Type the name without the @: alice');
		}
	});
});

/**
 * The quick swap on the dashboard: the receiver is never filled in from the
 * login, and a source is offered only to the wallet that holds it.
 */
describe('QuickSwap: no receiver pre-fill, sources from the connected wallet only', () => {
	const src = readFileSync(resolve(process.cwd(), 'src/lib/cards/QuickSwap.svelte'), 'utf-8');

	it('never writes the login into the receiver', () => {
		expect(src).not.toMatch(/lastAutofilledReceiver/);
		expect(src).not.toMatch(/txState\.toUsername\s*=\s*walletReceiver/);
	});

	it('offers BTC only to a Bitcoin wallet login, HIVE/HBD only to a Hive login', () => {
		const body = src.slice(
			src.indexOf('const fromAllowedValues'),
			src.indexOf('function isFromTokenAllowed')
		);
		expect(body).toMatch(
			/provider === 'aioha'\) return new Set\(\[Coin\.hive\.value, Coin\.hbd\.value\]\)/
		);
		expect(body).toMatch(/did\.startsWith\('did:pkh:bip122:'\)/);
		expect(body).not.toMatch(/\.\.\.btc/);
	});

	it('does not restore a saved source the login cannot pay, and refuses one at swap time', () => {
		const start = src.slice(
			src.indexOf('function applyStartDetails'),
			src.indexOf('let swapDetailsInitialized')
		);
		expect(start).toMatch(/storedFrom && isFromTokenAllowed\(storedFrom\.coin\.value\)/);
		const validate = src.slice(
			src.indexOf('function validateSwap'),
			src.indexOf('async function requestSwap')
		);
		expect(validate).toMatch(
			/if \(!isFromTokenAllowed\(fromCoinDef\.value\)\) \{\s*setError\(blockedReason\(fromCoinDef\.value\)\);\s*return false;/
		);
		// One message per refused source, the picker's tooltip and the swap
		// error alike: no older wording left in the check.
		expect(validate).not.toMatch(/requires a Hive wallet|cannot sign BTC/);
	});

	it('says "Connect a … wallet to swap X", no "pay" (owner 17.12)', () => {
		const reason = src.slice(
			src.indexOf('function blockedReason'),
			src.indexOf('function isToTokenAllowed')
		);
		expect(reason).toMatch(/'Connect a Bitcoin wallet to swap BTC'/);
		expect(reason).toMatch(/`Connect a Hive wallet to swap \$\{value\.toUpperCase\(\)\}`/);
		expect(reason).not.toMatch(/pay with|Log in with Hive/);
	});
});

describe('receiverPlaceholder: the field says what it wants', () => {
	it('names Bitcoin for a BTC payout, per network', () => {
		expect(receiverPlaceholder({ ...base, toCoin: Coin.btc.value })).toBe(
			'Bitcoin address (bc1...)'
		);
		expect(receiverPlaceholder({ ...base, toCoin: Coin.btc.value, testnet: true })).toBe(
			'Bitcoin testnet address (tb1...)'
		);
	});

	it('names the chain for an Ethereum payout', () => {
		expect(receiverPlaceholder({ ...base, isEvmPayout: true })).toBe(
			'Ethereum Mainnet address (0x...)'
		);
	});

	it('falls back to the generic prompt where a name is valid', () => {
		expect(receiverPlaceholder(base)).toBe('username or address');
	});

	it('prefers the EVM prompt when both could apply', () => {
		// An ETH payout's toCoin is not BTC, but guard the precedence anyway.
		expect(receiverPlaceholder({ ...base, toCoin: Coin.btc.value, isEvmPayout: true })).toMatch(
			/0x/
		);
	});
});

/**
 * Drift guard, in the style of pools/swapCalcConsumers.test.ts.
 *
 * Both swap surfaces decided the receiver's format for themselves, and each got
 * it half right: the card checked the address only on submit and never named
 * the format, while /swap refused a malformed Bitcoin address and said nothing
 * at all, because its `recipientError` covered only the Magi and Hive cases.
 * The rule is one function now; these assert it stays the one both ask.
 */
describe('both swap surfaces route the receiver check through this module', () => {
	const consumers = [
		'src/lib/cards/QuickSwap.svelte',
		'src/lib/sendswap/stages/SwapOptions.svelte'
	];

	for (const rel of consumers) {
		describe(rel, () => {
			const src = readFileSync(resolve(process.cwd(), rel), 'utf-8');

			it('calls checkReceiverFormat', () => {
				expect(src).toMatch(/\bcheckReceiverFormat\s*\(/);
			});

			/**
			 * The copy-paste regression: a surface re-deriving the rule with
			 * `validate()` from bitcoin-address-validation drifts from the reason
			 * text, and that is how /swap ended up refusing an address silently.
			 */
			it('does not validate a Bitcoin address inline', () => {
				expect(src).not.toMatch(/validateBtcAddr\s*\(/);
				expect(src).not.toMatch(/from 'bitcoin-address-validation'/);
			});
		});
	}
});
