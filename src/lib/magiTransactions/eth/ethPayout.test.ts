/**
 * Every fixture here was read off Ethereum mainnet and the Magi node on
 * 2026-12-28, so what the code calls a payout is what the bridge actually did:
 *
 * - `unmapETH` 0.13 ETH to 0xa084ae… (Magi 0087dc85…), paid by Ethereum
 *   0x5fc74f31… — a plain value transfer of 0.1294582 ETH;
 * - `unmapERC20` 37.226483 USDC to 0xb05DB4… (Magi fcd7f9d5…), paid by
 *   0xeebec3ab… — `transfer(0xb05db4…, 36836488)` on the USDC contract;
 * - the bridge's OWN top-up to 0xe1f10F… in between, which neither may claim.
 */
import { describe, expect, it } from 'vitest';
import { EVM_BRIDGE_CONTRACT_ID, EVM_VAULT_ADDRESS, USDC_TOKEN_ADDRESS } from '$lib/constants';
import { DEX_ROUTER_CONTRACT_ID } from '../../../client';
import {
	PAYOUT_SLOW_MINUTES,
	confirmSpendCoords,
	decodeVaultSpend,
	derivePayoutState,
	isEthAddress,
	outboundTargetOf,
	spendFor,
	spendKey,
	spendMatches,
	type OutboundTarget,
	type VaultSpend
} from './ethPayout';

const CONFIRMED = { id: 'magi-tx', status: 'CONFIRMED' };
const AT = Date.parse('2026-12-28T08:45:09Z');

const UNMAP_ERC20 = {
	type: 'call',
	index: 0,
	data: {
		action: 'unmapERC20',
		contract_id: EVM_BRIDGE_CONTRACT_ID,
		payload: JSON.stringify({
			amount: '37226483',
			to: '0xb05DB4650b90afD4dda1611B317dF3972A899e5a',
			deduct_fee: true,
			asset: 'usdc',
			token_address: USDC_TOKEN_ADDRESS
		})
	}
};

const UNMAP_ETH = {
	type: 'call',
	index: 0,
	data: {
		action: 'unmapETH',
		contract_id: EVM_BRIDGE_CONTRACT_ID,
		payload: JSON.stringify({
			amount: '130000000000000000',
			to: '0xa084aeb20260614f3d32ad08826d891f6dd81881',
			deduct_fee: true
		})
	}
};

const SWAP_TO_ETH = {
	type: 'call',
	index: 0,
	data: {
		action: 'execute',
		contract_id: DEX_ROUTER_CONTRACT_ID,
		payload: JSON.stringify({
			type: 'swap',
			version: '1.0.0',
			asset_in: 'HBD',
			asset_out: 'USDC',
			amount_in: '4000',
			min_amount_out: '4952935',
			recipient: '0x42d6781528dD894a9536862ec6FB039D55e262ba',
			destination_chain: 'ETH'
		})
	}
};

/** The same swap, kept on Magi: no destination chain. */
const SWAP_ON_MAGI = {
	type: 'call',
	index: 0,
	data: {
		action: 'execute',
		contract_id: DEX_ROUTER_CONTRACT_ID,
		payload: JSON.stringify({
			type: 'swap',
			version: '1.0.0',
			asset_in: 'HBD',
			asset_out: 'HIVE',
			amount_in: '4000',
			min_amount_out: '1',
			recipient: 'hive:tibfox'
		})
	}
};

const CONFIRM_SPEND = {
	type: 'call',
	index: 0,
	data: {
		action: 'confirmSpend',
		contract_id: EVM_BRIDGE_CONTRACT_ID,
		payload: JSON.stringify({ block_height: 26727730, tx_index: 17, tx_proof: '+QEx…' })
	}
};

/** 0xeebec3ab…: transfer(0xb05db4…, 36836488) on the USDC contract. */
const USDC_SPEND_TX = {
	hash: '0xeebec3ab04415e7bab86d9cf9c38d6fdf2934c0f2256f0730eb95b644753e426',
	from: EVM_VAULT_ADDRESS,
	to: USDC_TOKEN_ADDRESS,
	value: '0x0',
	input:
		'0xa9059cbb' +
		'000000000000000000000000b05db4650b90afd4dda1611b317df3972a899e5a' +
		'0000000000000000000000000000000000000000000000000000000002321488'
};

/** 0x5fc74f31…: 0.1294582 ETH straight to the address. */
const ETH_SPEND_TX = {
	hash: '0x5fc74f31835fb05981a96244efc5182e359da3f7c0d98769d0daa95dadc71ac7',
	from: EVM_VAULT_ADDRESS,
	to: '0xa084aeb20260614f3d32ad08826d891f6dd81881',
	value: '0x1cbed8d920a20a0',
	input: '0x'
};

