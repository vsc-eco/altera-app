/**
 * Pins the swap-amount display contract that fixes the "same confirmed tx,
 * different numbers minutes apart" bug:
 *
 *   - A new-router swap normalises amount1 to min_amount_out (the slippage
 *     FLOOR) — so the consumer must NOT show amount1 as the received amount; it
 *     waits for the indexer's settled value.
 *   - isAwaitingSettledAmount marks exactly the window where the floor would
 *     otherwise leak into the UI (confirmed new-router swap, no indexer value
 *     yet) — and is false for old-pool swaps, pending swaps, and once settled.
 */
import { describe, expect, it } from 'vitest';
import {
	classifyContractOp,
	isAwaitingSettledAmount,
	isBridgeMapOp,
	bridgeCreditFor,
	swapEventHashCandidates
} from './swapDisplay';

describe('classifyContractOp — swap normalisation', () => {
	it('new-router swap: amount1 is min_amount_out (the floor, NOT the settled output)', () => {
		const { opKind, swapPayload } = classifyContractOp(
			{
				type: 'swap',
				asset_in: 'HBD',
				asset_out: 'HIVE',
				amount_in: 5320,
				min_amount_out: 99797 // the floor — real fill was 100311
			},
			'execute',
			0
		);
		expect(opKind).toBe('generic');
		expect(swapPayload).not.toBeNull();
		expect(swapPayload?.isNewRouter).toBe(true);
		expect(swapPayload?.asset0).toBe('hbd');
		expect(swapPayload?.amount0).toBe('5320');
		expect(swapPayload?.asset1).toBe('hive');
		// amount1 is the FLOOR — the consumer must not display it for a confirmed swap.
		expect(swapPayload?.amount1).toBe('99797');
	});

	it('new-router swap missing min_amount_out → floor defaults to "0"', () => {
		const { swapPayload } = classifyContractOp(
			{ type: 'swap', asset_in: 'HBD', asset_out: 'HIVE', amount_in: 5320 },
			'execute',
			0
		);
		expect(swapPayload?.isNewRouter).toBe(true);
		expect(swapPayload?.amount1).toBe('0');
	});

	it('old-pool swap: amount1 is the settled value (isNewRouter false, no indexer needed)', () => {
		const { swapPayload } = classifyContractOp(
			{ asset0: 'hbd', amount0: '5320', asset1: 'hive', amount1: '100311' },
			'execute',
			0
		);
		expect(swapPayload?.isNewRouter).toBe(false);
		expect(swapPayload?.amount1).toBe('100311');
	});

	it('add-liquidity (deposit + ≥2 intents) is not a swap', () => {
		const { opKind, swapPayload } = classifyContractOp(
			{ type: 'deposit', asset0: 'hive', amount0: '1', asset1: 'hbd', amount1: '2' },
			'execute',
			2
		);
		expect(opKind).toBe('add-liquidity');
		expect(swapPayload).toBeNull();
	});

	it('router deposit with a mapped side (one intent) is add-liquidity, not a swap', () => {
		// herman-german's HBD:LASSECASH deposit, mainnet tx 534b071e…, 2026-10-16.
		// Only the HBD side has a transfer.allow intent; LASSECASH is pulled via
		// the increaseAllowance op ahead of it. Was shown as "0.038 HBD → UNK" SWAP.
		const { opKind, swapPayload } = classifyContractOp(
			{
				type: 'deposit',
				version: '1.0.0',
				asset0: 'hbd',
				asset1: 'lassecash',
				amount0: '38',
				amount1: '10369516606',
				recipient: 'hive:herman-german'
			},
			'execute',
			1
		);
		expect(opKind).toBe('add-liquidity');
		expect(swapPayload).toBeNull();
	});

	it('router deposit with BTC (one intent) is add-liquidity', () => {
		const { opKind } = classifyContractOp(
			{
				type: 'deposit',
				version: '1.0.0',
				asset0: 'btc',
				amount0: '1000',
				asset1: 'hbd',
				amount1: '650'
			},
			'execute',
			1
		);
		expect(opKind).toBe('add-liquidity');
	});

	it('unversioned legacy-pool deposit with ≤1 intent is still a settled swap', () => {
		const { opKind, swapPayload } = classifyContractOp(
			{ type: 'deposit', asset0: 'hbd', amount0: '5320', asset1: 'hive', amount1: '100311' },
			'execute',
			1
		);
		expect(opKind).toBe('generic');
		expect(swapPayload?.isNewRouter).toBe(false);
	});

	it('remove-liquidity (withdrawal + lp_amount) is not a swap', () => {
		const { opKind, swapPayload } = classifyContractOp(
			{ type: 'withdrawal', lp_amount: '42' },
			'execute',
			0
		);
		expect(opKind).toBe('remove-liquidity');
		expect(swapPayload).toBeNull();
	});

	it('non-execute action or unparsable payload → generic, no swap', () => {
		expect(classifyContractOp({ type: 'swap' }, 'register', 0)).toEqual({
			opKind: 'generic',
			swapPayload: null
		});
		expect(classifyContractOp(null, 'execute', 0)).toEqual({
			opKind: 'generic',
			swapPayload: null
		});
	});
});

