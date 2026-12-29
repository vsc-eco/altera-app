import { Aioha } from '@aioha/aioha';
import { KeyTypes } from '@aioha/aioha';
import { type Operation } from '@hiveio/dhive';
import { getHiveConsensusStakeOp, getHiveConsensusUnstakeOp } from './vscOperations/consensus';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
import { getHiveDepositOp } from './vscOperations/deposit';
import { getHiveTransferOp } from './vscOperations/transfer';
import { getHiveWithdrawalOp } from './vscOperations/withdrawal';
import { type OperationResult } from '@aioha/aioha/build/types';
import { getHbdStakeOp, getHbdUnstakeOp } from './vscOperations/stake';
import { getBitcoinTransferOp } from './vscOperations/bitcoin';
import { getEvmTransferOp } from './vscOperations/evm';
import { getAddLiquidityOp, getRemoveLiquidityOp } from './vscOperations/liquidity';
import { getBtcApproveOp, getEvmAssetApproveOp, getTokenApproveOp } from './vscOperations/swap';
import { isEvmBridgeCoin } from '../evmBridge';
import { OUTCOME_UNKNOWN } from '../outcomeUnknown';
import { fetchPoolTokens } from '$lib/tokens/customTokens';
import {
	ADD_LIQUIDITY_MIN_RC,
	ADD_LIQUIDITY_TOKEN_MIN_RC,
	APPROVE_RC_LIMIT,
	addLiquidityRcLimit,
	fetchRcAndHbd,
	maxHbdForPoolDeposit,
	poolDepositHbdCapMessage,
	rcShortfallMessage
} from './vscOperations/rcSizing';
import {
	getAdmitSeatVoteOp,
	getReserveVoteOp,
	getSlashRestoreVoteOp
} from './vscOperations/governance';
import {
	admitSeatProposalId,
	canonicalUboId,
	isPlausibleHiveAccount,
	isPlausibleUboId,
	normalizeAccount
} from '$lib/witness/admitSeat';
import { vscNetworkId } from '../../../client';
import type { PoolRow } from '$lib/pools/poolsData';
import { fetchPoolLpState, isPoolPrice } from '$lib/pools/lpQuote';
import { poolDepth } from '$lib/pools/listing';

export const consensusTx = async (
	amount: string,
	nodeRunnerAccount: string,
	username: string,
	shouldDeposit: boolean,
	aioha: Aioha
): Promise<OperationResult> => {
	if (Number(amount) == 0)
		return {
			success: false,
			error: 'Error: cannot stake 0 HIVE.',
			errorCode: 0
		};
	let stakeOp = getHiveConsensusStakeOp(
		username,
		nodeRunnerAccount,
		new CoinAmount(amount, Coin.hive)
	);
	let depositOp = getHiveDepositOp(username, username, new CoinAmount(amount, Coin.hive));
	let ops: Operation[] = [];
	if (shouldDeposit) ops.push(depositOp);
	ops.push(stakeOp);
	let res = await executeTx(aioha, ops);
	return res;
};

export const consensusUnstakeTx = async (
	amount: string,
	nodeRunnerAccount: string,
	username: string,
	aioha: Aioha
): Promise<OperationResult> => {
	if (Number(amount) == 0)
		return {
			success: false,
			error: 'Error: cannot unstake 0 HIVE.',
			errorCode: 0
		};
	let unstakeOp = getHiveConsensusUnstakeOp(
		username,
		nodeRunnerAccount,
		new CoinAmount(amount, Coin.hive)
	);
	let ops: Operation[] = [];
	ops.push(unstakeOp);
	let res = await executeTx(aioha, ops);
	return res;
};

export const hbdStakeTx = async (
	amount: string,
	recipient: string,
	username: string,
	shouldDeposit: boolean,
	aioha: Aioha
): Promise<OperationResult> => {
	if (Number(amount) == 0)
		return {
			success: false,
			error: 'Error: cannot stake 0 HBD.',
			errorCode: 0
		};
	let stakeOp = getHbdStakeOp(username, recipient, new CoinAmount(amount, Coin.hbd));
	let depositOp = getHiveDepositOp(username, username, new CoinAmount(amount, Coin.hbd));
	let ops: Operation[] = [];
	if (shouldDeposit) ops.push(depositOp);
	ops.push(stakeOp);
	let res = await executeTx(aioha, ops);
	return res;
};

