/**
 * Tests for the transactions-page client-side filter logic.
 *
 * All fixtures are hand-built TxListItems matching the real shapes:
 *   - vsc items carry ledger[] entries (smallest-unit integer amounts)
 *     and/or ops[] payloads (Hive L1 ops use human-unit decimal strings)
 *   - btc-deposit items carry indexer events (satoshi string amounts)
 *
 * The clock is injected so time-range assertions are deterministic.
 */
import { describe, expect, it } from 'vitest';
import {
	EMPTY_FILTERS,
	activeFilterCount,
	applyClientFilters,
	customTokenOptions,
	isFiltering,
	itemAmountUsd,
	sortTxItems,
	toServerFilterVars,
	type TxFilters
} from './filters';
import type { TxListItem } from '$lib/stores/txStores';

const NOW = Date.parse('2026-06-10T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function iso(msAgo: number): string {
	// Backend emits bare ISO without Z; getTimestamp appends it.
	return new Date(NOW - msAgo).toISOString().replace(/\.\d{3}Z$/, '');
}

/** Minimal vsc TxListItem with one ledger entry. */
function vscTx(opts: {
	id: string;
	msAgo?: number;
	asset?: string;
	amount?: number; // smallest units
	from?: string;
	to?: string;
	type?: string;
	noLedger?: boolean;
	opType?: string;
	opData?: Record<string, unknown>;
}): TxListItem {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const tx: any = {
		id: opts.id,
		anchr_ts: iso(opts.msAgo ?? 0),
		first_seen: iso(opts.msAgo ?? 0),
		anchr_height: 1,
		status: 'CONFIRMED',
		isPending: false,
		ledger: opts.noLedger
			? []
			: [
					{
						asset: opts.asset ?? 'hive',
						amount: opts.amount ?? 1000,
						from: opts.from ?? 'hive:alice',
						to: opts.to ?? 'hive:bob',
						type: opts.type ?? 'transfer'
					}
				],
		ops: opts.opType ? [{ type: opts.opType, index: 0, data: opts.opData ?? {} }] : []
	};
	return { kind: 'vsc', tx };
}

function btcDeposit(opts: { id: string; msAgo?: number; sats?: string }): TxListItem {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const event: any = {
		indexer_tx_hash: opts.id,
		indexer_ts: iso(opts.msAgo ?? 0),
		indexer_block_height: 1,
		amount: opts.sats ?? '150000',
		recipient: 'hive:carol',
		sender: 'bc1qsomebtcaddress'
	};
	return { kind: 'btc-deposit', event };
}

function f(partial: Partial<TxFilters>): TxFilters {
	return { ...EMPTY_FILTERS, ...partial };
}

// ─── isFiltering / activeFilterCount ─────────────────────────────────────────

describe('isFiltering & activeFilterCount', () => {
	it('EMPTY_FILTERS is not filtering', () => {
		expect(isFiltering(EMPTY_FILTERS)).toBe(false);
		expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
	});

	it('each filter group counts once', () => {
		expect(activeFilterCount(f({ tokens: ['hive'] }))).toBe(1);
		expect(activeFilterCount(f({ amountMin: 1, amountMax: 5 }))).toBe(1); // min+max = one group
		expect(
			activeFilterCount(
				f({ tokens: ['hive'], timeRange: '7d', types: ['transfer'], address: 'bob' })
			)
		).toBe(4);
	});

	it('whitespace-only address is not filtering', () => {
		expect(isFiltering(f({ address: '   ' }))).toBe(false);
	});
});

// ─── token filter ────────────────────────────────────────────────────────────

describe('token filter', () => {
	const items = [
		vscTx({ id: 'a', asset: 'hive' }),
		vscTx({ id: 'b', asset: 'hbd' }),
		vscTx({ id: 'c', asset: 'hbd_savings' }),
		btcDeposit({ id: 'd' })
	];

	it('keeps only matching assets', () => {
		const out = applyClientFilters(items, f({ tokens: ['hive'] }), NOW);
		expect(
			out.map((i) =>
				i.kind === 'vsc' ? i.tx.id : i.kind === 'crosschain' ? i.row.key : i.event.indexer_tx_hash
			)
		).toEqual(['a']);
	});

	it('normalizes suffixed assets (hbd_savings matches hbd)', () => {
		const out = applyClientFilters(items, f({ tokens: ['hbd'] }), NOW);
		expect(out).toHaveLength(2); // b + c
	});

	it('btc filter catches indexer btc-deposit items', () => {
		const out = applyClientFilters(items, f({ tokens: ['btc'] }), NOW);
		expect(out).toHaveLength(1);
		expect(out[0].kind).toBe('btc-deposit');
	});

	it('multi-token keeps the union', () => {
		const out = applyClientFilters(items, f({ tokens: ['hive', 'btc'] }), NOW);
		expect(out).toHaveLength(2);
	});
});

