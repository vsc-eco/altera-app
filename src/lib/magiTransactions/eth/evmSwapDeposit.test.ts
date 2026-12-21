import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	buildEvmSwapInstruction,
	MAX_DEPOSIT_RECIPIENT_BYTES,
	MAX_DEPOSIT_RECIPIENT_BYTES_V2
} from './evmSwapDeposit';

const net = vi.hoisted(() => ({ testnet: false }));
vi.mock('../../../client', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../../client')>()),
	isVscTestnet: () => net.testnet
}));
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

/** A swap paid with ETH, settling on Hive — the common case. */
const toHive = {
	recipient: 'alice',
	toCoin: Coin.hbd.value,
	toNetwork: Network.hiveMainnet.value,
	minAmountOut: '8000'
};

/** AFFILIATE-HBD-1: the OsaSwap fee every swap names, long and short. */
const FEE = { beneficiary: 'hive:altera.app', ref_bps: '25' };
const FEE_SHORT = '&b=hive:altera.app&r=25';

/** Parse an instruction back into pairs, so assertions do not depend on order. */
const pairs = (instruction: string) =>
	Object.fromEntries(instruction.split('&').map((p) => p.split(/=(.*)/s).slice(0, 2)));

describe('buildEvmSwapInstruction', () => {
	it('uses asset_out, NOT the BTC route’s swap_asset_out', () => {
		const r = buildEvmSwapInstruction(toHive);
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(pairs(r.instruction)).toEqual({
			swap_to: 'hive:alice',
			asset_out: Coin.hbd.value,
			// The floor comes down by the fee: the router checks it after the fee.
			min_amount_out: '7980',
			destination_chain: 'HIVE',
			...FEE
		});
		expect(r.paysAlteraFee).toBe(true);
		expect(r.instruction).not.toContain('swap_asset_out');
	});

	it('is a plain query string, not ABI-encoded, and carries no percent-encoding', () => {
		const r = buildEvmSwapInstruction(toHive);
		expect(r.ok && r.instruction).toMatch(/^[\w:=&.-]+$/);
		expect(r.ok && r.instruction).not.toContain('%');
	});

	/**
	 * RP-8: routeDeposit runs a swap only with the depositor's floor, and
	 * otherwise credits the deposit in its own asset. Sending without one would
	 * silently turn a swap into a deposit.
	 */
	it('refuses without a usable min_amount_out, zero included', () => {
		for (const minAmountOut of [undefined, '', '0', '00', 'abc', '1.5', '-1']) {
			const r = buildEvmSwapInstruction({ ...toHive, minAmountOut });
			expect(r.ok, String(minAmountOut)).toBe(false);
			expect(!r.ok && r.error).toMatch(/quote is not ready/);
		}
	});

	/**
	 * MAGI is named, not left out. The router normalizes it to empty before
	 * every swap path, so it runs exactly as an absent key does today — but
	 * after the bridge update an Ethereum-paid swap with no destination_chain
	 * is refunded rather than swapped.
	 */
	it('names MAGI explicitly when settling on Magi', () => {
		const r = buildEvmSwapInstruction({
			...toHive,
			toCoin: Coin.hbd.value,
			toNetwork: Network.magi.value
		});
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(pairs(r.instruction).destination_chain).toBe('MAGI');
		expect(pairs(r.instruction).swap_to).toBe('hive:alice');
	});

	/** Every route names its chain: a missing key is the refund case. */
	it('always carries a destination_chain', () => {
		for (const toNetwork of [
			Network.magi.value,
			Network.hiveMainnet.value,
			Network.ethMainnet.value
		]) {
			const r = buildEvmSwapInstruction({
				...toHive,
				toCoin: toNetwork === Network.ethMainnet.value ? Coin.usdc.value : Coin.hbd.value,
				toNetwork,
				recipient:
					toNetwork === Network.ethMainnet.value
						? '0x1111111111111111111111111111111111111111'
						: 'alice'
			});
			expect(r.ok, toNetwork).toBe(true);
			if (!r.ok) continue;
			expect(pairs(r.instruction).destination_chain, toNetwork).toBeTruthy();
		}
	});

	describe('an Ethereum payout', () => {
		const toEth = {
			recipient: '0x1111111111111111111111111111111111111111',
			toCoin: Coin.usdc.value,
			toNetwork: Network.ethMainnet.value,
			minAmountOut: '3000000'
		};

		it('addresses the recipient as a DID and sets destination_chain ETH', () => {
			const r = buildEvmSwapInstruction(toEth);
			expect(r.ok).toBe(true);
			if (!r.ok) return;
			expect(pairs(r.instruction)).toEqual({
				swap_to: `did:pkh:eip155:1:${toEth.recipient}`,
				asset_out: Coin.usdc.value,
				min_amount_out: '2992500',
				destination_chain: 'ETH',
				...FEE
			});
		});

		it('never carries payout_gas_limit: ETH to ETH on Ethereum is not a swap', () => {
			// The field exists on the BTC route because BTC to ETH is a real pair.
			// Here the input already IS ETH on Ethereum, so the only pair that
			// could want it is refused outright.
			const r = buildEvmSwapInstruction({ ...toEth, toCoin: Coin.eth.value });
			expect(r.ok).toBe(false);
		});

		it('refuses a recipient that is not an Ethereum address, and the zero address', () => {
			for (const recipient of ['alice', 'hive:alice', '0xnope', '0x' + '0'.repeat(40)]) {
				const r = buildEvmSwapInstruction({ ...toEth, recipient });
				expect(r.ok, recipient).toBe(false);
			}
		});

		it('refuses ETH to ETH, which is not a swap', () => {
			const r = buildEvmSwapInstruction({ ...toEth, toCoin: Coin.eth.value });
			expect(r.ok).toBe(false);
			expect(!r.ok && r.error).toMatch(/other than ETH on Ethereum/);
		});
	});

	/** Owner 12-17: ETH or USDC on Ethereum -> BTC on Bitcoin (evm-mapping
	 *  f0668ee). The bridge takes a plain Bitcoin address for a Bitcoin payout,
	 *  and nothing else. */
	describe('a Bitcoin payout', () => {
		const toBtc = {
			...toHive,
			toCoin: Coin.btc.value,
			toNetwork: Network.btcMainnet.value
		};
		const taproot = 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297';

		it('pays a plain Bitcoin address, named as is', () => {
			for (const addr of [
				'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				taproot,
				'1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2',
				'3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'
			]) {
				const r = buildEvmSwapInstruction({ ...toBtc, recipient: addr });
				expect(r.ok, addr).toBe(true);
				if (r.ok) {
					expect(r.recipient).toBe(addr);
					expect(r.instruction).toBe(
						`swap_to=${addr}&asset_out=btc&min_amount_out=7980&destination_chain=BTC&beneficiary=hive:altera.app&ref_bps=25`
					);
				}
			}
		});

		it('refuses anything but a mainnet Bitcoin address', () => {
			for (const recipient of [
				'lordbutterfly',
				'0xF434fb109Fb6467e4FC37345c48A8b23F11d329B',
				'did:pkh:bip122:000000000019d6689c085ae165831e93:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
				'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
				'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdx'
			]) {
				const r = buildEvmSwapInstruction({ ...toBtc, recipient });
				expect(r.ok, recipient).toBe(false);
				expect(!r.ok && r.error, recipient).toMatch(/Bitcoin address/);
			}
		});

		describe('on the Magi testnet (paired with Sepolia and Bitcoin testnet3)', () => {
			afterEach(() => {
				net.testnet = false;
			});

			it('pays a testnet3 address and refuses a mainnet one', () => {
				net.testnet = true;
				const tb1 = 'tb1qkwhydv7gk64r28fvzu8jhpmf2rppkayhsn40ag';
				const ok = buildEvmSwapInstruction({ ...toBtc, recipient: tb1 });
				expect(ok.ok).toBe(true);
				if (ok.ok) expect(pairs(ok.instruction).swap_to).toBe(tb1);
				const bad = buildEvmSwapInstruction({
					...toBtc,
					recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'
				});
				expect(bad.ok).toBe(false);
				expect(!bad.ok && bad.error).toMatch(/Bitcoin address/);
			});
		});

		it('USDC uses the short keys, so a taproot address fits the 128-byte deposit', () => {
			const r = buildEvmSwapInstruction({
				...toBtc,
				fromCoin: Coin.usdc.value,
				channel: 'deposit_recipient',
				recipient: taproot,
				minAmountOut: '123456789'
			});
			expect(r.ok).toBe(true);
			if (r.ok) {
				expect(r.instruction).toBe(`s=${taproot}&a=btc&m=123148148&c=BTC${FEE_SHORT}`);
				expect(new TextEncoder().encode(r.instruction).length).toBeLessThanOrEqual(128);
			}
		});
	});

	/**
	 * A5: a swap_to that is not a Magi identity is IGNORED by the contract and
	 * the deposit stays with the depositor — the calldata is depositor-signed
	 * and final, so it cannot refuse the map. It has to be right before signing.
	 */
	it('refuses a receiver the contract would ignore', () => {
		for (const recipient of ['', '   ', 'not a name!', 'UPPER', 'a']) {
			expect(buildEvmSwapInstruction({ ...toHive, recipient }).ok, recipient).toBe(false);
		}
	});

	it('requires a Hive account for a Hive payout', () => {
		const r = buildEvmSwapInstruction({
			...toHive,
			recipient: '0x1111111111111111111111111111111111111111'
		});
		expect(r.ok).toBe(false);
		expect(!r.ok && r.error).toMatch(/Hive account/);
	});

	it('strips a leading @ and an existing eip155 DID prefix', () => {
		expect(buildEvmSwapInstruction({ ...toHive, recipient: '@alice' }).ok).toBe(true);
		const r = buildEvmSwapInstruction({
			recipient: 'did:pkh:eip155:1:0x1111111111111111111111111111111111111111',
			toCoin: Coin.usdc.value,
			toNetwork: Network.ethMainnet.value,
			minAmountOut: '3000000'
		});
		expect(r.ok && pairs(r.instruction).swap_to).toBe(
			'did:pkh:eip155:1:0x1111111111111111111111111111111111111111'
		);
	});
});