export const hbdUnstakeTx = async (
	amount: string,
	recipient: string,
	username: string,
	shouldDeposit: boolean,
	aioha: Aioha
): Promise<OperationResult> => {
	if (Number(amount) == 0)
		return {
			success: false,
			error: 'Error: cannot stake 0 HBD.',
			errorCode: 0
		};
	let stakeOp = getHbdUnstakeOp(username, recipient, new CoinAmount(amount, Coin.hbd));
	let depositOp = getHiveDepositOp(username, username, new CoinAmount(amount, Coin.hbd));
	let ops: Operation[] = [];
	if (shouldDeposit) ops.push(depositOp);
	ops.push(stakeOp);
	let res = await executeTx(aioha, ops);
	return res;
};

export const addLiquidityTx = async (
	amount0: CoinAmount<Coin>,
	amount1: CoinAmount<Coin>,
	username: string,
	aioha: Aioha,
	selectedPool: PoolRow
): Promise<OperationResult> => {
	if (amount0.amount === 0 || amount1.amount === 0)
		return {
			success: false,
			error: 'Error: cannot add 0 liquidity.',
			errorCode: 0
		};

	// LP-SLIP-1: the deposit signs a minimum LP, quoted from the pool's chain
	// state now. Without a read there is no minimum to sign, so no deposit.
	const poolState = await fetchPoolLpState(selectedPool.contractId);
	if (!poolState)
		return {
			success: false,
			error: 'Error: could not read the pool from the chain. Please try again.',
			errorCode: 0
		};

	// A self-listed pool with next to nothing in it: its price is whatever the
	// first stranger made it. Only a deposit at that very price goes through.
	if (selectedPool.listing) {
		const first = selectedPool.pairSymbols[0].toLowerCase();
		const [a0, a1] = amount0.coin.value === first ? [amount0, amount1] : [amount1, amount0];
		const hbd = first === 'hbd' ? poolState.r0 : poolState.r1;
		if (
			poolDepth(Number(hbd), poolState.tlp > 0n) === 'dust' &&
			!isPoolPrice(BigInt(a0.amount), BigInt(a1.amount), poolState)
		)
			return {
				success: false,
				error:
					`Error: this pool holds less than 1 HBD, at another price than your two amounts. ` +
					`Swap a little in it first until its price is right, then add your liquidity.`,
				errorCode: 0
			};
	}

	// Native HIVE/HBD ride in on `transfer.allow` intents attached to the
	// deposit op itself. Every MAPPED asset is pulled by the router with
	// `transferFrom` on that asset's own contract instead, which fails with
	// "Insufficient allowance" unless an approval is already in place — so each
	// mapped side needs an increaseAllowance op AHEAD of the deposit, in the
	// SAME transaction (ops in one tx execute in order, so the allowance is
	// live by the time the router pulls).
	//
	// This used to cover BTC only, so a custom-token pool always failed here.
	const approveOps: Operation[] = [];
	const mapped = [amount0, amount1].filter(
		(a) => a.coin.value !== Coin.hive.value && a.coin.value !== Coin.hbd.value
	);

	if (mapped.length > 0) {
		// Resolve custom tokens to their contracts. The ungated list: the
		// approve itself is valid regardless of whether the router can route
		// the pool, and the UI already blocks Add on unroutable pools.
		const customTokens = mapped.some(
			(a) => a.coin.value !== Coin.btc.value && !isEvmBridgeCoin(a.coin)
		)
			? await fetchPoolTokens()
			: [];

		for (const amount of mapped) {
			if (amount.coin.value === Coin.btc.value) {
				approveOps.push(getBtcApproveOp(username, amount as CoinAmount<typeof Coin.btc>));
				continue;
			}
			if (isEvmBridgeCoin(amount.coin)) {
				approveOps.push(getEvmAssetApproveOp(username, amount));
				continue;
			}
			const token = customTokens.find((t) => t.symbol === amount.coin.value.toLowerCase());
			if (!token) {
				return {
					success: false,
					error: `Error: no token contract found for ${amount.coin.label} - cannot approve the DEX router to spend it.`,
					errorCode: 0
				};
			}
			approveOps.push(getTokenApproveOp(username, token.contractId, amount.amount));
		}
	}

	// Size the deposit's `rc_limit` against the HBD it pulls. The node reserves
	// `rc_limit` minus the unfrozen part of the free RC allowance out of the
	// caller's HBD before honouring an HBD `transfer.allow` intent, so a fixed
	// limit makes a deposit near the top of the balance fail "insufficient
	// balance" — the error names neither RC nor the limit, and the HBD is
	// plainly there in the ledger. Mainnet tx e8f8b33b, 2026-12-07.
	const hbdLeg = [amount0, amount1].find((a) => a.coin.value === Coin.hbd.value);
	const hbdPulled = hbdLeg?.amount ?? 0;
	// Each approve rides ahead of the deposit and spends free allowance first,
	// so that much less of it backs the deposit's limit.
	const approveRc = approveOps.length * APPROVE_RC_LIMIT;
	// A mapped or custom-token leg is pulled with `transferFrom` on its own
	// contract, which costs more than a native pair.
	const minRc = mapped.length > 0 ? ADD_LIQUIDITY_TOKEN_MIN_RC : ADD_LIQUIDITY_MIN_RC;

	let rcLimit: number | undefined;
	if (hbdPulled > 0) {
		const rc = await fetchRcAndHbd(`hive:${username}`);
		// No answer from the node: fall through to the op's default limit rather
		// than block a deposit that may well be fine.
		if (rc) {
			const maxHbd = maxHbdForPoolDeposit(rc.available, rc.hbdMilli, minRc, approveRc);
			if (hbdPulled > maxHbd) {
				return {
					success: false,
					error: poolDepositHbdCapMessage(maxHbd, minRc),
					errorCode: 0
				};
			}
			const sizing = addLiquidityRcLimit(rc.available, rc.hbdMilli, hbdPulled, minRc, approveRc);
			if (!sizing.ok) {
				return {
					success: false,
					error: rcShortfallMessage(sizing, 'liquidity deposit'),
					errorCode: 0
				};
			}
			rcLimit = sizing.rcLimit;
		}
	}

	const ops: Operation[] = [
		...approveOps,
		getAddLiquidityOp(username, amount0, amount1, poolState, rcLimit)
	];

	const res = await executeTx(aioha, ops);
	return res;
};