// ─── time range ──────────────────────────────────────────────────────────────

describe('time range filter', () => {
	const items = [
		vscTx({ id: 'fresh', msAgo: 1 * HOUR }),
		vscTx({ id: 'days', msAgo: 3 * DAY }),
		vscTx({ id: 'weeks', msAgo: 20 * DAY }),
		vscTx({ id: 'old', msAgo: 90 * DAY })
	];

	it('24h keeps only the fresh tx', () => {
		const out = applyClientFilters(items, f({ timeRange: '24h' }), NOW);
		expect(out.map((i) => (i.kind === 'vsc' ? i.tx.id : ''))).toEqual(['fresh']);
	});

	it('7d keeps fresh + days', () => {
		const out = applyClientFilters(items, f({ timeRange: '7d' }), NOW);
		expect(out).toHaveLength(2);
	});

	it('30d keeps everything but old', () => {
		const out = applyClientFilters(items, f({ timeRange: '30d' }), NOW);
		expect(out).toHaveLength(3);
	});

	it('all keeps everything', () => {
		const out = applyClientFilters(items, f({ timeRange: 'all' }), NOW);
		expect(out).toHaveLength(4);
	});
});

// ─── amount range ────────────────────────────────────────────────────────────

describe('amount filter (human units per entry asset)', () => {
	const items = [
		vscTx({ id: 'small', asset: 'hive', amount: 500 }), // 0.5 HIVE
		vscTx({ id: 'mid', asset: 'hive', amount: 25_000 }), // 25 HIVE
		vscTx({ id: 'big', asset: 'hive', amount: 1_000_000 }), // 1000 HIVE
		btcDeposit({ id: 'btc', sats: '150000' }) // 0.0015 BTC
	];

	it('min only', () => {
		const out = applyClientFilters(items, f({ amountMin: 10 }), NOW);
		expect(out).toHaveLength(2); // mid + big
	});

	it('max only', () => {
		const out = applyClientFilters(items, f({ amountMax: 1 }), NOW);
		expect(out).toHaveLength(2); // small (0.5) + btc (0.0015)
	});

	it('min+max window', () => {
		const out = applyClientFilters(items, f({ amountMin: 1, amountMax: 100 }), NOW);
		expect(out).toHaveLength(1); // mid
	});

	it('decimal-string op amounts are treated as human units', () => {
		// Hive L1 withdraw op: amount "5.453" (human units, not smallest)
		const item = vscTx({
			id: 'l1',
			noLedger: true,
			opType: 'withdraw',
			opData: { from: 'hive:x', to: 'hive:x', asset: 'hbd', amount: '5.453' }
		});
		expect(applyClientFilters([item], f({ amountMin: 5, amountMax: 6 }), NOW)).toHaveLength(1);
		expect(applyClientFilters([item], f({ amountMin: 100 }), NOW)).toHaveLength(0);
	});
});

// ─── type filter ─────────────────────────────────────────────────────────────

describe('type filter', () => {
	const items = [
		vscTx({ id: 't1', type: 'transfer' }),
		vscTx({ id: 't2', type: 'deposit' }),
		vscTx({ id: 't3', noLedger: true, opType: 'call_contract', opData: { action: 'swap' } }),
		vscTx({ id: 't4', type: 'stake' })
	];

	it('single type', () => {
		const out = applyClientFilters(items, f({ types: ['deposit'] }), NOW);
		expect(out).toHaveLength(1);
	});

	it("'call' matches call_contract ops too", () => {
		const out = applyClientFilters(items, f({ types: ['call'] }), NOW);
		expect(out).toHaveLength(1);
		expect(out[0].kind === 'vsc' && out[0].tx.id).toBe('t3');
	});

	it('multiple types = union', () => {
		const out = applyClientFilters(items, f({ types: ['transfer', 'stake'] }), NOW);
		expect(out).toHaveLength(2);
	});

	it('btc deposits count as type=deposit', () => {
		const out = applyClientFilters([btcDeposit({ id: 'b1' })], f({ types: ['deposit'] }), NOW);
		expect(out).toHaveLength(1);
	});
});

