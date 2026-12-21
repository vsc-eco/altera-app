import { describe, it, expect, vi } from 'vitest';

const verify = vi.hoisted(() =>
	vi.fn(async (_instruction: string, address: string, _network: string) => address)
);
vi.mock('./depositAddress', () => ({ verifiedBtcDepositAddress: verify }));
import {
	buildBtcSwapInstruction,
	checkBtcRefundAddress,
	hasBtcSwapMinAmountOut,
	btcAddressNetwork,
	loginHasBtcRefundAddress,
	requestBtcSwapDepositAddress,
	hiveAccountExists
} from './swapDeposit';
import { hasQuoteMinimum } from '$lib/magiTransactions/hive/vscOperations/swap';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
import { BTC_MAINNET_CAIP } from '$lib/auth/btcCaip';

const BTC_ADDR = 'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5';
/** AFFILIATE-HBD-1: the OsaSwap fee every swap paid with Bitcoin names; the BTC
 *  contract passes it on to the router, which takes it once at the HBD point. */
const FEE = { beneficiary: 'hive:altera.app', ref_bps: '25' };

/** The instruction the QuickSwap card builds for a Hive-settled output (QuickSwap.svelte requestSwap). */
function quickSwapInstruction(receiver: string, toAsset: string) {
	const normalized = receiver.startsWith('hive:')
		? receiver
		: receiver.startsWith('@')
			? `hive:${receiver.slice(1)}`
			: `hive:${receiver}`;
	const chainMap: Record<string, string> = { hive: 'HIVE', hbd: 'HIVE', btc: 'BTC' };
	return new URLSearchParams({
		swap_to: normalized,
		swap_asset_out: toAsset,
		destination_chain: chainMap[toAsset] ?? 'MAGI',
		...FEE
	}).toString();
}

// These pin the instruction SHAPE (swap_to / swap_asset_out /
// destination_chain), so they set refundsActive explicitly rather than reading
// DEPOSIT_SWAP_REFUNDS_ACTIVE — the live flag is now on, and a shape test
// should not change meaning when it is flipped. They test the refund_to branch
// used while sender refunds are off, so they pin senderRefunds: false (the
// live flag is on since 12-01). The flag-on shape has its own
// coverage in the 'deposit-swap refunds' block below.
describe('buildBtcSwapInstruction', () => {
	it.each(['innopay', '@innopay', 'hive:innopay', '  innopay  '])(
		'settles on Hive like QuickSwap for receiver %j',
		(recipient) => {
			for (const coin of [Coin.hbd, Coin.hive]) {
				const r = buildBtcSwapInstruction({
					recipient,
					toCoin: coin.value,
					toNetwork: Network.hiveMainnet.value,
					refundsActive: false,
					senderRefunds: false
				});
				expect(r).toEqual({
					ok: true,
					recipient: 'hive:innopay',
					instruction: quickSwapInstruction(recipient.trim(), coin.value)
				});
			}
		}
	);

	it('pins the exact Hive instruction string', () => {
		const r = buildBtcSwapInstruction({
			recipient: 'innopay',
			toCoin: Coin.hbd.value,
			toNetwork: Network.hiveMainnet.value,
			refundsActive: false,
			senderRefunds: false
		});
		expect(r.ok && r.instruction).toBe(
			'swap_to=hive%3Ainnopay&swap_asset_out=hbd&destination_chain=HIVE&beneficiary=hive%3Aaltera.app&ref_bps=25'
		);
	});

	it("keeps the output on Magi for the sender's own BTC address (no destination_chain)", () => {
		const r = buildBtcSwapInstruction({
			recipient: BTC_ADDR,
			toCoin: Coin.hbd.value,
			toNetwork: Network.magi.value,
			refundsActive: false,
			senderRefunds: false
		});
		const did = `did:pkh:bip122:${BTC_MAINNET_CAIP}:${BTC_ADDR}`;
		expect(r).toEqual({
			ok: true,
			recipient: did,
			instruction: new URLSearchParams({ swap_to: did, swap_asset_out: 'hbd', ...FEE }).toString()
		});
	});

	it('passes a DID through and accepts a Hive account on Magi', () => {
		const did = `did:pkh:bip122:${BTC_MAINNET_CAIP}:${BTC_ADDR}`;
		const a = buildBtcSwapInstruction({
			recipient: did,
			toCoin: 'hive',
			toNetwork: 'magi',
			refundsActive: false,
			senderRefunds: false
		});
		expect(a.ok && a.recipient).toBe(did);
		const b = buildBtcSwapInstruction({
			recipient: 'innopay',
			toCoin: 'hive',
			toNetwork: 'magi',
			refundsActive: false,
			senderRefunds: false
		});
		expect(b.ok && b.instruction).toBe(
			'swap_to=hive%3Ainnopay&swap_asset_out=hive&beneficiary=hive%3Aaltera.app&ref_bps=25'
		);
	});

	it('refuses a non-Hive receiver for a Hive payout', () => {
		const r = buildBtcSwapInstruction({
			recipient: BTC_ADDR,
			toCoin: Coin.hbd.value,
			toNetwork: Network.hiveMainnet.value
		});
		expect(r).toEqual({ ok: false, error: 'Enter a Hive account to receive on Hive.' });
	});

	it('refuses BTC as the output and any destination other than Magi or Hive', () => {
		expect(
			buildBtcSwapInstruction({ recipient: 'innopay', toCoin: 'btc', toNetwork: 'magi' }).ok
		).toBe(false);
		expect(
			buildBtcSwapInstruction({
				recipient: BTC_ADDR,
				toCoin: 'hbd',
				toNetwork: Network.btcMainnet.value
			}).ok
		).toBe(false);
	});

	it('refuses an empty or unreadable receiver', () => {
		for (const recipient of [undefined, '', '   ', '@']) {
			expect(
				buildBtcSwapInstruction({ recipient, toCoin: 'hbd', toNetwork: 'hive_mainnet' })
			).toEqual({ ok: false, error: 'Enter a receiver.' });
		}
		const r = buildBtcSwapInstruction({
			recipient: 'not-a-name-or-an-address-at-all',
			toCoin: 'hbd',
			toNetwork: 'magi'
		});
		expect(r.ok).toBe(false);
	});
});

