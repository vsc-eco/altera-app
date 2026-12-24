/**
 * The swap's fee rows (owner 17.12): amounts, never rates, and a total that is
 * the shown rows added up, in the coin and in dollars.
 */
import { describe, it, expect } from 'vitest';
import {
	alteraFeeUnits,
	poolFeesInOutput,
	swapFeeRows,
	type FeeRow,
	type SwapFeeRowsInput
} from './swapFeeRows';
import type { SwapHop, TypedPoolDepths } from '$lib/calc';

const usdc = { decimals: 6, unit: 'USDC' };
const eth = { decimals: 18, unit: 'ETH' };
const btc = { decimals: 8, unit: 'BTC' };

function rows(p: Partial<SwapFeeRowsInput> & Pick<SwapFeeRowsInput, 'decimals' | 'unit'>) {
	return swapFeeRows({
		protocol: 0n,
		slip: 0n,
		poolOutput: 0n,
		alteraFeeBps: 25,
		network: null,
		usdPerUnit: 1,
		...p
	});
}
const byKey = (r: FeeRow[], k: FeeRow['key']) => r.find((x) => x.key === k)!;
/** The first number in a value ("0.014901 USDC" -> 0.014901), in shown units. */
const num = (v: string, i = 0) => (v.match(/[\d,]+\.?\d*/g) ?? [])[i]?.replace(/,/g, '') ?? '0';
const units = (v: string, shown: number, i = 0) => {
	const [a, b = ''] = num(v, i).split('.');
	return BigInt(a + b.padEnd(shown, '0').slice(0, shown));
};
/** The i-th dollar figure in whole cents; "< $0.01" is a fee under a cent, 0. */
const cents = (v: string | null, i = 0) => {
	if (v == null) return 0;
	const part = v.split(' - ')[i] ?? '';
	if (part.trim().startsWith('<')) return 0;
	return Math.round(Number(part.match(/\$([\d,]+\.\d\d)/)?.[1].replace(/,/g, '') ?? 0) * 100);
};