// ─── address filter ──────────────────────────────────────────────────────────

describe('address filter', () => {
	const items = [
		vscTx({ id: 'a1', from: 'hive:alice', to: 'hive:bob' }),
		vscTx({ id: 'a2', from: 'hive:carol', to: 'did:pkh:eip155:1:0xAbC123' }),
		btcDeposit({ id: 'a3' }) // sender bc1qsomebtcaddress, recipient hive:carol
	];

	it('matches partial account names case-insensitively', () => {
		expect(applyClientFilters(items, f({ address: 'ALICE' }), NOW)).toHaveLength(1);
	});

	it('matches either side (from or to)', () => {
		const out = applyClientFilters(items, f({ address: 'carol' }), NOW);
		expect(out).toHaveLength(2); // a2 (from) + a3 (recipient)
	});

	it('matches EVM-style addresses', () => {
		expect(applyClientFilters(items, f({ address: '0xabc' }), NOW)).toHaveLength(1);
	});

	it('matches BTC sender addresses on deposit events', () => {
		expect(applyClientFilters(items, f({ address: 'bc1q' }), NOW)).toHaveLength(1);
	});
});

// ─── combined filters ────────────────────────────────────────────────────────

describe('combined filters (AND across groups)', () => {
	const items = [
		vscTx({ id: 'x1', asset: 'hive', amount: 50_000, type: 'transfer', msAgo: HOUR }),
		vscTx({ id: 'x2', asset: 'hive', amount: 50_000, type: 'transfer', msAgo: 40 * DAY }),
		vscTx({ id: 'x3', asset: 'hbd', amount: 50_000, type: 'transfer', msAgo: HOUR }),
		vscTx({ id: 'x4', asset: 'hive', amount: 100, type: 'transfer', msAgo: HOUR })
	];

	it('token AND time AND amount all must pass', () => {
		const out = applyClientFilters(
			items,
			f({ tokens: ['hive'], timeRange: '7d', amountMin: 10 }),
			NOW
		);
		expect(out).toHaveLength(1);
		expect(out[0].kind === 'vsc' && out[0].tx.id).toBe('x1');
	});

	it('no filters → identity (same reference)', () => {
		expect(applyClientFilters(items, EMPTY_FILTERS, NOW)).toBe(items);
	});
});

// ─── server-side variable mapping ────────────────────────────────────────────

describe('toServerFilterVars', () => {
	it('empty filters → no vars', () => {
		expect(toServerFilterVars(EMPTY_FILTERS)).toEqual({});
	});

	it("expands 'call' to wire-level op names", () => {
		expect(toServerFilterVars(f({ types: ['call', 'transfer'] })).byType).toEqual([
			'call',
			'call_contract',
			'transfer'
		]);
	});

	it('passes full account ids through byLedgerToFrom', () => {
		expect(toServerFilterVars(f({ address: 'hive:alice' })).byLedgerToFrom).toBe('hive:alice');
	});

	it('does NOT pass partial text to byLedgerToFrom (exact-match would starve results)', () => {
		expect(toServerFilterVars(f({ address: 'alice' })).byLedgerToFrom).toBeUndefined();
	});
});

// ─── sorting ─────────────────────────────────────────────────────────────────

const PRICES = { hive: 0.25, hbd: 1, btc: 100_000 };

describe('itemAmountUsd', () => {
	it('uses the LARGEST entry, not the sum (swap ledgers repeat value across hops)', () => {
		// Swap-shaped tx: in-leg 5 HBD, fee 0.02 HBD, out-leg 20 HIVE ($5).
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const tx: any = {
			id: 'swap',
			anchr_ts: iso(0),
			first_seen: iso(0),
			status: 'CONFIRMED',
			isPending: false,
			ledger: [
				{ asset: 'hbd', amount: 5000, from: 'hive:a', to: 'contract:pool', type: 'transfer' },
				{ asset: 'hbd', amount: 20, from: 'contract:pool', to: 'pendulum:nodes', type: 'transfer' },
				{ asset: 'hive', amount: 20_000, from: 'contract:pool', to: 'hive:a', type: 'transfer' }
			],
			ops: []
		};
		// max(5*1, 0.02*1, 20*0.25) = 5 — NOT 10.02
		expect(itemAmountUsd({ kind: 'vsc', tx }, PRICES)).toBeCloseTo(5);
	});

	it('prices btc-deposit events in BTC', () => {
		// 150,000 sats = 0.0015 BTC × $100k = $150
		expect(itemAmountUsd(btcDeposit({ id: 'b', sats: '150000' }), PRICES)).toBeCloseTo(150);
	});
});