describe('requestBtcSwapDepositAddress', () => {
	const okResponse = (body: unknown) =>
		new Response(JSON.stringify(body), {
			status: 200,
			headers: { 'Content-Type': 'application/json' }
		});

	it('posts the instruction and network to the same-origin proxy and returns the address', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(okResponse({ address: 'bc1qdeposit', raw: 'x' }));
		const address = await requestBtcSwapDepositAddress('swap_to=hive%3Aa', 'mainnet', fetchImpl);
		expect(address).toBe('bc1qdeposit');
		expect(verify).toHaveBeenCalledWith('swap_to=hive%3Aa', 'bc1qdeposit', 'mainnet');
		expect(fetchImpl).toHaveBeenCalledWith('/api/mapping-bot', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ instruction: 'swap_to=hive%3Aa', network: 'mainnet' })
		});
	});

	it("an address that is not the BTC contract's own for the instruction is never returned", async () => {
		const fetchImpl = vi.fn().mockResolvedValue(okResponse({ address: 'bc1qattacker', raw: 'x' }));
		verify.mockRejectedValueOnce(new Error("not the Bitcoin contract's address"));
		await expect(
			requestBtcSwapDepositAddress('deposit_to=hive:alice', 'mainnet', fetchImpl)
		).rejects.toThrow("not the Bitcoin contract's address");
		expect(verify).toHaveBeenLastCalledWith('deposit_to=hive:alice', 'bc1qattacker', 'mainnet');
	});

	it('throws the proxy status and text on an error', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(new Response('upstream down', { status: 502 }));
		await expect(requestBtcSwapDepositAddress('i', 'testnet', fetchImpl)).rejects.toThrow(
			'Mapping bot error (502): upstream down'
		);
	});

	it('throws when the proxy returns no address', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(okResponse({}));
		await expect(requestBtcSwapDepositAddress('i', 'mainnet', fetchImpl)).rejects.toThrow(
			'Mapping bot returned no address'
		);
	});
});

