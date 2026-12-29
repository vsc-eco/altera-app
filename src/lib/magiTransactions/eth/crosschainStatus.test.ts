/**
 * The fixture is a real mainnet deposit, captured 2026-12-28:
 * Ethereum `0xe580b0dd…` — 4 USDC swapped to 96.360 HIVE for
 * `hive:hivefourfold` — with its receipt straight from the node
 * (`crosschainStatus.fixture.json`), its bridge `map` transaction, and that
 * map's real output DAGs.
 */
import { describe, expect, it } from 'vitest';
import receipt from './crosschainStatus.fixture.json';
import {
	DEPOSIT_TOPIC,
	STATE_LABELS,
	decodeDepositLog,
	depositLogPosition,
	deriveState,
	isFinalState,
	logsForDeposit,
	mapPayload,
	matchMap,
	parseBridgeLog,
	parseRecipient,
	payoutOf,
	readBridgeLogs,
	toNumber,
	type EthLog,
	type MapTxLike
} from './crosschainStatus';

const BRIDGE = 'vsc1BqoXD32CWWx9UBfh18TnN7Es85RBut2Uhr';
const DEPOSIT_LOG = receipt.logs[1] as EthLog;
const ETH_BLOCK = 26729290;
const ETH_TX_INDEX = 105;

/** The map the bridge wrote for the fixture deposit, as the node serves it. */
const MAP_TX: MapTxLike = {
	id: 'bafyreidzloiuu5zdjio3guyfhl4aia3xds5nqncxnluv6lvgewa5sng7ou',
	status: 'CONFIRMED',
	anchr_height: 112921470,
	anchr_ts: '2026-12-28T14:39:54',
	ops: [
		{
			data: {
				action: 'map',
				contract_id: BRIDGE,
				payload: JSON.stringify({
					tx_data: {
						block_height: ETH_BLOCK,
						deposit_type: 'contract',
						log_index: 1,
						tx_index: ETH_TX_INDEX
					}
				})
			}
		}
	],
	ledger_actions: [
		{
			id: 'bafyreidzloiuu5zdjio3guyfhl4aia3xds5nqncxnluv6lvgewa5sng7ou:6',
			status: 'complete',
			type: 'withdraw',
			asset: 'hive',
			amount: 96360,
			to: 'hive:hivefourfold'
		}
	],
	output: [{ id: 'bafyreiejbcggeyvuly4bfds43yqtyspoflrv5krzhrztabks6szghifnqi', index: 0 }]
};

describe('decodeDepositLog', () => {
	it('reads sender, token, amount and the instruction off the real log', () => {
		const decoded = decodeDepositLog(DEPOSIT_LOG);
		expect(decoded).not.toBeNull();
		expect(decoded!.sender).toBe('0x65a8c56ecd09b3e6edfce3e15b8f1e23e373f182');
		// USDC on Ethereum.
		expect(decoded!.token).toBe('0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48');
		expect(decoded!.amount).toBe(4000000n);
		expect(decoded!.recipient).toBe(
			'swap_to=hive:hivefourfold&asset_out=hive&min_amount_out=93928&destination_chain=HIVE&beneficiary=hive:altera.app&ref_bps=25'
		);
	});

	it('ignores a log that is not a Deposit', () => {
		// The first log of the same receipt is USDC's own Transfer.
		expect(decodeDepositLog(receipt.logs[0] as EthLog)).toBeNull();
		expect(decodeDepositLog(null)).toBeNull();
		expect(decodeDepositLog({ address: '0x', topics: [DEPOSIT_TOPIC], data: '0xzz' })).toBeNull();
	});

	it('reads an ETH deposit as the zero token', () => {
		const log: EthLog = {
			address: '0x1fe57160edd735ac8c8255db70ebf6af3a5b88af',
			topics: [
				DEPOSIT_TOPIC,
				'0x00000000000000000000000065a8c56ecd09b3e6edfce3e15b8f1e23e373f182',
				'0x0000000000000000000000000000000000000000000000000000000000000000'
			],
			// abi.encode(uint256 1 ether, string "hive:tibfox")
			data:
				'0x0000000000000000000000000000000000000000000000000de0b6b3a7640000' +
				'0000000000000000000000000000000000000000000000000000000000000040' +
				'000000000000000000000000000000000000000000000000000000000000000b' +
				'686976653a7469626666786f000000000000000000000000000000000000000000'.slice(0, 64)
		};
		const decoded = decodeDepositLog(log);
		expect(decoded!.token).toBe('0x0000000000000000000000000000000000000000');
		expect(decoded!.amount).toBe(1000000000000000000n);
	});
});

