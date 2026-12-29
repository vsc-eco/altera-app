/**
 * The OTHER half of a cross-chain transfer: value LEAVING Magi for Ethereum.
 *
 * `crosschainStatus.ts` covers money coming in. Going out, the transaction
 * list already showed the Magi side — a swap settling on Ethereum, or a
 * withdrawal through the bridge — and marked it CONFIRMED the moment Magi
 * confirmed it. But Magi confirming the call is not the money arriving: the
 * bridge still has to spend from its Ethereum vault, which it does minutes to
 * an hour later. Until then the row said "confirmed" while nothing had
 * reached the address.
 *
 * ## How the payout is found
 *
 * The vault's spends are not announced on Magi by recipient; what IS announced
 * is `confirmSpend`, the bridge's own transaction recording the Ethereum
 * `(block_height, tx_index)` of a spend it has proved. So: page the bridge's
 * transactions for `confirmSpend` (the same page the inbound side already
 * reads for `map`), fetch each Ethereum transaction named there, and see who
 * it paid.
 *
 * A vault spend is one of exactly two shapes, both verified on mainnet:
 *
 * - ETH: a plain value transfer from the vault to the address
 *   (`0x5fc74f31…`, 0.13 ETH asked, 0.1294582 ETH paid — the gas comes off
 *   the payout);
 * - USDC: `transfer(address,uint256)` sent to the USDC contract
 *   (`0xeebec3ab…`, 37.226483 asked, 36.836488 paid).
 *
 * Nothing here fetches: `ethPayoutStore.ts` does that, and this file is what
 * decides what the answers mean.
 */
import { EVM_BRIDGE_CONTRACT_ID, USDC_TOKEN_ADDRESS } from '$lib/constants';
import { DEX_ROUTER_CONTRACT_ID } from '../../../client';

/** `transfer(address,uint256)`. */
export const ERC20_TRANSFER_SELECTOR = '0xa9059cbb';

/** How long a payout may sit unspent before the row says so. The bridge
 *  usually takes minutes; an hour means something is wrong. */
export const PAYOUT_SLOW_MINUTES = 60;

/** An asset the bridge can pay out. */
export type PayoutAsset = 'eth' | 'usdc';

/** One Magi transaction of this account that owes money on Ethereum. */
export type OutboundTarget = {
	/** The Magi transaction id. */
	txId: string;
	/** Which op of it. A transaction can carry a Hive deposit beside the swap,
	 *  and those render as separate rows: without this the deposit row would
	 *  wear the swap's payout chip. */
	opIndex: number;
	/** Lower-case Ethereum address being paid. */
	to: string;
	asset: PayoutAsset;
	/** Smallest units asked for, before the bridge's gas fee comes off.
	 *  0n for a swap, whose output is not known until the swap settles. */
	requested: bigint;
	kind: 'swap' | 'withdraw';
	/** When the Magi transaction was confirmed, epoch ms. */
	timestampMs: number;
};

/** One spend out of the bridge's Ethereum vault. */
export type VaultSpend = {
	blockNumber: number;
	txIndex: number;
	txHash: string;
	/** Lower-case address paid. */
	recipient: string;
	asset: PayoutAsset;
	/** Smallest units actually paid — the fee is already off. */
	amount: bigint;
	/** When the bridge proved it on Magi, epoch ms. */
	confirmedAtMs: number;
};

/** An Ethereum transaction, as `eth_getTransactionByBlockNumberAndIndex` gives it. */
export type EthTxLike = {
	hash?: string;
	from?: string;
	to?: string | null;
	value?: string;
	input?: string;
	blockNumber?: string;
	transactionIndex?: string;
};

/** One op of a Magi transaction, as the node gives it. */
export type OpLike = {
	type?: string | null;
	index?: number | null;
	data?: Record<string, unknown> | null;
};

function lower(value: unknown): string {
	return String(value ?? '').toLowerCase();
}