describe('deposit-swap refunds (refund_to, min_amount_out, minimum)', () => {
	const base = {
		recipient: 'innopay',
		toCoin: 'hbd',
		toNetwork: 'hive_mainnet',
		amountSats: 11_600
	};

	it('adds nothing while refunds are not active (contract not upgraded)', () => {
		const r = buildBtcSwapInstruction({
			...base,
			refundTo: 'hive:sender',
			minAmountOut: '7900',
			refundsActive: false,
			senderRefunds: false
		});
		expect(r.ok && r.instruction).toBe(
			'swap_to=hive%3Ainnopay&swap_asset_out=hbd&destination_chain=HIVE&beneficiary=hive%3Aaltera.app&ref_bps=25'
		);
	});

	it("carries the sender's refund_to and the min once active", () => {
		const btc = buildBtcSwapInstruction({
			...base,
			refundTo: 'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5',
			minAmountOut: '7900',
			refundsActive: true,
			senderRefunds: false
		});
		expect(btc.ok && btc.instruction).toBe(
			'swap_to=hive%3Ainnopay&swap_asset_out=hbd&destination_chain=HIVE&refund_to=bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5&min_amount_out=7881&beneficiary=hive%3Aaltera.app&ref_bps=25'
		);
		const hive = buildBtcSwapInstruction({
			...base,
			refundTo: 'hive:sender',
			minAmountOut: '7900',
			refundsActive: true,
			senderRefunds: false
		});
		expect(hive.ok && hive.instruction).toBe(
			'swap_to=hive%3Ainnopay&swap_asset_out=hbd&destination_chain=HIVE&refund_to=hive%3Asender&min_amount_out=7881&beneficiary=hive%3Aaltera.app&ref_bps=25'
		);
	});

	it('refuses to issue an address without a quote minimum once active', () => {
		for (const minAmountOut of [undefined, '', '0', '000', '12.5', 'abc', '-5']) {
			const r = buildBtcSwapInstruction({
				...base,
				refundTo: 'hive:sender',
				minAmountOut,
				refundsActive: true,
				senderRefunds: false
			});
			expect(r.ok, String(minAmountOut)).toBe(false);
		}
		// While refunds are off nothing changes: no min is sent, as today.
		expect(
			buildBtcSwapInstruction({ ...base, refundsActive: false, senderRefunds: false }).ok
		).toBe(true);
	});

	it('refuses without a refund target once active (an EVM-only login)', () => {
		const r = buildBtcSwapInstruction({
			...base,
			refundTo: 'did:pkh:eip155:1:0xabc',
			refundsActive: true,
			senderRefunds: false
		});
		expect(r.ok).toBe(false);
		expect(buildBtcSwapInstruction({ ...base, refundsActive: true, senderRefunds: false }).ok).toBe(
			false
		);
	});

	it('refuses a swap too small to refund on Bitcoin', () => {
		const r = buildBtcSwapInstruction({ ...base, amountSats: 9_999 });
		expect(r).toEqual({
			ok: false,
			error:
				'A swap paid with Bitcoin needs at least 0.0001 BTC, so a refund can always cover its network fee.'
		});
		expect(
			buildBtcSwapInstruction({
				...base,
				amountSats: 10_000,
				refundsActive: false,
				senderRefunds: false
			}).ok
		).toBe(true);
	});

	it('checks a Hive payout account exists', async () => {
		expect(await hiveAccountExists('hive:innopay', async () => [{ name: 'innopay' }])).toBe(true);
		expect(await hiveAccountExists('@nobody-here', async () => [])).toBe(false);
		await expect(
			hiveAccountExists('x', async () => {
				throw new Error('down');
			})
		).rejects.toThrow('down');
	});
});

describe('btcAddressNetwork (a refund address is really one, on the right network)', () => {
	it('names the network of each address form', () => {
		for (const [addr, want] of [
			['bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5', 'mainnet'],
			['BC1QF87MYTRP3DJ9SM2Y2YENSJ3G454N3P6K2T6SR5', 'mainnet'],
			['1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', 'mainnet'],
			['3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', 'mainnet'],
			['tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', 'testnet'],
			['bcrt1q4h7w2n6jnvs4fc7rvxa78a75rkcxx4ch44jl8m', 'testnet'],
			['mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn', 'testnet'],
			['2N9hLwkSqr1cPQAPxbrGVUjxyjD11G2e1he', 'testnet']
		] as const) {
			expect(btcAddressNetwork(addr), addr).toBe(want);
		}
	});

	it('refuses what only LOOKS like one', () => {
		for (const addr of [
			'',
			undefined,
			'nonsense', // a leading-character test accepted this: 'n' is a testnet prefix
			'manual',
			'3',
			'1',
			'2',
			'bc1qshort', // too short for bech32
			'bC1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5', // mixed case is invalid bech32
			'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5b1o', // 'b','1','o' are not bech32 data
			'0BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', // no base58 version byte
			'1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN0', // '0' is not base58
			'hive:sender',
			'did:pkh:eip155:1:0xabc'
		]) {
			expect(btcAddressNetwork(addr), String(addr)).toBeNull();
		}
	});
});