describe('parseRecipient', () => {
	it('reads the fixture swap instruction', () => {
		const parsed = parseRecipient(decodeDepositLog(DEPOSIT_LOG)!.recipient);
		expect(parsed.kind).toBe('swap');
		expect(parsed.receiver).toBe('hive:hivefourfold');
		expect(parsed.assetOut).toBe('hive');
		expect(parsed.minOut).toBe(93928n);
		expect(parsed.destChain).toBe('HIVE');
		expect(parsed.beneficiary).toBe('hive:altera.app');
		expect(parsed.refBps).toBe(25);
	});

	it('reads a bare account as a plain credit', () => {
		expect(parseRecipient('hive:tibfox')).toMatchObject({
			kind: 'credit',
			receiver: 'hive:tibfox'
		});
		expect(parseRecipient('did:pkh:eip155:1:0xAbC')).toMatchObject({
			kind: 'credit',
			receiver: 'did:pkh:eip155:1:0xAbC'
		});
	});

	it('reads deposit_to as a credit and to_reserve as the operator topping up gas', () => {
		expect(parseRecipient('deposit_to=hive:tibfox')).toMatchObject({
			kind: 'credit',
			receiver: 'hive:tibfox'
		});
		// Not a user transaction: the caller drops these rather than list them.
		expect(parseRecipient('to_reserve=1&deposit_to=hive:ops').kind).toBe('reserve');
	});

	it('survives an empty or malformed instruction', () => {
		expect(parseRecipient('')).toMatchObject({ kind: 'credit', receiver: '' });
		expect(parseRecipient('&&=x&swap_to=')).toMatchObject({ receiver: '' });
		expect(parseRecipient('swap_to=hive:x&min_amount_out=notanumber').minOut).toBeUndefined();
	});
});

describe('depositLogPosition', () => {
	it('gives the position INSIDE the receipt, not the block-wide logIndex', () => {
		// The trap this whole feature turns on: the bridge recorded log_index 1,
		// the log's own logIndex is 148 (0x94).
		expect(toNumber(DEPOSIT_LOG.logIndex)).toBe(148);
		expect(depositLogPosition(receipt, DEPOSIT_LOG)).toBe(1);
	});

	it('is -1 for a log the receipt does not hold', () => {
		expect(depositLogPosition(receipt, { address: '0x1', topics: [], data: '0x' })).toBe(-1);
		expect(depositLogPosition(null, DEPOSIT_LOG)).toBe(-1);
	});
});

describe('matchMap', () => {
	const coords = { blockNumber: ETH_BLOCK, txIndex: ETH_TX_INDEX, logPos: 1 };

	it('matches the real map on block, tx index and log position', () => {
		expect(matchMap(MAP_TX, coords)).toBe(true);
	});

	it('reads the payload whether it arrives as a JSON string or an object', () => {
		expect(mapPayload(MAP_TX)).toMatchObject({ tx_data: { block_height: ETH_BLOCK } });
		const asObject: MapTxLike = {
			...MAP_TX,
			ops: [{ data: { action: 'map', payload: { tx_data: { block_height: 1, tx_index: 2 } } } }]
		};
		expect(mapPayload(asObject)).toMatchObject({ tx_data: { block_height: 1 } });
	});

	it('IGNORES a FAILED map carrying the same coordinates', () => {
		// The bridge retries a deposit it has already processed; the retry fails
		// with "deposit already processed". Taking one as the answer would show a
		// deposit as credited that was never credited.
		expect(matchMap({ ...MAP_TX, id: 'bafyreigwz…', status: 'FAILED' }, coords)).toBe(false);
		expect(matchMap({ ...MAP_TX, status: null }, coords)).toBe(false);
	});

	it('does not match another deposit in the same block', () => {
		expect(matchMap(MAP_TX, { ...coords, txIndex: 376 })).toBe(false);
		expect(matchMap(MAP_TX, { ...coords, logPos: 0 })).toBe(false);
		expect(matchMap(MAP_TX, { ...coords, blockNumber: 26728254 })).toBe(false);
	});

	it('matches on block and index alone when there is no log (a vault deposit)', () => {
		const noLog: MapTxLike = {
			...MAP_TX,
			ops: [
				{
					data: {
						action: 'map',
						payload: JSON.stringify({
							tx_data: { block_height: ETH_BLOCK, tx_index: ETH_TX_INDEX, deposit_type: 'vault' }
						})
					}
				}
			]
		};
		expect(matchMap(noLog, { blockNumber: ETH_BLOCK, txIndex: ETH_TX_INDEX, logPos: null })).toBe(
			true
		);
	});

	it('is false for anything that is not a map call', () => {
		expect(
			matchMap({ ...MAP_TX, ops: [{ data: { action: 'sendHome', payload: '{}' } }] }, coords)
		).toBe(false);
		expect(matchMap(null, coords)).toBe(false);
	});
});