describe('swapFeeRows: the rows', () => {
	it('names the four fees and the total, in order', () => {
		const r = rows({ ...usdc, protocol: 9516n, slip: 440000n, poolOutput: 5960723n });
		expect(r.map((x) => x.label)).toEqual([
			'Protocol fee',
			'Slip fee',
			'OsaSwap fee (0.25%)',
			'Total fee'
		]);
	});

	it('HBD to USDC on Ethereum (the 12-16 swap): every row an amount, the total their sum', () => {
		const r = rows({
			...usdc,
			protocol: 9516n,
			slip: 440000n,
			poolOutput: 5960723n,
			network: { kind: 'eth', proof: 150000, gas: null }
		});
		expect(byKey(r, 'protocol').value).toBe('0.009516 USDC');
		expect(byKey(r, 'slip').value).toBe('0.440000 USDC');
		// floor(5,960,723 x 25 / 10,000), as the pool takes it
		expect(byKey(r, 'altera').value).toBe('0.014901 USDC');
		expect(byKey(r, 'network').label).toBe('ETH network fee');
		expect(byKey(r, 'network').value).toBe('0.150000 USDC + gas');
		expect(byKey(r, 'total').value).toBe('0.614417 USDC + gas');
		// cents add the same way: 1 + 44 + 1 + 15
		expect(byKey(r, 'total').usd).toBe('$0.61 + gas');
	});

	it('the ETH network fee is the ZK proof fee and the gas, once the gas is priced', () => {
		const r = rows({
			...usdc,
			protocol: 1000n,
			slip: 0n,
			poolOutput: 4000000n,
			network: { kind: 'eth', proof: 150000, gas: 13456 }
		});
		expect(byKey(r, 'network').value).toBe('0.163456 USDC');
		expect(byKey(r, 'network').hint).toContain('0.150000 USDC');
		expect(byKey(r, 'network').hint).toContain('0.013456 USDC');
		expect(byKey(r, 'total').value).toBe('0.174456 USDC');
		expect(byKey(r, 'total').value).not.toContain('gas');
	});

	it('a Bitcoin payout: a BTC network fee range, and a total range', () => {
		const r = rows({
			...btc,
			protocol: 20n,
			slip: 150n,
			poolOutput: 16723n,
			network: { kind: 'btc', low: 144, high: 320 },
			usdPerUnit: 46_000
		});
		expect(byKey(r, 'network').label).toBe('BTC network fee');
		expect(byKey(r, 'network').value).toBe('~0.00000144 - 0.00000320 BTC');
		// 20 + 150 + 41 + 144 / 320
		expect(byKey(r, 'total').value).toBe('~0.00000355 - 0.00000531 BTC');
	});

	it('a fee rate not read yet is said, not left out of the total', () => {
		const r = rows({ ...btc, protocol: 20n, poolOutput: 16723n, network: { kind: 'btc-pending' } });
		expect(byKey(r, 'network').value).toBe('-');
		expect(byKey(r, 'total').value).toMatch(/\+ miner fee$/);
	});

	it('no OsaSwap fee: the row says Free and adds nothing', () => {
		const r = rows({ ...usdc, protocol: 100n, slip: 200n, poolOutput: 1000000n, alteraFeeBps: 0 });
		expect(byKey(r, 'altera')).toMatchObject({ label: 'OsaSwap fee', value: 'Free', usd: null });
		expect(byKey(r, 'total').value).toBe('0.000300 USDC');
	});

	it('an ETH payout shows 8 decimals, each fee rounded up, never down', () => {
		const r = rows({
			...eth,
			protocol: 1n, // one wei still costs something
			slip: 0n,
			poolOutput: 2_000_000_000_000_000n,
			network: { kind: 'eth', proof: 50_000_000_000_000, gas: 12_345_678_901 }
		});
		expect(byKey(r, 'protocol').value).toBe('0.00000001 ETH');
		expect(byKey(r, 'slip').value).toBe('0 ETH');
		expect(byKey(r, 'slip').usd).toBeNull();
		expect(byKey(r, 'altera').value).toBe('0.00000500 ETH');
		// 0.00005 proof + 0.00000002 gas (12,345,678,901 wei, rounded up)
		expect(byKey(r, 'network').value).toBe('0.00005002 ETH');
		expect(byKey(r, 'total').value).toBe('0.00005503 ETH');
	});

	it('a fee under a cent reads "< $0.01", never "$0.00"', () => {
		const r = rows({ ...usdc, protocol: 4000n, poolOutput: 1000n });
		expect(byKey(r, 'protocol').usd).toBe('< $0.01');
		// Nothing charged: no dollar figure at all.
		expect(byKey(r, 'slip').usd).toBeNull();
	});

	it('no price: no dollar figures, the amounts still add up', () => {
		const r = rows({ ...usdc, protocol: 100n, slip: 5n, poolOutput: 1000000n, usdPerUnit: 0 });
		expect(r.every((x) => x.usd === null)).toBe(true);
		// 100 + 5 + 2,500 (the OsaSwap fee on 1 USDC)
		expect(byKey(r, 'total').value).toBe('0.002605 USDC');
	});
});

describe('swapFeeRows: the shown rows add up to the shown total', () => {
	// A seeded generator, so a failure reproduces.
	let seed = 1217;
	const rnd = (max: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return Math.floor((seed / 2 ** 31) * max);
	};
	const coins = [usdc, eth, btc, { decimals: 3, unit: 'HIVE' }];

	it('for 2,000 random swaps, in the coin and in cents', () => {
		for (let i = 0; i < 2000; i++) {
			const coin = coins[i % coins.length];
			const scale = 10 ** Math.min(coin.decimals, 12);
			const kind = rnd(4);
			const network: SwapFeeRowsInput['network'] =
				kind === 0
					? null
					: kind === 1
						? { kind: 'eth', proof: rnd(scale), gas: rnd(2) ? rnd(scale) : null }
						: kind === 2
							? { kind: 'btc', low: rnd(scale), high: 0 }
							: { kind: 'btc-pending' };
			if (network?.kind === 'btc') network.high = network.low + rnd(scale);
			const r = rows({
				...coin,
				protocol: BigInt(rnd(scale)),
				slip: BigInt(rnd(scale * 10)),
				poolOutput: BigInt(rnd(scale * 1000)),
				alteraFeeBps: rnd(2) ? 25 : 0,
				network,
				usdPerUnit: [0, 1, 0.23, 46_000, 3_100][rnd(5)]
			});
			const shown = Math.min(coin.decimals, 8);
			const fees = r.filter((x) => x.key !== 'total' && x.value !== 'Free' && x.value !== '-');
			const total = byKey(r, 'total');
			const range = total.value.startsWith('~');
			const lo = fees.reduce((a, x) => a + units(x.value, shown, 0), 0n);
			const hi = fees.reduce(
				(a, x) => a + units(x.value, shown, x.value.startsWith('~') ? 1 : 0),
				0n
			);
			expect(units(total.value, shown, 0), `row ${i} low`).toBe(lo);
			if (range) expect(units(total.value, shown, 1), `row ${i} high`).toBe(hi);
			else expect(hi, `row ${i}`).toBe(lo);
			if (total.usd) {
				const cl = fees.reduce((a, x) => a + cents(x.usd, 0), 0);
				const ch = fees.reduce((a, x) => a + cents(x.usd, x.usd?.includes(' - ') ? 1 : 0), 0);
				if (!total.usd.startsWith('<')) expect(cents(total.usd, 0), `row ${i} cents`).toBe(cl);
				if (total.usd.includes(' - ')) expect(cents(total.usd, 1), `row ${i} cents high`).toBe(ch);
			}
		}
	});
});