describe('a refund address on the wrong network is caught here, not at the bot', () => {
	const base = {
		recipient: 'hive:innopay',
		toCoin: Coin.hbd.value,
		toNetwork: Network.hiveMainnet.value,
		amountSats: 20_000,
		minAmountOut: '7900',
		refundsActive: true,
		senderRefunds: false
	};

	it('refuses a testnet refund address on mainnet, and the reverse', () => {
		const onMainnet = buildBtcSwapInstruction({
			...base,
			refundTo: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
			testnet: false
		});
		expect(onMainnet).toEqual({
			ok: false,
			error: 'That refund address is for Bitcoin testnet, but this swap is on mainnet.'
		});
		const onTestnet = buildBtcSwapInstruction({ ...base, refundTo: BTC_ADDR, testnet: true });
		expect(onTestnet).toEqual({
			ok: false,
			error: 'That refund address is for Bitcoin mainnet, but this swap is on testnet.'
		});
	});

	it('accepts the matching network, and a hive: refund on either', () => {
		expect(buildBtcSwapInstruction({ ...base, refundTo: BTC_ADDR, testnet: false }).ok).toBe(true);
		expect(
			buildBtcSwapInstruction({
				...base,
				refundTo: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
				testnet: true
			}).ok
		).toBe(true);
		expect(buildBtcSwapInstruction({ ...base, refundTo: 'hive:sender', testnet: true }).ok).toBe(
			true
		);
	});
});

// SENDER-REFUND-1: the contract refunds the address that sent the BTC, so a
// swap paid with Bitcoin can pay out on Ethereum and needs no refund address.
describe('swaps paid with Bitcoin into Ethereum wallets (sender refunds)', () => {
	const eth = {
		recipient: '0x00000000000000000000000000000000000000E2',
		toCoin: 'eth',
		toNetwork: 'eth_mainnet',
		amountSats: 20_000,
		minAmountOut: '1000000000000000',
		senderRefunds: true
	};
	it('pays an Ethereum address as its identity, with the gas limit for ETH', () => {
		const r = buildBtcSwapInstruction({ ...eth, payoutGasLimit: 25_200 });
		expect(r.ok && r.instruction).toBe(
			'swap_to=did%3Apkh%3Aeip155%3A1%3A0x00000000000000000000000000000000000000e2&swap_asset_out=eth&destination_chain=ETH&payout_gas_limit=25200&min_amount_out=997500000000000&beneficiary=hive%3Aaltera.app&ref_bps=25'
		);
	});
	it('USDC carries no gas limit; only ETH or USDC on Ethereum', () => {
		const usdc = buildBtcSwapInstruction({ ...eth, toCoin: 'usdc', payoutGasLimit: 25_200 });
		expect(usdc.ok && usdc.instruction).not.toContain('payout_gas_limit');
		expect(buildBtcSwapInstruction({ ...eth, toCoin: 'hbd' }).ok).toBe(false);
	});
	it('needs a real Ethereum address', () => {
		for (const recipient of [
			'0xabc',
			'hive:alice',
			'0x0000000000000000000000000000000000000000',
			''
		]) {
			expect(buildBtcSwapInstruction({ ...eth, recipient }).ok, recipient).toBe(false);
		}
	});
	it('never sends a hive: refund_to; keeps a Bitcoin wallet login address as the fallback', () => {
		const hive = buildBtcSwapInstruction({ ...eth, refundTo: 'hive:sender' });
		expect(hive.ok && hive.instruction).not.toContain('refund_to');
		const btc = buildBtcSwapInstruction({
			...eth,
			refundTo: 'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5',
			testnet: false
		});
		expect(btc.ok && btc.instruction).toContain(
			'refund_to=bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5'
		);
		// An Ethereum (MetaMask) login needs no refund address at all.
		expect(buildBtcSwapInstruction({ ...eth, refundTo: 'did:pkh:eip155:1:0xabc' }).ok).toBe(true);
	});
	it('still needs the quote minimum', () => {
		expect(buildBtcSwapInstruction({ ...eth, minAmountOut: undefined }).ok).toBe(false);
	});
	it('with sender refunds off, Ethereum is refused as before', () => {
		expect(buildBtcSwapInstruction({ ...eth, senderRefunds: false }).ok).toBe(false);
	});
	it('is on by default since 12-01 (the live flag)', () => {
		const { senderRefunds: _omit, ...byDefault } = eth;
		expect(buildBtcSwapInstruction(byDefault).ok).toBe(true);
	});
	// A failed Ethereum payout is swapped back to BTC and paid to the sender's Magi
	// identity, which exists for P2PKH, P2SH and P2WPKH only: from Taproot or
	// P2WSH the contract refunds at once (mapping.go magiNamesBtcAddress), so
	// that payout is refused here, before any BTC is sent.
	it('refuses an Ethereum payout whose sender is Taproot or P2WSH', () => {
		for (const refundTo of [
			'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297',
			'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3'
		]) {
			const r = buildBtcSwapInstruction({ ...eth, refundTo, testnet: false });
			expect(r.ok, refundTo).toBe(false);
			expect(!r.ok && r.error).toMatch(/1, 3 or bc1q/);
		}
	});
	it('accepts P2WPKH, P2PKH and P2SH senders for an Ethereum payout, and Taproot for Hive', () => {
		for (const refundTo of [
			'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5',
			'1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2',
			'3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'
		]) {
			expect(buildBtcSwapInstruction({ ...eth, refundTo, testnet: false }).ok, refundTo).toBe(true);
		}
		expect(
			buildBtcSwapInstruction({
				recipient: 'innopay',
				toCoin: Coin.hbd.value,
				toNetwork: Network.hiveMainnet.value,
				amountSats: 20_000,
				minAmountOut: '7900',
				refundTo: 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297',
				testnet: false,
				senderRefunds: true
			}).ok
		).toBe(true);
	});
});