describe('readBridgeLogs', () => {
	// getDagByCID serves a JSON STRING, and a block's output holds one entry per
	// contract that ran in it.
	const bridgeDag = JSON.stringify({
		__t: 'vsc-output',
		contract_id: BRIDGE,
		inputs: [MAP_TX.id],
		results: [
			{ logs: ['map|t=hive:tibfox|f=0x65a8|a=4000000|as=usdc|bn=26729290|ti=105'], ok: true }
		]
	});

	it('reads the bridge entry by contract id, from a string or an object', () => {
		expect(readBridgeLogs(bridgeDag, MAP_TX.id, BRIDGE)).toEqual([
			'map|t=hive:tibfox|f=0x65a8|a=4000000|as=usdc|bn=26729290|ti=105'
		]);
		expect(readBridgeLogs(JSON.parse(bridgeDag), MAP_TX.id, BRIDGE)).toHaveLength(1);
	});

	it('lines results up with inputs, not with the order it was asked in', () => {
		const dag = {
			contract_id: BRIDGE,
			inputs: ['bafyOther', MAP_TX.id],
			results: [{ logs: ['map|t=hive:someoneelse'] }, { logs: ['map|t=hive:tibfox'] }]
		};
		expect(readBridgeLogs(dag, MAP_TX.id, BRIDGE)).toEqual(['map|t=hive:tibfox']);
	});

	it('is empty for another contract, or for a swap the bridge logged nothing for', () => {
		// The real fixture: a swap-routed deposit writes NO bridge log at all —
		// the trade is in the pools' own outputs. Its state comes from the map
		// and the payout instead.
		const poolDag = JSON.stringify({
			contract_id: 'vsc1BoaniA5HW56GuQy6pVdoZfMcVaaDfnC8kp',
			inputs: [MAP_TX.id],
			results: [{ logs: ['swap|in=hbd|out=hive|ai=3192|ao=96360'] }]
		});
		expect(readBridgeLogs(poolDag, MAP_TX.id, BRIDGE)).toEqual([]);
		const emptyBridge = JSON.stringify({
			contract_id: BRIDGE,
			inputs: [MAP_TX.id],
			results: [{ logs: null, ok: true }]
		});
		expect(readBridgeLogs(emptyBridge, MAP_TX.id, BRIDGE)).toEqual([]);
		expect(readBridgeLogs('not json', MAP_TX.id, BRIDGE)).toEqual([]);
	});
});

describe('parseBridgeLog and logsForDeposit', () => {
	it('splits a pipe log into its fields', () => {
		expect(parseBridgeLog('swapfail|t=hive:x|r=reverted: slippage tolerance exceeded')).toEqual({
			tag: 'swapfail',
			fields: { t: 'hive:x', r: 'reverted: slippage tolerance exceeded' }
		});
	});

	it('keeps only the lines about this deposit', () => {
		const logs = [
			'maprefund|t=hive:a|bn=26728254|ti=376|r=instr',
			'maprefund|t=hive:b|bn=26729290|ti=105|r=instr',
			'owedhome|t=0xe1f1|a=usdc'
		];
		expect(logsForDeposit(logs, { blockNumber: 26729290, txIndex: 105 })).toEqual([
			'maprefund|t=hive:b|bn=26729290|ti=105|r=instr',
			// No coordinates of its own: it belongs to whatever ran beside it.
			'owedhome|t=0xe1f1|a=usdc'
		]);
	});
});

