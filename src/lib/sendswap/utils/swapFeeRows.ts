/**
 * The fee rows of a swap, the same on the card and on Review (owner 17.12):
 *
 *   Protocol fee · Slip fee · OsaSwap fee · ETH or BTC network fee · Total fee
 *
 * Every row is in the asset the swap pays out, as an amount, never a rate, and
 * the total is the rows added up. Each row is rounded to what is shown first
 * (an ETH amount shows 8 of its 18 decimals), then summed, so the shown rows
 * add up to the shown total to the last digit; the dollar figures are summed
 * the same way, cent by cent. A fee is rounded up, never down: a cost never
 * reads smaller than it is.
 *
 * Price impact is not a row: it is the rate the pool gives, not a fee taken
 * on top of it, so it is not in the total either.
 *
 * Pure by design, so both screens and the tests read one rule.
 */
import {
	getOrderedDepthsFor,
	slipFeeRuleInForce,
	type SwapCalcResult,
	type SwapHop
} from '$lib/calc';
import { numberFormatLanguage } from '$lib/constants';

/** What the payout's own chain takes, in the output's smallest units. `limit` is
 *  the most it may take, signed with the swap (payoutFeeLimit). */
export type PayoutNetworkFee =
	/** Ethereum: the bridge's ZK proof fee and the gas; `gas` null while the
	 *  bridge cannot price it. */
	| { kind: 'eth'; proof: number; gas: number | null; limit?: number }
	/** Bitcoin: the miner fee, a range over the inputs the payout may spend. */
	| { kind: 'btc'; low: number; high: number; limit?: number }
	/** Bitcoin, its fee rate not read yet (or unreadable): the total says so
	 *  rather than leave the fee out. */
	| { kind: 'btc-pending'; limit?: number };

export type FeeRowKey = 'protocol' | 'slip' | 'altera' | 'network' | 'total';

export interface FeeRow {
	key: FeeRowKey;
	label: string;
	/** "0.014901 USDC", "~0.00000144 - 0.00000320 BTC", "0.150000 USDC + gas", "Free". */
	value: string;
	/** "$0.45", "$0.01 - $0.02", "$0.15 + gas" (each screen puts its own ≈ before it); null when not priced. */
	usd: string | null;
	hint: string;
	/** The network fee's row: "at most 1.15 USDC (≈ $1.15)", the limit signed
	 *  with the swap. */
	limit?: string;
}

export interface SwapFeeRowsInput {
	/** Both pools' protocol fee, in output units (`poolFeesInOutput`). */
	protocol: bigint;
	/** Both pools' slip fee, in output units. */
	slip: bigint;
	/** The pool's output before the OsaSwap fee: the fee is a share of it. */
	poolOutput: bigint;
	/** The OsaSwap fee's rate in bps; 0 when this swap does not pay it. */
	alteraFeeBps: number;
	network: PayoutNetworkFee | null;
	/** The output asset's decimals and its name as shown. */
	decimals: number;
	unit: string;
	/** USD per whole output coin; 0 when there is no price. */
	usdPerUnit: number;
}

/**
 * The pool fees of a quote in the output asset. A one-pool swap's are already
 * in it. On a two-pool route the first pool takes its fees in the middle asset
 * (HBD), so they are valued at the second pool's price, rounded up.
 */
export function poolFeesInOutput(
	result: Pick<SwapCalcResult, 'baseFee' | 'clpFee' | 'hop1Fee'>,
	route: SwapHop[] | null
): { protocol: bigint; slip: bigint } {
	let protocol = result.baseFee;
	let slip = result.clpFee;
	const hop1 = result.hop1Fee;
	if (hop1 && route && route.length === 2) {
		const d = getOrderedDepthsFor(route[1].pool, route[1].assetIn);
		if (d && d.X > 0n) {
			const inOutput = (fee: bigint) => (fee * d.Y + d.X - 1n) / d.X;
			protocol += inOutput(hop1.baseFee);
			slip += inOutput(hop1.clpFee);
		}
	}
	return { protocol, slip };
}