/**
 * The deposit route's own min_amount_out rule, kept separate from
 * `hasQuoteMinimum` on purpose. A UI gate that asks the wrong one waves a swap
 * through to an instruction the builder then refuses, which is a dead step
 * after Confirm rather than a disabled button before it.
 */
describe('hasBtcSwapMinAmountOut', () => {
	it('takes a positive integer in smallest units', () => {
		for (const min of ['1', '8000', '000000000001', '99999999999999999999'])
			expect(hasBtcSwapMinAmountOut(min), min).toBe(true);
	});

	it('refuses nothing, blanks and non-integers', () => {
		for (const min of [undefined, null, '', '   ', 'abc', '12.5', '-1', '1e3', '0x10'])
			expect(hasBtcSwapMinAmountOut(min as string | undefined), String(min)).toBe(false);
	});

	it('refuses zero, where hasQuoteMinimum accepts it', () => {
		// The divergence is the point: swap.ts counts a dust swap's 0 minimum as
		// a quote, the mapping-bot instruction does not.
		for (const min of ['0', '00', ' 0 ']) expect(hasBtcSwapMinAmountOut(min), min).toBe(false);
		expect(hasQuoteMinimum('0'), 'hasQuoteMinimum still accepts 0').toBe(true);
	});

	it('is the rule both refund branches enforce', () => {
		const base = {
			recipient: 'innopay',
			toCoin: Coin.hbd.value,
			toNetwork: Network.hiveMainnet.value,
			amountSats: 20_000,
			refundTo: 'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5',
			testnet: false
		};
		for (const branch of [{ senderRefunds: true }, { senderRefunds: false, refundsActive: true }]) {
			for (const minAmountOut of ['0', '', undefined]) {
				const r = buildBtcSwapInstruction({ ...base, ...branch, minAmountOut });
				expect(r.ok, `${JSON.stringify(branch)} ${minAmountOut}`).toBe(false);
				expect(!r.ok && r.error).toMatch(/quote is not ready/);
			}
			expect(buildBtcSwapInstruction({ ...base, ...branch, minAmountOut: '7900' }).ok).toBe(true);
		}
	});
});

/**
 * The optional Bitcoin fallback refund address, offered to a login that has
 * none of its own.
 *
 * Why it is safe to offer at all: in btc-mapping `mapping.go`
 * (SENDER-REFUND-1) the PROVEN sender wins — `case sender != "":` overwrites
 * the refund target before the instruction's `refund_to` is ever consulted,
 * and a `hive:` value is downgraded (RefundMagi -> RefundNone). So a wrong
 * address here cannot redirect a refund in the ordinary case; it only decides
 * the branch that today means "held for a manual release".
 */