describe('meetsEthDepositMinimum (the bridge never acts on less: DUST-1)', () => {
	it('0.001 ETH and above may be sent; less, empty or junk may not', async () => {
		const { meetsEthDepositMinimum, ETH_DEPOSIT_MINIMUM_TEXT } = await import('./evmSwapDeposit');
		expect(ETH_DEPOSIT_MINIMUM_TEXT).toBe('0.001 ETH');
		for (const ok of ['0.001', '0.0010', '0.5', '2']) expect(meetsEthDepositMinimum(ok)).toBe(true);
		for (const no of ['0.000999999', '0.0005', '0', '', 'abc'])
			expect(meetsEthDepositMinimum(no)).toBe(false);
	});
});

/**
 * The USDC channel: MagiDeposit.depositToken's `recipient` argument, which the
 * bridge has read as instructions since account-mapping PR #35 (live on
 * mainnet 2026-12-06). Same grammar as the calldata channel, one bound and one
 * spelling of its own.
 */
describe('buildEvmSwapInstruction: the USDC deposit-recipient channel', () => {
	const usdcToHive = {
		...toHive,
		fromCoin: Coin.usdc.value,
		channel: 'deposit_recipient' as const
	};

	it('builds the same instruction USDC pays with', () => {
		const r = buildEvmSwapInstruction(usdcToHive);
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(pairs(r.instruction)).toEqual({
			swap_to: 'hive:alice',
			asset_out: Coin.hbd.value,
			min_amount_out: '7980',
			destination_chain: 'HIVE',
			...FEE
		});
	});

	it('fits the 128-byte recipient bound, and says so when it does not', () => {
		const ok = buildEvmSwapInstruction(usdcToHive);
		expect(ok.ok && new TextEncoder().encode(ok.instruction).length).toBeLessThanOrEqual(128);
		// A 70-digit floor is inside uint256: over the bound with the long keys,
		// inside it with the short ones.
		const long = buildEvmSwapInstruction({ ...usdcToHive, minAmountOut: '9'.repeat(70) });
		expect(long.ok && long.instruction).toBe(
			`s=hive:alice&a=hbd&m=9975${'0'.repeat(66)}&c=HIVE${FEE_SHORT}`
		);
		// A 60-digit floor for an EVM account is over it even with the short keys.
		const over = buildEvmSwapInstruction({
			...usdcToHive,
			recipient: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
			toNetwork: Network.magi.value,
			minAmountOut: '9'.repeat(60)
		});
		expect(over.ok).toBe(false);
		expect(!over.ok && over.error).toMatch(/128/);
	});

	// Owner on dev 18.12: USDC into STARPRO on Magi for an EVM account was
	// refused, "129 of 128 bytes". The full DID with the long keys is 124 bytes
	// before the floor's digits (STARPRO's is 5). The bridge reads the short
	// keys on the USDC path too (deposit_contract.go -> routeDeposit ->
	// expandInstructionKey), so they are used when the long form does not fit.
	it('a payout on Magi to an EVM account fits, with the short keys', () => {
		const r = buildEvmSwapInstruction({
			...usdcToHive,
			recipient: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
			toCoin: 'starpro',
			toNetwork: Network.magi.value,
			minAmountOut: '27773'
		});
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		const did = 'did:pkh:eip155:1:0x742d35Cc6634C0532925a3b844Bc454e4438f44e';
		expect(r.instruction.toLowerCase()).toBe(
			`s=${did}&a=starpro&m=27704&c=MAGI${FEE_SHORT}`.toLowerCase()
		);
		expect(new TextEncoder().encode(r.instruction).length).toBeLessThanOrEqual(128);
		// ETH pays through the unbounded calldata: the long keys, as before.
		const viaCalldata = buildEvmSwapInstruction({
			...usdcToHive,
			fromCoin: Coin.eth.value,
			channel: 'calldata',
			recipient: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
			toCoin: 'starpro',
			toNetwork: Network.magi.value,
			minAmountOut: '27773'
		});
		expect(viaCalldata.ok && pairs(viaCalldata.instruction)).toEqual({
			swap_to: r.ok && r.instruction.split('&')[0].slice(2),
			asset_out: 'starpro',
			min_amount_out: '27704',
			destination_chain: 'MAGI',
			...FEE
		});
	});

	// The calldata channel is unbounded and keeps the explicit DID; the deposit
	// one cannot afford it (135 bytes against 118), and the contract's
	// `namedIdentity` re-derives the checksummed DID from the bare address.
	it('ETH settlement: calldata names the full DID, which is why it will not fit here', () => {
		const toEth = {
			recipient: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
			toCoin: Coin.eth.value,
			toNetwork: Network.ethMainnet.value,
			minAmountOut: '1000000000000000'
		};
		const viaCalldata = buildEvmSwapInstruction({ ...toEth, fromCoin: Coin.usdc.value });
		expect(viaCalldata.ok).toBe(true);
		if (viaCalldata.ok) {
			expect(pairs(viaCalldata.instruction).swap_to).toBe(
				'did:pkh:eip155:1:0x742d35cc6634c0532925a3b844bc454e4438f44e'
			);
			expect(new TextEncoder().encode(viaCalldata.instruction).length).toBeGreaterThan(128);
		}
	});

	// Refused rather than sent: the only Ethereum payout a USDC input can ask
	// for is ETH, and an ETH payout wants payout_gas_limit — 23 bytes the
	// 128-byte budget has no room for. Without it a payout to an address that
	// has never been seen can mine status 0.
	/**
	 * AFFILIATE-HBD-1: MagiDepositV2 takes 256 bytes, so the fee fits every
	 * receiver. On MagiDeposit's 128 alone (a bridge with no V2 yet) a swap
	 * whose fee does not fit goes exactly as it went before the fee, rather
	 * than not at all.
	 */
	describe("the OsaSwap fee and the deposit contract's bound", () => {
		const evmOnMagi = {
			...usdcToHive,
			recipient: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
			toNetwork: Network.magi.value
		};
		const did = 'did:pkh:eip155:1:0x742d35Cc6634C0532925a3b844Bc454e4438f44e';
		const floor40 = '1'.repeat(40);
		const floor40LessFee = (BigInt(floor40) - (BigInt(floor40) * 25n) / 10000n).toString();

		it('MagiDeposit: carries the fee when it fits', () => {
			const r = buildEvmSwapInstruction({ ...evmOnMagi, minAmountOut: '27773' });
			expect(r.ok && r.paysAlteraFee).toBe(true);
		});

		it('MagiDeposit: without room for the fee, the swap goes as before the fee', () => {
			const r = buildEvmSwapInstruction({ ...evmOnMagi, minAmountOut: floor40 });
			expect(r.ok).toBe(true);
			if (!r.ok) return;
			expect(r.paysAlteraFee).toBe(false);
			expect(r.instruction).toBe(`s=${did}&a=hbd&m=${floor40}&c=MAGI`);
			expect(new TextEncoder().encode(r.instruction).length).toBeLessThanOrEqual(
				MAX_DEPOSIT_RECIPIENT_BYTES
			);
		});

		it('MagiDepositV2: the same swap carries the fee, its floor less the fee', () => {
			const r = buildEvmSwapInstruction({
				...evmOnMagi,
				minAmountOut: floor40,
				recipientCap: MAX_DEPOSIT_RECIPIENT_BYTES_V2
			});
			expect(r.ok).toBe(true);
			if (!r.ok) return;
			expect(r.paysAlteraFee).toBe(true);
			// 199 bytes: inside 256 with the long keys, so it keeps them.
			expect(pairs(r.instruction)).toEqual({
				swap_to: did,
				asset_out: 'hbd',
				min_amount_out: floor40LessFee,
				destination_chain: 'MAGI',
				...FEE
			});
			expect(new TextEncoder().encode(r.instruction).length).toBeGreaterThan(
				MAX_DEPOSIT_RECIPIENT_BYTES
			);
		});

		it('MagiDepositV2: still refuses what does not fit 256, naming 256', () => {
			const r = buildEvmSwapInstruction({
				...evmOnMagi,
				minAmountOut: '9'.repeat(200),
				recipientCap: MAX_DEPOSIT_RECIPIENT_BYTES_V2
			});
			expect(r.ok).toBe(false);
			expect(!r.ok && r.error).toMatch(/of 256 bytes/);
		});

		it('ETH calldata is unbounded: always the fee, long keys', () => {
			const r = buildEvmSwapInstruction({
				...evmOnMagi,
				fromCoin: Coin.eth.value,
				channel: 'calldata',
				minAmountOut: '9'.repeat(200)
			});
			expect(r.ok && r.paysAlteraFee).toBe(true);
			expect(r.ok && pairs(r.instruction)).toMatchObject(FEE);
		});
	});

	it('refuses to settle back on Ethereum, with the reason', () => {
		const r = buildEvmSwapInstruction({
			...usdcToHive,
			recipient: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
			toCoin: Coin.eth.value,
			toNetwork: Network.ethMainnet.value
		});
		expect(r.ok).toBe(false);
		expect(!r.ok && r.error).toMatch(/Magi or Hive, not back on Ethereum/);
	});

	// The same-asset guard used to be hardcoded to ETH, so it would have let a
	// USDC-into-USDC swap through while refusing USDC into ETH.
	it('the same asset on the same chain is refused per INPUT coin', () => {
		const sameAsset = buildEvmSwapInstruction({
			...usdcToHive,
			recipient: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
			toCoin: Coin.usdc.value,
			toNetwork: Network.ethMainnet.value
		});
		expect(sameAsset.ok).toBe(false);
		expect(!sameAsset.ok && sameAsset.error).toMatch(/other than USDC/);
		// and ETH input keeps its own wording
		const eth = buildEvmSwapInstruction({
			recipient: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
			toCoin: Coin.eth.value,
			toNetwork: Network.ethMainnet.value,
			minAmountOut: '1'
		});
		expect(!eth.ok && eth.error).toMatch(/other than ETH/);
	});

	it('still demands a positive floor: a zero one is not protection (RP-8)', () => {
		for (const min of ['0', '', '-1', 'abc'])
			expect(buildEvmSwapInstruction({ ...usdcToHive, minAmountOut: min }).ok).toBe(false);
	});
});