describe('sortTxItems', () => {
	const items = [
		vscTx({ id: 'old-small', msAgo: 3 * DAY, asset: 'hive', amount: 4_000 }), // $1
		vscTx({ id: 'new-big', msAgo: 1 * HOUR, asset: 'hbd', amount: 50_000 }), // $50
		btcDeposit({ id: 'mid-btc', msAgo: 1 * DAY, sats: '10000' }) // $10
	];
	const ids = (out: ReturnType<typeof sortTxItems>) =>
		out.map((i) =>
			i.kind === 'vsc' ? i.tx.id : i.kind === 'crosschain' ? i.row.key : i.event.indexer_tx_hash
		);

	it('date desc = newest first', () => {
		expect(ids(sortTxItems(items, 'date', 'desc', PRICES))).toEqual([
			'new-big',
			'mid-btc',
			'old-small'
		]);
	});

	it('date asc = oldest first', () => {
		expect(ids(sortTxItems(items, 'date', 'asc', PRICES))).toEqual([
			'old-small',
			'mid-btc',
			'new-big'
		]);
	});

	it('amount desc = biggest USD first, across assets', () => {
		expect(ids(sortTxItems(items, 'amount', 'desc', PRICES))).toEqual([
			'new-big',
			'mid-btc',
			'old-small'
		]);
	});

	it('amount asc = smallest USD first', () => {
		expect(ids(sortTxItems(items, 'amount', 'asc', PRICES))).toEqual([
			'old-small',
			'mid-btc',
			'new-big'
		]);
	});

	it('does not mutate the input array', () => {
		const before = [...items];
		sortTxItems(items, 'amount', 'asc', PRICES);
		expect(items).toEqual(before);
	});
});

describe('EVM deposits (indexer rows) in the filters', () => {
	const evm = (asset: 'eth' | 'usdc', amount: string): TxListItem => ({
		kind: 'evm-deposit',
		event: {
			indexer_ts: '2026-11-21T02:40:00',
			indexer_contract_id: 'vsc1BqoXD32CWWx9UBfh18TnN7Es85RBut2Uhr',
			indexer_tx_hash: 'bafy' + asset,
			indexer_block_height: 1,
			amount,
			recipient: 'hive:lordbutterfly',
			sender: '0x00000000000000000000000000000000000000a1',
			asset,
			l1_block: 1,
			l1_tx_index: 0
		}
	});
	const items = [evm('usdc', '99850000'), evm('eth', '940000000000000')];

	it('the USDC and ETH chips keep their own deposits', () => {
		const usdc = applyClientFilters(items, { ...EMPTY_FILTERS, tokens: ['usdc'] });
		expect(usdc.map((i) => (i.kind === 'evm-deposit' ? i.event.asset : ''))).toEqual(['usdc']);
		const eth = applyClientFilters(items, { ...EMPTY_FILTERS, tokens: ['eth'] });
		expect(eth.map((i) => (i.kind === 'evm-deposit' ? i.event.asset : ''))).toEqual(['eth']);
	});

	it('the deposit type and the sender address match them', () => {
		expect(applyClientFilters(items, { ...EMPTY_FILTERS, types: ['deposit'] })).toHaveLength(2);
		expect(
			applyClientFilters(items, {
				...EMPTY_FILTERS,
				address: '0x00000000000000000000000000000000000000a1'
			})
		).toHaveLength(2);
	});
});

// ─── Custom tokens ───────────────────────────────────────────────────────────