/** The OsaSwap fee as a share of `poolOutput`, floored as `applyAlteraFeeBig`
 *  takes it. The router takes it once at the HBD point (AFFILIATE-HBD-1): off
 *  an HBD output exactly this; off an HBD input or the HBD between two hops a
 *  little less in output terms, so the swap pays at least what is shown. */
export function alteraFeeUnits(poolOutput: bigint, bps: number): bigint {
	if (bps <= 0 || poolOutput <= 0n) return 0n;
	return (poolOutput * BigInt(bps)) / 10000n;
}

export function swapFeeRows(p: SwapFeeRowsInput): FeeRow[] {
	const shown = Math.min(p.decimals, 8);
	const step = 10n ** BigInt(p.decimals - shown);
	/** Smallest units -> shown units, rounded up. */
	const q = (units: bigint | number): bigint => {
		const u = typeof units === 'bigint' ? units : BigInt(Math.max(0, Math.round(units)));
		return u <= 0n ? 0n : (u + step - 1n) / step;
	};
	const fmt = new Intl.NumberFormat(numberFormatLanguage, {
		useGrouping: true,
		minimumFractionDigits: shown,
		maximumFractionDigits: shown
	});
	// Zero is "0", not "0.00000000" (owner 17.12, a slip fee of nothing).
	const amount = (s: bigint) => (s === 0n ? '0' : fmt.format(Number(s) / 10 ** shown));
	const withUnit = (s: bigint) => `${amount(s)} ${p.unit}`;
	/** Shown units -> whole cents. */
	const cents = (s: bigint): number | null =>
		p.usdPerUnit > 0 ? Math.round((Number(s) / 10 ** shown) * p.usdPerUnit * 100) : null;
	const usdText = (c: number, s: bigint) =>
		c === 0 && s > 0n
			? '< $0.01'
			: new Intl.NumberFormat(numberFormatLanguage, {
					style: 'currency',
					currency: 'USD',
					minimumFractionDigits: 2,
					maximumFractionDigits: 2
				}).format(c / 100);

	const rows: FeeRow[] = [];
	let totalLow = 0n;
	let totalHigh = 0n;
	let centsLow: number | null = 0;
	let centsHigh: number | null = 0;
	let plusGas = false;
	const addCents = (lo: number | null, hi: number | null) => {
		centsLow = centsLow == null || lo == null ? null : centsLow + lo;
		centsHigh = centsHigh == null || hi == null ? null : centsHigh + hi;
	};
	/** A row of one amount, already in shown units. */
	const shownRow = (
		key: FeeRowKey,
		label: string,
		s: bigint,
		hint: string,
		extra: Pick<FeeRow, 'limit'> = {}
	) => {
		const c = cents(s);
		totalLow += s;
		totalHigh += s;
		addCents(c, c);
		rows.push({
			key,
			label,
			value: withUnit(s),
			usd: c == null || s === 0n ? null : `${usdText(c, s)}`,
			hint,
			...extra
		});
	};
	const single = (key: FeeRowKey, label: string, units: bigint, hint: string) =>
		shownRow(key, label, q(units), hint);

	const parity = slipFeeRuleInForce() === 'on';
	single(
		'protocol',
		'Protocol fee',
		p.protocol,
		"The network's fee: 0.08% of the output for each pool, which a pool can raise to 0.16%. Shown at the most it can be, and already taken out of the expected output above."
	);
	single(
		'slip',
		'Slip fee',
		p.slip,
		parity
			? 'The fee for how much of the pool your trade moves: it grows with the size of the trade. A pool charges this or its protocol fee, whichever is larger, so this is the part above the protocol fee. Already taken out of the expected output above.'
			: 'The fee for how much of the pool your trade moves, on top of the protocol fee: it grows with the size of the trade. Already taken out of the expected output above.'
	);

	const altera = alteraFeeUnits(p.poolOutput, p.alteraFeeBps);
	if (p.alteraFeeBps > 0) {
		single(
			'altera',
			`OsaSwap fee (${(p.alteraFeeBps / 100).toFixed(2)}%)`,
			altera,
			`OsaSwap's own fee for running the swap: ${(p.alteraFeeBps / 100).toFixed(2)}% of the swap, taken once, in HBD. Already taken out of the expected output above.`
		);
	} else {
		rows.push({
			key: 'altera',
			label: 'OsaSwap fee',
			value: 'Free',
			usd: null,
			hint: "OsaSwap's own fee for running the swap. Not charged on this swap."
		});
	}

	const n = p.network;
	// The limit is on what the chain takes; the bridge's proof fee is a fixed
	// amount beside it, so the row's own "at most" is the two together.
	const limitUnits = n?.limit ? n.limit + (n.kind === 'eth' ? n.proof : 0) : 0;
	const limited: Pick<FeeRow, 'limit'> = {};
	let limitNote = '';
	if (limitUnits > 0) {
		const s = q(limitUnits);
		const c = cents(s);
		const text = new Intl.NumberFormat(numberFormatLanguage, {
			maximumFractionDigits: shown
		}).format(Number(s) / 10 ** shown);
		limited.limit = `at most ${text} ${p.unit}${c == null ? '' : ` (≈ ${usdText(c, s)})`}`;
		limitNote =
			' If it would cost more than the limit when it is sent, the swap does not go through and your coins come back to you.';
	}
	if (n?.kind === 'eth') {
		const proof = q(n.proof);
		if (n.gas != null) {
			const gas = q(n.gas);
			shownRow(
				'network',
				'ETH network fee',
				proof + gas,
				`Paid on Ethereum for the payout: the bridge's ZK proof fee (${withUnit(proof)}) and the gas at today's price (${withUnit(gas)}), both taken out of what it sends. The gas is the bridge's expected cost and is not refunded.${limitNote}`,
				limited
			);
		} else {
			plusGas = true;
			const c = cents(proof);
			totalLow += proof;
			totalHigh += proof;
			addCents(c, c);
			rows.push({
				key: 'network',
				label: 'ETH network fee',
				value: `${withUnit(proof)} + gas`,
				usd: c == null ? null : `${usdText(c, proof)} + gas`,
				hint: `Paid on Ethereum for the payout: the bridge's ZK proof fee (${withUnit(proof)}) and the gas, priced when the bridge sends. Both come out of what it sends.${limitNote}`,
				...limited
			});
		}
	} else if (n?.kind === 'btc') {
		const lo = q(n.low);
		const hi = q(n.high);
		const cl = cents(lo);
		const ch = cents(hi);
		totalLow += lo;
		totalHigh += hi;
		addCents(cl, ch);
		rows.push({
			key: 'network',
			label: 'BTC network fee',
			value: lo === hi ? withUnit(lo) : `~${amount(lo)} - ${withUnit(hi)}`,
			usd:
				cl == null || ch == null
					? null
					: cl === ch
						? `${usdText(cl, lo)}`
						: `${usdText(cl, lo)} - ${usdText(ch, hi)}`,
			hint:
				"Bitcoin's miner fee for the payout, taken out of what is sent. A range because it depends on how many coins the bridge spends; the bridge sets it when it sends." +
				limitNote,
			...limited
		});
	}

	if (n?.kind === 'btc-pending') {
		rows.push({
			key: 'network',
			label: 'BTC network fee',
			value: '-',
			usd: null,
			hint:
				"Bitcoin's miner fee for the payout, taken out of what is sent. Its rate has not been read yet." +
				limitNote,
			...limited
		});
	}

	const gasNote = plusGas ? ' + gas' : n?.kind === 'btc-pending' ? ' + miner fee' : '';
	const cLow = centsLow as number | null;
	const cHigh = centsHigh as number | null;
	rows.push({
		key: 'total',
		label: 'Total fee',
		value:
			totalLow === totalHigh
				? `${withUnit(totalLow)}${gasNote}`
				: `~${amount(totalLow)} - ${withUnit(totalHigh)}${gasNote}`,
		usd:
			cLow == null || cHigh == null
				? null
				: cLow === cHigh
					? `${usdText(cLow, totalLow)}${gasNote}`
					: `${usdText(cLow, totalLow)} - ${usdText(cHigh, totalHigh)}`,
		hint: 'All the fees above, added up. Price impact is the rate the pool gives, not a fee, so it is not in it.'
	});
	return rows;
}