function spend(over: Partial<VaultSpend> = {}): VaultSpend {
	return {
		blockNumber: 26727730,
		txIndex: 17,
		txHash: USDC_SPEND_TX.hash,
		recipient: '0xb05db4650b90afd4dda1611b317df3972a899e5a',
		asset: 'usdc',
		amount: 36836488n,
		confirmedAtMs: Date.parse('2026-12-28T09:20:51Z'),
		...over
	};
}

describe('outboundTargetOf', () => {
	it('reads a USDC withdrawal through the bridge', () => {
		expect(outboundTargetOf(CONFIRMED, UNMAP_ERC20, AT)).toEqual({
			txId: 'magi-tx',
			opIndex: 0,
			to: '0xb05db4650b90afd4dda1611b317df3972a899e5a',
			asset: 'usdc',
			requested: 37226483n,
			kind: 'withdraw',
			timestampMs: AT
		});
	});

	it('reads an ETH withdrawal, whose asset is in the action, not the payload', () => {
		expect(outboundTargetOf(CONFIRMED, UNMAP_ETH, AT)).toMatchObject({
			asset: 'eth',
			requested: 130000000000000000n,
			to: '0xa084aeb20260614f3d32ad08826d891f6dd81881'
		});
	});

	it('reads a swap that settles on Ethereum, and states no amount for it', () => {
		// `min_amount_out` is NOT the amount: the bridge's gas comes off after
		// the floor is checked, so the payout is routinely under it.
		expect(outboundTargetOf(CONFIRMED, SWAP_TO_ETH, AT)).toMatchObject({
			kind: 'swap',
			asset: 'usdc',
			requested: 0n,
			to: '0x42d6781528dd894a9536862ec6fb039d55e262ba'
		});
	});

	it('ignores a swap that stays on Magi', () => {
		expect(outboundTargetOf(CONFIRMED, SWAP_ON_MAGI, AT)).toBeNull();
	});

	it('ignores a call that did not confirm, and one that failed', () => {
		expect(outboundTargetOf({ id: 'x', status: 'INCLUDED' }, UNMAP_ERC20, AT)).toBeNull();
		expect(outboundTargetOf({ id: 'x', status: 'FAILED' }, UNMAP_ERC20, AT)).toBeNull();
	});

	it('ignores the bridge ops that are not payouts', () => {
		expect(outboundTargetOf(CONFIRMED, CONFIRM_SPEND, AT)).toBeNull();
		expect(
			outboundTargetOf(
				CONFIRMED,
				{
					data: {
						action: 'sendHome',
						contract_id: EVM_BRIDGE_CONTRACT_ID,
						payload: 'address=0xe1f10F5530ca2f63310dd9FD3e59bCC9925590e7&asset=usdc&owed=1'
					}
				},
				AT
			)
		).toBeNull();
	});

	it('refuses an unmap with no address or no amount rather than guessing', () => {
		const noTo = {
			data: {
				...UNMAP_ERC20.data,
				payload: JSON.stringify({ amount: '1', to: 'hive:tibfox', asset: 'usdc' })
			}
		};
		const noAmount = {
			data: {
				...UNMAP_ERC20.data,
				payload: JSON.stringify({ amount: '0', to: '0x' + '1'.repeat(40), asset: 'usdc' })
			}
		};
		expect(outboundTargetOf(CONFIRMED, noTo, AT)).toBeNull();
		expect(outboundTargetOf(CONFIRMED, noAmount, AT)).toBeNull();
	});
});

describe('confirmSpendCoords', () => {
	it('reads the Ethereum coordinates out of a confirmSpend', () => {
		expect(confirmSpendCoords(CONFIRM_SPEND)).toEqual({ blockNumber: 26727730, txIndex: 17 });
	});

	it('is null for every other bridge op', () => {
		expect(confirmSpendCoords(UNMAP_ERC20)).toBeNull();
		expect(
			confirmSpendCoords({ data: { action: 'confirmSpend', contract_id: 'vsc1Other' } })
		).toBeNull();
	});
});