export const removeLiquidityTx = async (
	lpAmount: number,
	username: string,
	aioha: Aioha,
	selectedPool: PoolRow
): Promise<OperationResult> => {
	if (!Number.isInteger(lpAmount) || lpAmount <= 0)
		return {
			success: false,
			error: 'Error: lp_amount must be a positive integer.',
			errorCode: 0
		};

	const op = getRemoveLiquidityOp(username, lpAmount, selectedPool.pairSymbols);
	const res = await executeTx(aioha, [op]);
	return res;
};

export const executeTx = async (aioha: Aioha, ops: Operation[]) => {
	const res = await aioha.signAndBroadcastTx(ops, KeyTypes.Active);
	// No answer in time is not a no: the wallet may have sent it.
	if (!res.success && /expired|timed? ?out/i.test(res.error))
		return { ...res, error: OUTCOME_UNKNOWN };
	return res;
};

/**
 * Cast a witness approval vote on an open governance proposal by signing and
 * broadcasting a single `vsc.reserve_vote` custom_json op (Active key).
 */
export const reserveVoteTx = async (
	voter: string,
	proposalId: string,
	aioha: Aioha
): Promise<OperationResult> => {
	if (!proposalId)
		return {
			success: false,
			error: 'Error: missing proposal id.',
			errorCode: 0
		};
	const op = getReserveVoteOp(voter, proposalId);
	return executeTx(aioha, [op]);
};

export const slashRestoreVoteTx = async (
	voter: string,
	slashTxId: string,
	slashedAccount: string,
	aioha: Aioha
): Promise<OperationResult> => {
	if (!slashTxId || !slashedAccount)
		return {
			success: false,
			error: 'Error: missing slash tx id or account.',
			errorCode: 0
		};
	const op = getSlashRestoreVoteOp(voter, slashTxId, slashedAccount);
	return executeTx(aioha, [op]);
};

/**
 * Vote to admit a vetted candidate into the POA seat registry by signing and
 * broadcasting a single `vsc.admit_vote` custom_json op (Active key).
 *
 * The FIRST vote for a (candidate, ubo_id) pair opens the round; later votes
 * add to it. Pass `expectProposalId` when voting on a round that already
 * exists: the id is a hash of the pair, and the node's API does not expose the
 * ubo_id of an open round, so a mistyped ubo_id would quietly open a SECOND
 * round for the same candidate instead of adding a vote. We recompute the id
 * and refuse rather than broadcast a vote that cannot count.
 *
 * Every payload rule the node applies is checked here first (poa_admission.go):
 * the candidate must be a syntactically valid Hive account and the ubo_id
 * printable non-space ASCII, 1-128 chars — a payload that fails either is
 * DROPPED SILENTLY on chain, costing RC and looking like a successful vote.
 */