function asBigInt(value: unknown): bigint {
	try {
		const text = String(value ?? '').trim();
		if (!/^-?\d+$/.test(text)) return 0n;
		return BigInt(text);
	} catch {
		return 0n;
	}
}

function payloadOf(
	data: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
	const raw = data?.payload;
	if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
	if (typeof raw !== 'string') return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

function payoutAsset(value: unknown): PayoutAsset | null {
	const asset = lower(value);
	return asset === 'eth' || asset === 'usdc' ? asset : null;
}

/** Whether this looks like an Ethereum address at all. */
export function isEthAddress(value: unknown): boolean {
	return /^0x[0-9a-f]{40}$/i.test(String(value ?? ''));
}

/**
 * What this op owes on Ethereum, or null when it owes nothing there.
 *
 * Two shapes reach Ethereum: the bridge's own `unmapERC20` / `unmapETH`
 * (a withdrawal, where the amount is stated), and a router `swap` carrying
 * `destination_chain: ETH` (where it is not, because the output is whatever
 * the pool gives). Anything else — a swap kept on Magi, a Hive or Bitcoin
 * payout, a deposit — is not ours.
 */
export function outboundTargetOf(
	tx: { id?: string | null; status?: string | null },
	op: OpLike,
	timestampMs: number
): OutboundTarget | null {
	const txId = String(tx?.id ?? '');
	const opIndex = Number(op?.index ?? 0) || 0;
	// A call that did not confirm never reached the bridge, and a FAILED one
	// never will: neither is waiting for anything.
	if (!txId || tx?.status !== 'CONFIRMED') return null;
	const data = op?.data ?? null;
	const action = String(data?.action ?? '');
	const contract = String(data?.contract_id ?? '');
	const payload = payloadOf(data);
	if (!payload) return null;

	if (contract === EVM_BRIDGE_CONTRACT_ID && (action === 'unmapETH' || action === 'unmapERC20')) {
		const asset = action === 'unmapETH' ? 'eth' : payoutAsset(payload.asset);
		const to = String(payload.to ?? '');
		const requested = asBigInt(payload.amount);
		if (!asset || !isEthAddress(to) || requested <= 0n) return null;
		return { txId, opIndex, to: to.toLowerCase(), asset, requested, kind: 'withdraw', timestampMs };
	}

	if (contract === DEX_ROUTER_CONTRACT_ID && action === 'execute') {
		if (lower(payload.type) !== 'swap') return null;
		if (String(payload.destination_chain ?? '').toUpperCase() !== 'ETH') return null;
		const asset = payoutAsset(payload.asset_out);
		const to = String(payload.recipient ?? '');
		if (!asset || !isEthAddress(to)) return null;
		// Not `min_amount_out`: the bridge's gas comes off AFTER the floor is
		// checked, so the arriving amount is routinely under it.
		return { txId, opIndex, to: to.toLowerCase(), asset, requested: 0n, kind: 'swap', timestampMs };
	}

	return null;
}

/** The Ethereum coordinates a `confirmSpend` op records, or null. */
export function confirmSpendCoords(op: OpLike): { blockNumber: number; txIndex: number } | null {
	const data = op?.data ?? null;
	if (String(data?.action ?? '') !== 'confirmSpend') return null;
	if (String(data?.contract_id ?? '') !== EVM_BRIDGE_CONTRACT_ID) return null;
	const payload = payloadOf(data);
	const blockNumber = Number(payload?.block_height);
	const txIndex = Number(payload?.tx_index);
	if (!Number.isFinite(blockNumber) || !Number.isFinite(txIndex)) return null;
	return { blockNumber, txIndex };
}

/**
 * Who an Ethereum transaction out of the vault paid, and how much.
 *
 * Null for anything the vault did not send, and for a call that is not one of
 * the two payout shapes — the vault also approves, sweeps and tops itself up,
 * and reading one of those as somebody's payout would mark a row arrived when
 * nothing had.
 */
export function decodeVaultSpend(
	tx: EthTxLike | null | undefined,
	vault: string
): { recipient: string; asset: PayoutAsset; amount: bigint } | null {
	if (!tx || !vault) return null;
	if (lower(tx.from) !== lower(vault)) return null;
	const input = lower(tx.input);
	const to = lower(tx.to);

	// A plain value transfer: ETH straight to the address.
	if (!input || input === '0x') {
		const amount = toBigIntHex(tx.value);
		if (!isEthAddress(to) || amount <= 0n) return null;
		return { recipient: to, asset: 'eth', amount };
	}

	// `transfer(address,uint256)` on the USDC contract.
	if (input.startsWith(ERC20_TRANSFER_SELECTOR) && to === lower(USDC_TOKEN_ADDRESS)) {
		const body = input.slice(ERC20_TRANSFER_SELECTOR.length);
		if (body.length < 128) return null;
		const recipient = '0x' + body.slice(24, 64);
		const amount = toBigIntHex('0x' + body.slice(64, 128));
		if (!isEthAddress(recipient) || amount <= 0n) return null;
		return { recipient, asset: 'usdc', amount };
	}

	return null;
}

function toBigIntHex(value: unknown): bigint {
	const text = String(value ?? '');
	if (!/^0x[0-9a-f]*$/i.test(text) || text.length <= 2) return 0n;
	try {
		return BigInt(text);
	} catch {
		return 0n;
	}
}

/**
 * Whether this spend is the one that paid this transaction.
 *
 * Address and asset must agree, and the spend must come AFTER the Magi call —
 * the bridge pays several addresses out of the same vault, and the account's
 * own earlier withdrawal to the same address must not be read as this one's.
 * The amount only ever bounds a withdrawal from above, because the gas comes
 * off the payout; a swap has no stated amount at all.
 */
export function spendMatches(target: OutboundTarget, spend: VaultSpend): boolean {
	if (target.to !== spend.recipient) return false;
	if (target.asset !== spend.asset) return false;
	if (spend.confirmedAtMs < target.timestampMs) return false;
	if (target.requested > 0n && spend.amount > target.requested) return false;
	return true;
}

/**
 * The spend that paid this transaction: the OLDEST match, so two withdrawals
 * to the same address are handed out in the order the bridge made them rather
 * than both claiming the newest.
 */
export function spendFor(
	target: OutboundTarget,
	spends: readonly VaultSpend[],
	taken: ReadonlySet<string> = new Set()
): VaultSpend | null {
	let best: VaultSpend | null = null;
	for (const spend of spends) {
		if (taken.has(spendKey(spend))) continue;
		if (!spendMatches(target, spend)) continue;
		if (!best || spend.confirmedAtMs < best.confirmedAtMs) best = spend;
	}
	return best;
}

/** What one outbound row is known by: a transaction's op, not the whole
 *  transaction, which may hold more than one. */
export function payoutKey(of: { txId: string; opIndex: number }): string {
	return `${of.txId}:${of.opIndex}`;
}

/** What one vault spend is known by. */
export function spendKey(spend: { blockNumber: number; txIndex: number }): string {
	return `${spend.blockNumber}:${spend.txIndex}`;
}

/** Where a payout out of Magi has got to. */
export type PayoutState = 'queued' | 'sent';

export const PAYOUT_LABELS: Record<PayoutState, string> = {
	queued: 'Sending to Ethereum',
	sent: 'Sent on Ethereum'
};

/** The state of one outbound payout, and whether it is taking too long. */
export function derivePayoutState(args: {
	target: OutboundTarget;
	spend?: VaultSpend | null;
	now?: number;
}): { state: PayoutState; slow: boolean } {
	const now = args.now ?? Date.now();
	if (args.spend) return { state: 'sent', slow: false };
	const waited = now - args.target.timestampMs;
	return { state: 'queued', slow: waited > PAYOUT_SLOW_MINUTES * 60_000 };
}