describe('the optional Bitcoin refund address', () => {
	const TAPROOT = 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297';
	const base = { toNetwork: Network.magi.value, testnet: false };

	describe('loginHasBtcRefundAddress', () => {
		it('is true only for a Bitcoin address', () => {
			expect(loginHasBtcRefundAddress(BTC_ADDR)).toBe(true);
		});

		/** The two cases the field exists for: both are dropped by the builder. */
		it('is false for a hive: account and an 0x address', () => {
			for (const v of ['hive:alice', '0x1111111111111111111111111111111111111111', undefined, '']) {
				expect(loginHasBtcRefundAddress(v), String(v)).toBe(false);
			}
		});
	});

	describe('checkBtcRefundAddress', () => {
		/** Blank is the "no fallback" state, which is exactly today's behaviour,
		 *  so it must never read as an error. */
		it('accepts an empty address: the field is optional', () => {
			for (const address of [undefined, '', '   ']) {
				expect(checkBtcRefundAddress({ ...base, address }).ok, String(address)).toBe(true);
			}
		});

		it('accepts a Bitcoin address for the active network', () => {
			expect(checkBtcRefundAddress({ ...base, address: BTC_ADDR }).ok).toBe(true);
			expect(
				checkBtcRefundAddress({
					...base,
					address: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
					testnet: true
				}).ok
			).toBe(true);
		});

		it('refuses a Hive name and an Ethereum address', () => {
			for (const address of ['alice', 'hive:alice', '0x1111111111111111111111111111111111111111']) {
				const r = checkBtcRefundAddress({ ...base, address });
				expect(r.ok, address).toBe(false);
				expect(!r.ok && r.reason).toMatch(/not a Bitcoin address/);
			}
		});

		it('refuses the other network, and names which one it got', () => {
			const r = checkBtcRefundAddress({ ...base, address: BTC_ADDR, testnet: true });
			expect(r.ok).toBe(false);
			expect(!r.ok && r.reason).toMatch(/mainnet.*testnet|testnet/);
		});

		/**
		 * Taproot is a fine BTC *payout* destination, so this is specifically
		 * about the return path. For a payout that settles asynchronously the
		 * contract needs the return address to have a Magi identity, which the
		 * node derives for P2PKH/P2SH/P2WPKH only; given a Taproot `refund_to`
		 * it declares the swap unusable and refunds instead of swapping. Refused
		 * here so the swap does not silently become a refund.
		 */
		it('refuses Taproot for an Ethereum payout, and accepts it otherwise', () => {
			const eth = checkBtcRefundAddress({
				address: TAPROOT,
				toNetwork: Network.ethMainnet.value,
				testnet: false
			});
			expect(eth.ok).toBe(false);
			expect(!eth.ok && eth.reason).toMatch(/1, 3 or bc1q/);

			// Magi and Hive settle inside the swap call (settlesSynchronously), so
			// the return path is never taken and any address type is fine.
			for (const toNetwork of [Network.magi.value, Network.hiveMainnet.value]) {
				expect(checkBtcRefundAddress({ address: TAPROOT, toNetwork, testnet: false }).ok).toBe(
					true
				);
			}
		});

		/** The check and the builder must agree: the builder is what actually
		 *  refuses, and a check that passed what it rejects would strand the user
		 *  on the deposit step. */
		it('agrees with the builder on a Taproot fallback for Ethereum', () => {
			const built = buildBtcSwapInstruction({
				recipient: '0x1111111111111111111111111111111111111111',
				toCoin: Coin.usdc.value,
				toNetwork: Network.ethMainnet.value,
				refundTo: TAPROOT,
				minAmountOut: '7900',
				senderRefunds: true,
				testnet: false
			});
			expect(built.ok).toBe(false);
			expect(!built.ok && built.error).toMatch(/1, 3 or bc1q/);
		});
	});

	/** A typed fallback reaches the instruction, which is the whole point: with
	 *  it the contract sends a failed swap home by itself instead of holding it. */
	it('a typed address becomes refund_to for a login that has none', () => {
		const built = buildBtcSwapInstruction({
			recipient: 'innopay',
			toCoin: Coin.hbd.value,
			toNetwork: Network.hiveMainnet.value,
			refundTo: BTC_ADDR,
			minAmountOut: '7900',
			senderRefunds: true,
			testnet: false
		});
		expect(built.ok).toBe(true);
		if (!built.ok) return;
		expect(built.instruction).toContain(`refund_to=${BTC_ADDR}`);
	});
});