describe('custom token filter (by contract)', () => {
	// The real mainnet ids: two of them share the symbol LASSECASH, which is
	// the whole reason the filter is keyed by contract.
	const DIY = 'vsc1BZ2MxAyWQH6ookn11xzVzbugBGjbkTUYgT';
	const LASSE_A = 'vsc1Bq7L9VhLbN6eJdCD8My9jmjAdpxADJLEGR';
	const LASSE_B = 'vsc1BUDsVccMPGycTmpc98WsQYSKyTBsZqFq4h';

	/** A token transfer as it really arrives: a contract call, with no `asset`
	 *  anywhere on it and the amount inside a JSON payload. */
	function tokenTransfer(id: string, contract: string): TxListItem {
		return vscTx({
			id,
			noLedger: true,
			opType: 'call',
			opData: {
				contract_id: contract,
				action: 'transfer',
				payload: JSON.stringify({ to: 'hive:bob', amount: '500' })
			}
		});
	}

	const diy = tokenTransfer('diy', DIY);
	const lasseA = tokenTransfer('lasse-a', LASSE_A);
	const lasseB = tokenTransfer('lasse-b', LASSE_B);
	const hive = vscTx({ id: 'hive', asset: 'hive' });
	const items = [diy, lasseA, lasseB, hive];

	it('keeps the calls addressed to the chosen contract', () => {
		const out = applyClientFilters(items, f({ tokens: [DIY] }), NOW);
		expect(out.map((i) => (i.kind === 'vsc' ? i.tx.id : ''))).toEqual(['diy']);
	});

	it('tells apart two contracts that share a symbol', () => {
		const out = applyClientFilters(items, f({ tokens: [LASSE_B] }), NOW);
		expect(out.map((i) => (i.kind === 'vsc' ? i.tx.id : ''))).toEqual(['lasse-b']);
	});

	it('reads a base asset and a token together as OR, like any two chips', () => {
		const out = applyClientFilters(items, f({ tokens: ['hive', DIY] }), NOW);
		expect(out.map((i) => (i.kind === 'vsc' ? i.tx.id : ''))).toEqual(['diy', 'hive']);
	});

	it('leaves HIVE transfers out when only a token is chosen', () => {
		expect(applyClientFilters([hive], f({ tokens: [DIY] }), NOW)).toEqual([]);
	});

	it('does not match a call on another contract that happens to be listed', () => {
		// A call to some other contract must not pass just because A token
		// filter is on: the contract has to be the one asked for.
		const other = tokenTransfer('other', 'vsc1BsomethingElseEntirely0000000000000');
		expect(applyClientFilters([other], f({ tokens: [DIY] }), NOW)).toEqual([]);
	});
});

describe('customTokenOptions', () => {
	const registry = [
		{ contractId: 'vsc1BZ2MxAyWQH6ookn11xzVzbugBGjbkTUYgT', label: 'DIY' },
		{ contractId: 'vsc1Bq7L9VhLbN6eJdCD8My9jmjAdpxADJLEGR', label: 'LASSECASH' },
		{ contractId: 'vsc1BUDsVccMPGycTmpc98WsQYSKyTBsZqFq4h', label: 'LASSECASH' }
	];

	it('keys a chip by contract and labels it by symbol', () => {
		const [diy] = customTokenOptions(registry);
		expect(diy).toEqual({
			value: 'vsc1BZ2MxAyWQH6ookn11xzVzbugBGjbkTUYgT',
			label: 'DIY'
		});
	});

	it('puts the contract in the label when a symbol is not unique', () => {
		const labels = customTokenOptions(registry).map((o) => o.label);
		expect(labels[0]).toBe('DIY');
		// Both LASSECASH chips carry something that tells them apart.
		expect(labels[1]).not.toBe(labels[2]);
		expect(labels[1]).toContain('LASSECASH');
		expect(labels[2]).toContain('LASSECASH');
	});

	it('answers an empty registry with no chips', () => {
		expect(customTokenOptions([])).toEqual([]);
	});
});

// ─── contract-call payloads (ETH / USDC / BTC live only in there) ────────────