describe('decodeVaultSpend', () => {
	it('reads a USDC payout out of the calldata', () => {
		expect(decodeVaultSpend(USDC_SPEND_TX, EVM_VAULT_ADDRESS)).toEqual({
			recipient: '0xb05db4650b90afd4dda1611b317df3972a899e5a',
			asset: 'usdc',
			amount: 36836488n
		});
	});

	it('reads an ETH payout, which has no calldata at all', () => {
		expect(decodeVaultSpend(ETH_SPEND_TX, EVM_VAULT_ADDRESS)).toEqual({
			recipient: '0xa084aeb20260614f3d32ad08826d891f6dd81881',
			asset: 'eth',
			amount: 129458206606500000n
		});
	});

	it('ignores a transaction the vault did not send', () => {
		expect(
			decodeVaultSpend({ ...USDC_SPEND_TX, from: '0x' + '9'.repeat(40) }, EVM_VAULT_ADDRESS)
		).toBeNull();
	});

	it('ignores a vault call that is not one of the two payout shapes', () => {
		// `approve(spender, amount)` — the vault does this to its own router.
		expect(
			decodeVaultSpend(
				{ ...USDC_SPEND_TX, input: '0x095ea7b3' + '0'.repeat(128) },
				EVM_VAULT_ADDRESS
			)
		).toBeNull();
		// A `transfer` on some other token is not a payout we can name.
		expect(
			decodeVaultSpend({ ...USDC_SPEND_TX, to: '0x' + '4'.repeat(40) }, EVM_VAULT_ADDRESS)
		).toBeNull();
	});

	it('is null when there is nothing to read', () => {
		expect(decodeVaultSpend(null, EVM_VAULT_ADDRESS)).toBeNull();
		expect(decodeVaultSpend(USDC_SPEND_TX, '')).toBeNull();
	});
});

describe('spendMatches', () => {
	const target = outboundTargetOf(CONFIRMED, UNMAP_ERC20, AT) as OutboundTarget;

	it('matches the payout that actually paid it, fee and all', () => {
		expect(spendMatches(target, spend())).toBe(true);
	});

	it('refuses the bridge top-up that landed in between', () => {
		// Same asset, same window, another address.
		expect(
			spendMatches(
				target,
				spend({
					recipient: '0xe1f10f5530ca2f63310dd9fd3e59bcc9925590e7',
					amount: 29601377n,
					confirmedAtMs: Date.parse('2026-12-28T09:08:21Z')
				})
			)
		).toBe(false);
	});

	it('refuses a spend from before the Magi call', () => {
		expect(spendMatches(target, spend({ confirmedAtMs: AT - 60_000 }))).toBe(false);
	});

	it('refuses a payout bigger than what was asked for', () => {
		expect(spendMatches(target, spend({ amount: 37226484n }))).toBe(false);
	});

	it('does not bound a swap by amount, which has none', () => {
		const swap = outboundTargetOf(CONFIRMED, SWAP_TO_ETH, AT) as OutboundTarget;
		expect(
			spendMatches(
				swap,
				spend({ recipient: '0x42d6781528dd894a9536862ec6fb039d55e262ba', amount: 999999999n })
			)
		).toBe(true);
	});

	it('refuses the wrong asset', () => {
		expect(spendMatches(target, spend({ asset: 'eth' }))).toBe(false);
	});
});

describe('spendFor', () => {
	const target = outboundTargetOf(CONFIRMED, UNMAP_ERC20, AT) as OutboundTarget;
	const first = spend({ confirmedAtMs: AT + 60_000, blockNumber: 1, txIndex: 1 });
	const second = spend({ confirmedAtMs: AT + 600_000, blockNumber: 2, txIndex: 2 });

	it('takes the oldest match, so two withdrawals do not both claim the newest', () => {
		expect(spendFor(target, [second, first])).toBe(first);
	});

	it('skips one another row has already claimed', () => {
		expect(spendFor(target, [second, first], new Set([spendKey(first)]))).toBe(second);
	});

	it('is null when nothing matches', () => {
		expect(spendFor(target, [spend({ recipient: '0x' + '7'.repeat(40) })])).toBeNull();
	});
});

describe('derivePayoutState', () => {
	const target = outboundTargetOf(CONFIRMED, UNMAP_ERC20, AT) as OutboundTarget;

	it('is Sending to Ethereum while the vault has not spent', () => {
		expect(derivePayoutState({ target, spend: null, now: AT + 60_000 })).toEqual({
			state: 'queued',
			slow: false
		});
	});

	it('says so once it has waited too long', () => {
		const late = AT + (PAYOUT_SLOW_MINUTES + 1) * 60_000;
		expect(derivePayoutState({ target, spend: null, now: late })).toEqual({
			state: 'queued',
			slow: true
		});
	});

	it('is Sent once the spend is found, however long it took', () => {
		const late = AT + 10 * PAYOUT_SLOW_MINUTES * 60_000;
		expect(derivePayoutState({ target, spend: spend(), now: late })).toEqual({
			state: 'sent',
			slow: false
		});
	});
});

describe('isEthAddress', () => {
	it('takes an address in either case and nothing else', () => {
		expect(isEthAddress('0xb05DB4650b90afD4dda1611B317dF3972A899e5a')).toBe(true);
		expect(isEthAddress('hive:tibfox')).toBe(false);
		expect(isEthAddress('0x123')).toBe(false);
		expect(isEthAddress(undefined)).toBe(false);
	});
});