export const admitSeatVoteTx = async (
	voter: string,
	candidate: string,
	uboId: string,
	aioha: Aioha,
	expectProposalId?: string
): Promise<OperationResult> => {
	const account = normalizeAccount(candidate);
	const ubo = canonicalUboId(uboId);
	if (!account || !ubo)
		return {
			success: false,
			error: 'Error: both a candidate account and a UBO id are required.',
			errorCode: 0
		};
	if (!isPlausibleHiveAccount(account))
		return {
			success: false,
			error: `Error: "${account}" is not a valid Hive account name, so the node would drop this vote.`,
			errorCode: 0
		};
	if (!isPlausibleUboId(ubo))
		return {
			success: false,
			error:
				'Error: the UBO id must be 1-128 printable ASCII characters with no spaces, or the node drops this vote.',
			errorCode: 0
		};
	if (expectProposalId) {
		const derived = await admitSeatProposalId(account, ubo);
		if (derived !== expectProposalId)
			return {
				success: false,
				error:
					'Error: that UBO id does not match this proposal. Voting with it would open a second, separate round for the same candidate instead of adding your vote. Check the exact value the round was opened with.',
				errorCode: 0
			};
	}
	const op = getAdmitSeatVoteOp(voter, account, ubo, vscNetworkId);
	return executeTx(aioha, [op]);
};

export function getSendOpType(fromNetwork: Network, toNetwork: Network) {
	if (fromNetwork.value == Network.magi.value && toNetwork.value == Network.magi.value) {
		return 'transfer';
	}
	if (fromNetwork.value == Network.hiveMainnet.value && toNetwork.value == Network.magi.value) {
		return 'deposit';
	}
	if (fromNetwork.value == Network.magi.value && toNetwork.value == Network.hiveMainnet.value) {
		return 'withdrawal';
	}
}

export const getSendOpGenerator = (
	fromNetwork: Network,
	toNetwork: Network,
	toCoin: Coin
): ((
	from: string,
	toDid: string,
	amount: CoinAmount<typeof Coin.hive | typeof Coin.hbd>,
	memo?: URLSearchParams
) => Operation) => {
	if (toCoin.value === Coin.btc.value) {
		if (toNetwork.value === Network.magi.value) {
			return getBitcoinTransferOp;
		} else if (toNetwork.value === Network.btcMainnet.value) {
			// getBitcoinUnmapOp's signature (from, callerDid, toBtcAddress, amount, rcLimit,
			// deductFee?, maxFee?) is incompatible with the generic 4-arg dispatch
			// shape. Callers must import and call it directly — sendUtils.ts does
			// exactly this for the BTC-unmap case before reaching getSendOpGenerator.
			throw new Error(
				'BTC unmap requires the direct getBitcoinUnmapOp path (see sendUtils.ts); getSendOpGenerator cannot adapt its 7-arg signature.'
			);
		} else {
			throw new Error(
				`VSC does not currently support sending bitcoin from ${fromNetwork.label} to ${toNetwork.label}`
			);
		}
	}
	if (isEvmBridgeCoin(toCoin)) {
		if (toNetwork.value === Network.magi.value) {
			return getEvmTransferOp;
		}
		// Like the BTC unmap: sendUtils calls getEvmUnmapOp directly.
		throw new Error(
			`${toCoin.label} to ${toNetwork.label} requires the direct getEvmUnmapOp path (see sendUtils.ts)`
		);
	}
	if (fromNetwork.value == Network.magi.value && toNetwork.value == Network.magi.value) {
		return getHiveTransferOp;
	}
	if (fromNetwork.value == Network.hiveMainnet.value && toNetwork.value == Network.magi.value) {
		return getHiveDepositOp;
	}
	if (fromNetwork.value == Network.magi.value && toNetwork.value == Network.hiveMainnet.value) {
		return getHiveWithdrawalOp;
	}
	throw new Error(
		`VSC does not currently support going from ${fromNetwork.label} to ${toNetwork.label}`
	);
};