describe('alteraFeeUnits', () => {
	it('is the pool’s floored 25 bps of its output', () => {
		expect(alteraFeeUnits(5960723n, 25)).toBe(14901n);
		expect(alteraFeeUnits(39n, 25)).toBe(0n);
		expect(alteraFeeUnits(5960723n, 0)).toBe(0n);
	});
});

describe('poolFeesInOutput', () => {
	const pool = (a0: string, a1: string, r0: bigint, r1: bigint): TypedPoolDepths => ({
		contractId: 'c',
		asset0: a0,
		asset1: a1,
		reserve0: r0,
		reserve1: r1
	});

	it('one pool: its own fees, already in the output', () => {
		expect(poolFeesInOutput({ baseFee: 7n, clpFee: 9n }, null)).toEqual({ protocol: 7n, slip: 9n });
	});

	it('two pools: the first pool’s HBD fees valued at the second pool’s price, rounded up', () => {
		// pool 2 holds 1,000,000 HBD units against 100,000 sats: 1 HBD unit = 0.1 sat
		const route: SwapHop[] = [
			{ pool: pool('hive', 'hbd', 1n, 1n), assetIn: 'hive', assetOut: 'hbd' },
			{ pool: pool('hbd', 'btc', 1_000_000n, 100_000n), assetIn: 'hbd', assetOut: 'btc' }
		];
		const fees = poolFeesInOutput(
			{
				baseFee: 3n,
				clpFee: 40n,
				hop1Fee: { asset: 'hbd', baseFee: 25n, clpFee: 101n, totalFee: 126n }
			},
			route
		);
		// 25 x 0.1 = 2.5 -> 3; 101 x 0.1 = 10.1 -> 11
		expect(fees).toEqual({ protocol: 3n + 3n, slip: 40n + 11n });
	});
});

describe('swapFeeRows: the limit signed with the swap', () => {
	it('USDC on Ethereum: the proof fee and the gas limit together', () => {
		const r = rows({
			...usdc,
			protocol: 9516n,
			poolOutput: 5960723n,
			network: { kind: 'eth', proof: 76_430, gas: 66_224, limit: 1_000_000 }
		});
		const n = byKey(r, 'network');
		expect(n.value).toBe('0.142654 USDC');
		expect(n.limit).toBe('at most 1.07643 USDC (≈ $1.08)');
		expect(n.hint).toContain('your coins come back to you');
		// the limit is what it may be, not what it is: the total does not hold it
		expect(num(byKey(r, 'total').value)).toBe('0.167071');
	});
	it('Bitcoin: the miner fee alone, also before its rate is read', () => {
		for (const network of [
			{ kind: 'btc' as const, low: 144, high: 320, limit: 1_300 },
			{ kind: 'btc-pending' as const, limit: 1_300 }
		]) {
			const n = byKey(
				rows({ ...btc, poolOutput: 50_000n, usdPerUnit: 87_000, network }),
				'network'
			);
			expect(n.limit).toBe('at most 0.000013 BTC (≈ $1.13)');
		}
	});
	it('without a price the coin alone; without a limit nothing', () => {
		const net = { kind: 'btc' as const, low: 144, high: 320 };
		const priced = rows({ ...btc, usdPerUnit: 0, network: { ...net, limit: 1_300 } });
		expect(byKey(priced, 'network').limit).toBe('at most 0.000013 BTC');
		const n = byKey(rows({ ...btc, network: net }), 'network');
		expect(n.limit).toBeUndefined();
		expect(n.hint).not.toContain('come back');
	});
});