describe('deriveState', () => {
	const eth = {
		txHash: '0xe580',
		blockNumber: ETH_BLOCK,
		txIndex: ETH_TX_INDEX,
		status: 'success' as const
	};

	it('walks the whole path of the fixture deposit', () => {
		// Nothing sent yet.
		expect(deriveState({ eth: null }).state).toBe('no-deposit');
		// Broadcast, not mined.
		expect(deriveState({ eth: { txHash: '0xe580', blockNumber: null } }).state).toBe('sent');
		// Mined, not finalized.
		expect(deriveState({ eth, finalizedBlock: ETH_BLOCK - 10 }).state).toBe('awaiting-finality');
		// Finalized, no map yet.
		expect(deriveState({ eth, finalizedBlock: ETH_BLOCK + 10 }).state).toBe('processing');
		// Map found, payout still going out.
		expect(
			deriveState({
				eth,
				finalizedBlock: ETH_BLOCK + 10,
				map: {
					...MAP_TX,
					ledger_actions: [{ ...MAP_TX.ledger_actions![0]!, status: 'pending' }]
				}
			}).state
		).toBe('sending-to-hive');
		// The real end state: 96.360 HIVE paid out.
		const done = deriveState({ eth, finalizedBlock: ETH_BLOCK + 10, map: MAP_TX });
		expect(done.state).toBe('finished');
		expect(done.payout).toMatchObject({ amount: 96360, asset: 'hive', to: 'hive:hivefourfold' });
		expect(isFinalState(done.state)).toBe(true);
	});

	it('calls a reverted Ethereum transaction failed, whatever else is known', () => {
		expect(deriveState({ eth: { ...eth, status: 'failed' }, map: MAP_TX }).state).toBe(
			'eth-failed'
		);
	});

	it('reads the refund example: swapfail then maprefund', () => {
		const out = deriveState({
			eth: { txHash: '0xrefund', blockNumber: 26728254, txIndex: 376, status: 'success' },
			finalizedBlock: 26729290,
			bridgeLogs: [
				'swapfail|t=hive:x|r=reverted: slippage tolerance exceeded',
				'owedhome|t=0xe1f10f5530ca2f63310dd9fd3e59bcc9925590e7|a=usdc',
				'maprefund|t=0xe1f1|f=0xe1f1|a=4000000|as=usdc|bn=26728254|ti=376|r=instr'
			]
		});
		expect(out.state).toBe('refunding');
		expect(out.reason).toBe('reverted: slippage tolerance exceeded');
		expect(isFinalState(out.state)).toBe(false);
		// Once the refund's gassettle is seen it is final.
		expect(
			deriveState({
				eth: { txHash: '0xrefund', blockNumber: 26728254, status: 'success' },
				bridgeLogs: ['maprefund|bn=26728254|ti=376'],
				refundSettled: true
			}).state
		).toBe('refunded');
	});

	it('a refund outranks the map that triggered it', () => {
		const out = deriveState({
			eth,
			finalizedBlock: ETH_BLOCK + 10,
			map: MAP_TX,
			bridgeLogs: ['swapfail|r=slippage', 'maprefund|bn=26729290|ti=105']
		});
		expect(out.state).toBe('refunding');
	});

	it('flags the slow path, and never for a finished row', () => {
		const now = Date.parse('2026-12-28T16:00:00Z');
		const sentAt = now - 90 * 60_000;
		expect(deriveState({ eth, finalizedBlock: ETH_BLOCK + 10, sentAt, now }).slow).toBe(true);
		expect(
			deriveState({ eth, finalizedBlock: ETH_BLOCK + 10, sentAt: now - 5 * 60_000, now }).slow
		).toBe(false);
		expect(
			deriveState({ eth, finalizedBlock: ETH_BLOCK + 10, map: MAP_TX, sentAt, now }).slow
		).toBe(false);
	});

	it('waits rather than guessing when finality is unknown', () => {
		// No `finalizedBlock` (the RPC did not answer): a mined deposit reads as
		// processing, not as finished.
		expect(deriveState({ eth }).state).toBe('processing');
	});

	it('has a label for every state', () => {
		for (const state of Object.keys(STATE_LABELS)) {
			expect(STATE_LABELS[state as keyof typeof STATE_LABELS]).toBeTruthy();
		}
	});
});

describe('payoutOf', () => {
	it('prefers the withdraw, and survives a map with no actions', () => {
		expect(payoutOf(MAP_TX)).toMatchObject({ type: 'withdraw', amount: 96360 });
		expect(
			payoutOf({ ...MAP_TX, ledger_actions: [{ type: 'deposit', amount: 1, status: 'complete' }] })
		).toMatchObject({ type: 'deposit' });
		expect(payoutOf({ ...MAP_TX, ledger_actions: [] })).toBeNull();
		expect(payoutOf(null)).toBeNull();
	});
});