describe('assets named inside a contract call payload', () => {
	// Real mainnet shapes, copied from tibfox's history on 2026-12-27 — the
	// account whose ETH chip matched nothing while it held ETH and had both
	// swaps and a received transfer.
	const BRIDGE = 'vsc1BqoXD32CWWx9UBfh18TnN7Es85RBut2Uhr';
	const ROUTER = 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45';
	const BTC_MAPPING = 'vsc1BdrQ6EtbQ64rq2PkPd21x4MaLnVRcJj85d';

	function call(id: string, data: Record<string, unknown>): TxListItem {
		return vscTx({ id, noLedger: true, opType: 'call', opData: data });
	}

	const ethReceived = call('eth-in', {
		contract_id: BRIDGE,
		action: 'transfer',
		payload: JSON.stringify({ amount: '3880238000000000', to: 'hive:tibfox', asset: 'eth' })
	});
	const ethAllowance = call('eth-allow', {
		contract_id: BRIDGE,
		action: 'increaseAllowance',
		payload: JSON.stringify({
			spender: `contract:${ROUTER}`,
			amount: '2038309000000000',
			asset: 'eth'
		})
	});
	const ethPoolDeposit = call('eth-lp', {
		contract_id: ROUTER,
		action: 'execute',
		payload: JSON.stringify({
			type: 'deposit',
			version: '1.0.0',
			asset0: 'eth',
			asset1: 'hbd',
			amount0: '2038309000000000',
			amount1: '3489',
			recipient: 'hive:tibfox'
		})
	});
	const usdcSwap = call('usdc-swap', {
		contract_id: ROUTER,
		action: 'execute',
		payload: JSON.stringify({
			type: 'swap',
			asset_in: 'USDC',
			asset_out: 'HBD',
			amount_in: '400000',
			min_amount_out: '559',
			recipient: 'hive:tibfox'
		})
	});
	const ethWithdrawal = call('eth-out', {
		contract_id: BRIDGE,
		action: 'unmapETH',
		// unmapETH names no asset at all: the action IS the asset.
		payload: JSON.stringify({ amount: '1000000000000000', to: '0xabc' })
	});
	const btcSend = call('btc-out', {
		contract_id: BTC_MAPPING,
		action: 'transfer',
		payload: JSON.stringify({ amount: '30000', to: 'hive:bob' })
	});
	const hiveTx = vscTx({ id: 'hive', asset: 'hive' });

	const items = [
		ethReceived,
		ethAllowance,
		ethPoolDeposit,
		usdcSwap,
		ethWithdrawal,
		btcSend,
		hiveTx
	];
	const ids = (out: TxListItem[]) => out.map((i) => (i.kind === 'vsc' ? i.tx.id : ''));

	it('ETH matches every call that moves ETH, and nothing else', () => {
		expect(ids(applyClientFilters(items, f({ tokens: ['eth'] }), NOW))).toEqual([
			'eth-in',
			'eth-allow',
			'eth-lp',
			'eth-out'
		]);
	});

	it('USDC matches the swap that paid USDC in', () => {
		expect(ids(applyClientFilters(items, f({ tokens: ['usdc'] }), NOW))).toEqual(['usdc-swap']);
	});

	it('the other side of a swap or a pool deposit matches too', () => {
		expect(ids(applyClientFilters(items, f({ tokens: ['hbd'] }), NOW))).toEqual([
			'eth-lp',
			'usdc-swap'
		]);
	});

	it('BTC matches a mapping-contract call, which names no asset', () => {
		expect(ids(applyClientFilters(items, f({ tokens: ['btc'] }), NOW))).toEqual(['btc-out']);
	});

	it('an unmapETH is not read as BTC, nor a BTC send as ETH', () => {
		expect(ids(applyClientFilters([ethWithdrawal], f({ tokens: ['btc'] }), NOW))).toEqual([]);
		expect(ids(applyClientFilters([btcSend], f({ tokens: ['eth'] }), NOW))).toEqual([]);
	});

	it('the amount filter reads wei and USDC places', () => {
		// 0.00388 ETH: inside a 0.001–0.01 window, outside a 1+ one.
		expect(ids(applyClientFilters([ethReceived], f({ amountMin: 0.001, amountMax: 0.01 }), NOW))) //
			.toEqual(['eth-in']);
		expect(ids(applyClientFilters([ethReceived], f({ amountMin: 1 }), NOW))).toEqual([]);
		// 0.40 USDC.
		expect(ids(applyClientFilters([usdcSwap], f({ amountMin: 0.3, amountMax: 0.5 }), NOW))).toEqual(
			['usdc-swap']
		);
	});

	it('the address filter sees the payload parties', () => {
		expect(ids(applyClientFilters(items, f({ address: 'tibfox' }), NOW))).toEqual([
			'eth-in',
			'eth-lp',
			'usdc-swap'
		]);
		expect(ids(applyClientFilters(items, f({ address: '0xabc' }), NOW))).toEqual(['eth-out']);
	});

	it('reads a call wrapped a second time under data.json', () => {
		const wrapped = call('wrapped', {
			json: JSON.stringify({
				contract_id: BRIDGE,
				action: 'transfer',
				payload: JSON.stringify({ amount: '1000', to: 'hive:bob', asset: 'usdc' })
			})
		});
		expect(ids(applyClientFilters([wrapped], f({ tokens: ['usdc'] }), NOW))).toEqual(['wrapped']);
	});

	it('survives a payload that is not JSON', () => {
		const junk = call('junk', { contract_id: BRIDGE, action: 'transfer', payload: 'not json {' });
		expect(ids(applyClientFilters([junk, hiveTx], f({ tokens: ['hive'] }), NOW))).toEqual(['hive']);
	});
});