describe('swapEventHashCandidates — bare hash + op-index-suffixed key', () => {
	it('returns both the bare hash and `<hash>-<opIndex>`', () => {
		// Standalone swap (op 0): the indexer stores the bare hash.
		expect(swapEventHashCandidates('0d9538', 0)).toEqual(['0d9538', '0d9538-0']);
		// Bundled swap (op 1, e.g. deposit+swap): indexer suffixes with -1.
		expect(swapEventHashCandidates('666309', 1)).toEqual(['666309', '666309-1']);
	});
});

describe('isAwaitingSettledAmount — when the floor must be hidden', () => {
	const base = {
		isSwap: true,
		isNewRouter: true,
		isPending: false,
		hasIndexerAmount: false,
		isFailed: false
	};

	it('confirmed new-router swap with no indexer value yet → awaiting (hide floor)', () => {
		expect(isAwaitingSettledAmount(base)).toBe(true);
	});

	it('failed swap → not awaiting (it will never settle; show the failed status, not dots)', () => {
		expect(isAwaitingSettledAmount({ ...base, isFailed: true })).toBe(false);
	});

	it('once the settled amount arrives → not awaiting', () => {
		expect(isAwaitingSettledAmount({ ...base, hasIndexerAmount: true })).toBe(false);
	});

	it('pending swap → not awaiting (min-out is a legitimate expected-minimum here)', () => {
		expect(isAwaitingSettledAmount({ ...base, isPending: true })).toBe(false);
	});

	it('old-pool swap → not awaiting (settled amount is already in the payload)', () => {
		expect(isAwaitingSettledAmount({ ...base, isNewRouter: false })).toBe(false);
	});

	it('non-swap contract call → not awaiting', () => {
		expect(isAwaitingSettledAmount({ ...base, isSwap: false })).toBe(false);
	});
});

describe('isBridgeMapOp', () => {
	const BRIDGE = 'vsc1BqoXD32CWWx9UBfh18TnN7Es85RBut2Uhr';

	it('matches the EVM bridge map', () => {
		expect(isBridgeMapOp('map', BRIDGE, BRIDGE)).toBe(true);
	});

	it('ignores map on another contract, and other actions on the bridge', () => {
		expect(isBridgeMapOp('map', 'vsc1Bother', BRIDGE)).toBe(false);
		expect(isBridgeMapOp('execute', BRIDGE, BRIDGE)).toBe(false);
		expect(isBridgeMapOp(undefined, BRIDGE, BRIDGE)).toBe(false);
	});

	it('is off when the bridge is not configured for this network', () => {
		// EVM_BRIDGE_CONTRACT_ID is '' where the bridge is not deployed; an op
		// with no contract_id must not match it.
		expect(isBridgeMapOp('map', undefined, '')).toBe(false);
		expect(isBridgeMapOp('map', '', '')).toBe(false);
	});
});

describe('bridgeCreditFor', () => {
	const DID = 'hive:tibfox';
	// The real mainnet map tx: a pool fee leg, the pool debit, and the credit.
	const LEDGER = [
		{ amount: -18, asset: 'hbd', to: 'contract:vsc1BfKKwFx6uHWMyiaXyjcT8cvMRRfXTvXd6z' },
		{ amount: 18, asset: 'hbd', to: 'pendulum:nodes' },
		{ amount: -2073, asset: 'hbd', to: 'contract:vsc1BfKKwFx6uHWMyiaXyjcT8cvMRRfXTvXd6z' },
		{ amount: 2073, asset: 'hbd', to: DID }
	];

	it('finds what the transaction credited this account', () => {
		expect(bridgeCreditFor(LEDGER, DID)).toEqual({ amount: 2073, asset: 'hbd' });
	});

	it('ignores the pool fee and every leg addressed elsewhere', () => {
		expect(bridgeCreditFor(LEDGER, 'hive:someone-else')).toBeNull();
	});

	it('ignores debits', () => {
		expect(bridgeCreditFor([{ amount: -500, asset: 'hbd', to: DID }], DID)).toBeNull();
	});

	it('takes the largest credit rather than summing them', () => {
		const two = [
			{ amount: 100, asset: 'hbd', to: DID },
			{ amount: 900, asset: 'hbd', to: DID }
		];
		expect(bridgeCreditFor(two, DID)).toEqual({ amount: 900, asset: 'hbd' });
	});

	it('is null without a ledger or without an account to match', () => {
		expect(bridgeCreditFor(null, DID)).toBeNull();
		expect(bridgeCreditFor(LEDGER, undefined)).toBeNull();
		expect(bridgeCreditFor([null, undefined], DID)).toBeNull();
	});
});
