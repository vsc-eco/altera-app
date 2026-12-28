<script lang="ts">
	import {
		getTimestamp,
		type TransactionInter,
		type TransactionOpType
	} from '$lib/stores/txStores';
	import moment from 'moment';
	import type { Snippet } from 'svelte';
	import Type from '../tds/Type.svelte';
	import { ExternalLink } from '@lucide/svelte';
	import Clipboard from '$lib/zag/Clipboard.svelte';
	import Amount from '../tds/Amount.svelte';
	import Status from '../tds/Status.svelte';
	import EthPayoutStatus from '../tds/EthPayoutStatus.svelte';
	import EthPayoutSection from './EthPayoutSection.svelte';
	import { ethPayoutStore } from '$lib/stores/ethPayoutStore';
	import { payoutKey } from '$lib/magiTransactions/eth/ethPayout';
	import { CoinAmount, formatUsd, type UnkCoinAmount } from '$lib/currency/CoinAmount';
	import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
	import ContractId from '../tds/ContractId.svelte';
	import Party from '../tds/Party.svelte';
	import PopupTitleRow from './PopupTitleRow.svelte';
	import WaveLoading from '$lib/components/WaveLoading.svelte';
	import { hasuraQuery } from '$lib/indexer/query';
	import { getVscExplorerTxUrl, EVM_BRIDGE_CONTRACT_ID } from '$lib/constants';
	import {
		classifyContractOp,
		isAwaitingSettledAmount,
		swapEventHashCandidates,
		isBridgeMapOp,
		bridgeCreditFor
	} from './swapDisplay';
	import { loadSwapRefund, type SwapRefund } from './failureReason';
	import { fetchRemoveLiquidityEvent, type RemoveLiquidityEvent } from '$lib/indexer/poolQueries';
	import {
		coinForAsset,
		isNativeAssetName,
		loadCustomTokenCoins
	} from '$lib/tokens/assetCoin.svelte';

	type Props = {
		tx: TransactionInter;
		op: TransactionOpType;
		/** The account whose list this row is in. A bridge `map` is signed by the
		 *  bridge operator, so the credited account cannot be read off the tx. */
		viewDid?: string;
		onRowClick: (op: [string, number], content: () => ReturnType<Snippet>) => void;
	};
	let { tx, op, viewDid = undefined, onRowClick }: Props = $props();

	function handleTrigger() {
		onRowClick([tx.id, op.index], contractRowContent);
	}
	function handleKeydown(e: KeyboardEvent) {
		if (e.key === ' ' || e.key === 'Enter') {
			handleTrigger();
			e.preventDefault();
		}
	}

	// ── Payload parsing ─────────────────────────────────────────────────────
	// Parsed once and reused by swap / liquidity / fallback logic below.
	const parsedPayload = $derived.by(() => {
		try {
			return JSON.parse(op.data.payload ?? '') as Record<string, unknown>;
		} catch {
			return null;
		}
	});

	// ── Operation classification ────────────────────────────────────────────
	// Classify this contract call into one of: swap | add-liquidity | remove-liquidity | generic,
	// and normalise both swap payload formats. The pure logic lives in
	// swapDisplay.ts so the swap-amount decision (min_amount_out vs settled) is
	// unit-tested. The classification drives which amount/label/direction is used
	// for both the table row and the side-popup detail view.
	const classified = $derived(
		classifyContractOp(parsedPayload, op.data.action, op.data.intents?.length ?? 0)
	);
	const opKind = $derived(classified.opKind);
	const swapPayload = $derived(classified.swapPayload);

	const isSwap = $derived(swapPayload !== null);

	/**
	 * Protocol fee legs of a swap: ledger transfers to `pendulum:nodes`, summed
	 * per asset (a two-hop swap pays in two). The same figure the deposit row
	 * used to show for a swap paid from the Hive wallet, where the deposit and
	 * the swap share one transaction; it belongs here, on the swap.
	 */
	const protocolFees: UnkCoinAmount[] = $derived.by(() => {
		if (!isSwap) return [];
		const sums: Record<string, number> = {};
		for (const entry of tx.ledger ?? []) {
			if (!entry || entry.to !== 'pendulum:nodes') continue;
			const assetKey = String(entry.asset ?? '').split('_')[0];
			sums[assetKey] = (sums[assetKey] ?? 0) + Number(entry.amount ?? 0);
		}
		return Object.entries(sums).map(
			([assetKey, total]) => new CoinAmount(total, coinForAsset(assetKey), true)
		);
	});

	// An EVM bridge `map`: the deposit's amount lives in the proven L1
	// transaction, not in the payload, so this row's numbers come from the
	// settled swap event (both sides) or from the ledger credit (one side).
	const isBridgeMap = $derived(
		isBridgeMapOp(op.data.action, op.data.contract_id, EVM_BRIDGE_CONTRACT_ID)
	);
	const bridgeCredit = $derived(isBridgeMap ? bridgeCreditFor(tx.ledger, viewDid) : null);

	// For confirmed new-router swaps the only trustworthy output is the settled
	// `amount_out` from the indexer. The swap payload's `amount1` is just
	// `min_amount_out` (the slippage floor) — showing it as the received amount
	// under-reports the real fill, which is what caused "same tx, different
	// numbers minutes apart". The indexer can lag a few seconds behind
	// confirmation, so we POLL a handful of times instead of giving up after one
	// empty response, and we never display the floor in the meantime (see
	// `awaitingSettledAmount` / the loading copy below).
	let indexerAmountOut = $state.raw<{
		amount_out: number;
		asset_out: string;
		amount_in?: number;
		asset_in?: string;
	} | null>(null);
	// Acts as the current-tx token: stale polls (component reused for a new tx)
	// detect the change and bail without writing. A fresh mount (e.g. reopening
	// the popup later) resets this and re-polls, so a transient indexer miss
	// self-heals on the next open.
	let startedFetchTxId = '';
	$effect(() => {
		// A failed swap produces no settlement event — don't poll the indexer for it.
		// A bridge map polls the same table: when the deposit carried a swap
		// instruction the router settled it inside this very transaction, so the
		// event is keyed by this tx and carries BOTH sides of the trade.
		if (!isSwap && !isBridgeMap) return;
		if ((isSwap && !swapPayload?.isNewRouter) || tx.isPending || tx.status === 'FAILED') return;
		const thisTxId = tx.id;
		if (thisTxId === startedFetchTxId) return;
		startedFetchTxId = thisTxId;
		indexerAmountOut = null;

		const hashCandidates = swapEventHashCandidates(thisTxId, op.index);

		// ~15s of polling, backing off, before we conclude the indexer has no row.
		const delaysMs = [0, 1000, 2000, 4000, 8000];
		(async () => {
			for (const delay of delaysMs) {
				if (delay) await new Promise((r) => setTimeout(r, delay));
				if (startedFetchTxId !== thisTxId) return; // superseded by a newer tx
				const data = await hasuraQuery<{
					dex_pool_swap_events: Array<{
						amount_out: number;
						asset_out: string;
						amount_in: number;
						asset_in: string;
					}>;
				}>(
					`query GetSwapActualOutput($hashes: [String!]!) {
						dex_pool_swap_events(where: {indexer_tx_hash: {_in: $hashes}}, limit: 1) {
							amount_out
							asset_out
							amount_in
							asset_in
						}
					}`,
					{ hashes: hashCandidates }
				);
				if (startedFetchTxId !== thisTxId) return;
				const event = data?.dex_pool_swap_events?.[0];
				if (event) {
					indexerAmountOut = event;
					break;
				}
			}
		})();
	});

	// F9: a Hive-paid swap the router could not run went back to Hive in the
	// same transaction, which still confirms. Its own result says so
	// (`refunded`); without reading it the row showed a swap waiting forever for
	// a settled amount that never comes.
	let refund = $state.raw<SwapRefund | null>(null);
	let refundCheckedTxId = '';
	$effect(() => {
		if (!isSwap || !swapPayload?.isNewRouter || tx.isPending || tx.status !== 'CONFIRMED') return;
		const thisTxId = tx.id;
		if (thisTxId === refundCheckedTxId) return;
		refundCheckedTxId = thisTxId;
		refund = null;
		loadSwapRefund(thisTxId, tx.output, op.index)
			.then((r) => {
				if (refundCheckedTxId === thisTxId) refund = r;
			})
			.catch(() => {});
	});

	// True while a confirmed new-router swap's real output is still unknown — the
	// window in which we must NOT show min_amount_out. Drives the loading copy.
	const isFailedTx = $derived(tx.status === 'FAILED');
	const awaitingSettledAmount = $derived(
		!refund &&
			isAwaitingSettledAmount({
				isSwap,
				isNewRouter: !!swapPayload?.isNewRouter,
				isPending: tx.isPending,
				hasIndexerAmount: !!indexerAmountOut,
				isFailed: isFailedTx
			})
	);
	const refundedAmount = $derived(
		refund ? new CoinAmount(refund.amount, coinForAsset(refund.asset), true) : null
	);

	// ── Liquidity amounts ───────────────────────────────────────────────────
	// Custom tokens (LASSECASH, …) resolve through on-chain pool discovery;
	// without it they render as "UNK" with the wrong decimals.
	const coinFromAsset = coinForAsset;
	$effect(() => {
		const assets = [
			parsedPayload?.asset0,
			parsedPayload?.asset1,
			parsedPayload?.asset_in,
			parsedPayload?.asset_out
		].filter((a): a is string => typeof a === 'string');
		if (assets.some((a) => !isNativeAssetName(a))) loadCustomTokenCoins();
	});

	// Add-liquidity: both token amounts the user deposited into the pool.
	const liqAmount0 = $derived(
		opKind === 'add-liquidity' && parsedPayload
			? new CoinAmount(
					String(parsedPayload.amount0),
					coinFromAsset(String(parsedPayload.asset0)),
					true
				)
			: null
	);
	const liqAmount1 = $derived(
		opKind === 'add-liquidity' && parsedPayload
			? new CoinAmount(
					String(parsedPayload.amount1),
					coinFromAsset(String(parsedPayload.asset1)),
					true
				)
			: null
	);

	// Remove-liquidity: what the withdrawal actually paid out, from the indexer.
	// NOT from the ledger — a withdrawal's ledger holds only the sides native to
	// Hive, and holds each of them TWICE (pool out, user in), so `ledger[0]` and
	// `ledger[1]` were the two halves of one hop: every row read
	// "-1.347 HBD + 1.347 HBD" and the eth/btc side was never shown at all.
	// Until the event lands the row falls back to the LP tokens burned, which
	// the payload does state.
	let remLiqEvent = $state.raw<RemoveLiquidityEvent | null>(null);
	let remLiqFetchedTxId = '';
	$effect(() => {
		if (opKind !== 'remove-liquidity' || tx.isPending || tx.status === 'FAILED') return;
		const thisTxId = tx.id;
		if (thisTxId === remLiqFetchedTxId) return;
		remLiqFetchedTxId = thisTxId;
		remLiqEvent = null;
		const hashes = swapEventHashCandidates(thisTxId, op.index);
		// Same backoff as the swap settlement poll: ~15s before giving up.
		(async () => {
			for (const delay of [0, 1000, 2000, 4000, 8000]) {
				if (delay) await new Promise((r) => setTimeout(r, delay));
				if (remLiqFetchedTxId !== thisTxId) return; // superseded by a newer tx
				const event = await fetchRemoveLiquidityEvent(hashes);
				if (remLiqFetchedTxId !== thisTxId) return;
				if (event) {
					remLiqEvent = event;
					return;
				}
			}
		})();
	});
	const removeLiqAmount0 = $derived.by(() => {
		if (opKind !== 'remove-liquidity' || !remLiqEvent || !parsedPayload) return null;
		return new CoinAmount(remLiqEvent.amount0, coinFromAsset(String(parsedPayload.asset0)), true);
	});
	const removeLiqAmount1 = $derived.by(() => {
		if (opKind !== 'remove-liquidity' || !remLiqEvent || !parsedPayload) return null;
		return new CoinAmount(remLiqEvent.amount1, coinFromAsset(String(parsedPayload.asset1)), true);
	});
	const lpAmount = $derived(
		opKind === 'remove-liquidity' && parsedPayload ? String(parsedPayload.lp_amount) : null
	);

	// ── Swap amounts ────────────────────────────────────────────────────────
	// A bridge map whose settled swap event is in: the event is the only place
	// both sides exist, since the ETH paid in never touches the Magi ledger (it
	// lives in the bridge contract's own balances) and the payload has no amount.
	const bridgeSwap = $derived(
		isBridgeMap && indexerAmountOut?.asset_in && indexerAmountOut.amount_in != null
			? indexerAmountOut
			: null
	);

	const fromAmount = $derived.by(() => {
		if (bridgeSwap)
			return new CoinAmount(bridgeSwap.amount_in!, coinFromAsset(bridgeSwap.asset_in!), true);
		return isSwap && swapPayload
			? new CoinAmount(swapPayload.amount0, coinFromAsset(swapPayload.asset0), true)
			: null;
	});
	const amount = $derived.by(() => {
		if (bridgeSwap)
			return new CoinAmount(bridgeSwap.amount_out, coinFromAsset(bridgeSwap.asset_out), true);
		// Plain deposit, or a swap whose event has not been indexed: show what
		// the transaction actually credited this account.
		if (bridgeCredit)
			return new CoinAmount(bridgeCredit.amount, coinFromAsset(bridgeCredit.asset), true);
		if (isSwap && swapPayload) {
			if (indexerAmountOut && !tx.isPending) {
				return new CoinAmount(
					indexerAmountOut.amount_out,
					coinFromAsset(indexerAmountOut.asset_out),
					true
				);
			}
			return new CoinAmount(swapPayload.amount1, coinFromAsset(swapPayload.asset1), true);
		}
		// Add-liquidity: show first token amount as the primary display
		if (opKind === 'add-liquidity' && liqAmount0) return liqAmount0;
		// Remove-liquidity: the pool's first side, once the indexer states it
		if (opKind === 'remove-liquidity' && removeLiqAmount0) return removeLiqAmount0;
		// Generic: fall back to first intent limit
		const intents = op.data.intents;
		const amt = intents?.[0]?.args?.limit ?? '0';
		const coinVal = intents?.[0]?.args?.token ?? Coin.hive.value;
		return new CoinAmount(amt, Coin[coinVal.split('_')[0] as keyof typeof Coin] || Coin.hive, true);
	});

	// The slippage floor (min_amount_out) for a new-router swap — a meaningful
	// GUARANTEED MINIMUM to reassure the user while the exact settled amount is
	// still being fetched ("you'll receive at least X"). Null when there's no
	// protective floor (min_amount_out "0"), so we don't show "at least 0".
	const minReceived = $derived.by(() => {
		if (!isSwap || !swapPayload?.isNewRouter) return null;
		const floor = new CoinAmount(swapPayload.amount1, coinFromAsset(swapPayload.asset1), true);
		return floor.toNumber() > 0 ? floor : null;
	});

	let inUsd = $state(0);
	$effect(() => {
		// Don't price the slippage floor while the settled amount is still pending —
		// it would show a misleading USD value that then jumps once it resolves.
		if (awaitingSettledAmount) return;
		amount
			.convertTo(Coin.usd, Network.lightning)
			.then((a) => {
				inUsd = a.toNumber();
			})
			// Custom tokens have no price feed and the conversion rejects.
			.catch(() => {
				inUsd = 0;
			});
	});

	// ── Display type & direction ────────────────────────────────────────────
	const displayType: string = $derived.by(() => {
		if (bridgeSwap) return 'bridge swap';
		if (isBridgeMap) return 'bridge deposit';
		if (isSwap && refund) return 'swap refunded';
		if (isSwap) return 'swap';
		if (opKind === 'add-liquidity') return 'add liquidity';
		if (opKind === 'remove-liquidity') return 'remove liquidity';
		if (parsedPayload?.type) return String(parsedPayload.type).replace(/_/g, ' ');
		return op.data.action ?? op.type ?? 'call';
	});

	const direction: 'swap' | 'add-liquidity' | 'remove-liquidity' | 'contract' | 'incoming' =
		$derived.by(() => {
			if (bridgeSwap) return 'swap';
			// One side only: a credit, so show it green rather than as a "Limit:".
			if (bridgeCredit) return 'incoming';
			if (isSwap) return 'swap';
			if (opKind === 'add-liquidity') return 'add-liquidity';
			if (opKind === 'remove-liquidity') return 'remove-liquidity';
			return 'contract';
		});

	/** A call that may not take anything, like a stake: there is no amount to show. */
	const takesNothing = $derived(direction === 'contract' && amount.amount === 0);

	/**
	 * A swap settling on Ethereum is not over when Magi confirms it: the
	 * bridge still has to pay out of its vault. `ethPayoutStore` says where
	 * that is; undefined for every row that owes nothing on Ethereum, which is
	 * almost all of them.
	 */
	const payout = $derived($ethPayoutStore[payoutKey({ txId: tx.id, opIndex: op.index ?? 0 })]);

	const popupTitle = $derived(
		displayType
			.replace(/_/g, ' ')
			.replace(/\w\S*/g, (text) => text.charAt(0).toUpperCase() + text.substring(1).toLowerCase())
	);
</script>

<tr
	data-tx-id={tx.id}
	tabindex="0"
	onclick={handleTrigger}
	onkeydown={handleKeydown}
	class="clickable-row"
>
	<td class="date">{moment(getTimestamp(tx)).format('MMM DD')}</td>
	<!-- A contract call is signed by one account and addressed to a contract:
	     that is its From and its To. The signer is the transaction's first
	     required auth, which is the caller the contract itself sees. -->
	<Party account={tx.required_auths?.[0] ?? undefined} />
	<ContractId address={op.data.contract_id ?? ''} />
	{#if payout}
		<EthPayoutStatus {payout} />
	{:else}
		<Status status={tx.status} {tx} opIndex={op.index} />
	{/if}
	<Amount
		{amount}
		{fromAmount}
		{direction}
		pendingAmount={awaitingSettledAmount}
		failed={isFailedTx || !!refund}
		secondAmount={opKind === 'add-liquidity' ? liqAmount1 : removeLiqAmount1}
		lpInfo={lpAmount}
	/>
	<Type {direction} t={displayType} />
</tr>

{#snippet contractRowContent()}
	<PopupTitleRow title={popupTitle} status={tx.status} {tx} opIndex={op.index} />
	<p class="popup-subtitle">
		{moment(getTimestamp(tx)).format('MMM DD, YYYY [at] H:mm')}
		{#if op.data.from}
			· {op.data.from}{/if}
	</p>
	<div class="sections">
		<div class="amount">
			{#if isSwap && fromAmount}
				{fromAmount.toPrettyString()} →
				{#if isFailedTx || refund}
					<span class="none">-</span>
				{:else if awaitingSettledAmount}
					<span class="settling"><WaveLoading size={28} /></span>
				{:else}
					{amount.toPrettyString()}
				{/if}
			{:else if opKind === 'add-liquidity' && liqAmount0 && liqAmount1}
				{liqAmount0.toPrettyString()} + {liqAmount1.toPrettyString()}
			{:else if opKind === 'remove-liquidity' && removeLiqAmount0 && removeLiqAmount1}
				{removeLiqAmount0.toPrettyString()} + {removeLiqAmount1.toPrettyString()}
				{#if lpAmount}
					<span class="approx-usd">Burned {lpAmount} LP tokens</span>
				{/if}
			{:else if opKind === 'remove-liquidity' && lpAmount}
				{lpAmount} LP tokens
			{:else if !takesNothing}
				{amount.toPrettyString()}
			{/if}
			<span class="approx-usd">
				{#if isFailedTx}
					Failed - nothing was received.
				{:else if refund && refundedAmount}
					Refunded - the swap could not run, so {refundedAmount.toPrettyString()} went back to
					{refund.to.replace(/^hive:/, '')} on Hive.
				{:else if awaitingSettledAmount}
					Waiting for the network to report the settled amount…
					{#if minReceived}
						<span class="settle-floor">You'll receive at least {minReceived.toPrettyString()}.</span
						>
					{/if}
				{:else if !takesNothing}
					Approx. {formatUsd(inUsd)}
				{/if}
			</span>
		</div>
		{#if protocolFees.length > 0}
			<div class="fees section">
				<h3>Fees</h3>
				<div class="fee-rows">
					{#each protocolFees as fee, i (i)}
						<div class="fee-row">
							<span class="fee-row-label">Protocol fee</span>
							<span>{fee.toPrettyString()}</span>
						</div>
					{/each}
					<p class="fee-note">LP fee is included in the exchange rate.</p>
				</div>
			</div>
		{/if}
		{#if payout}
			<EthPayoutSection {payout} />
		{/if}
		<div class="tx-id section">
			<h3>Transaction Id</h3>
			<Clipboard value={tx.id} label="" disabled={tx.isPending && tx.id == 'UNK'} />
		</div>
		<div class="links section">
			<h3>External Links</h3>
			<div class={`links ${tx.isPending ? 'links-disabled' : ''}`}>
				<a href={getVscExplorerTxUrl(tx.id)} target="_blank" rel="noreferrer">
					VSC Block Explorer<ExternalLink /></a
				>
			</div>
		</div>
	</div>
{/snippet}

<style>
	.fee-rows {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		padding-top: 0.25rem;
	}
	.fee-row {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		font-size: var(--text-sm);
	}
	.fee-row-label {
		color: var(--dash-text-secondary);
	}
	.fee-note {
		margin: 0.15rem 0 0;
		font-size: var(--text-sm);
		color: var(--dash-text-muted);
		font-style: italic;
	}
	tr:hover,
	tr {
		cursor: pointer;
		transition: background-color 1s;
		animation: highlight-in 1s both;
	}
	.popup-subtitle {
		margin: 0;
		font-size: 0.8rem;
		color: var(--dash-text-muted);
	}
	.amount {
		font-size: var(--text-4xl);
		margin: 0;
	}
	.approx-usd {
		display: block;
		text-wrap: wrap;
		color: var(--dash-text-muted);
		font-size: var(--text-sm);
		margin-top: 0.25rem;
	}
	.settling {
		display: inline-flex;
		align-items: center;
		vertical-align: middle;
		color: var(--dash-text-muted);
	}
	.none {
		color: var(--dash-text-muted);
	}
	.settle-floor {
		display: block;
		margin-top: 0.2rem;
		color: var(--dash-text-secondary);
	}
	.date {
		color: var(--dash-text-secondary);
		white-space: nowrap;
		min-width: 4rem;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
	}
	a :global(svg) {
		width: 16px;
	}
	h3 {
		font-size: var(--text-sm);
		font-weight: 600;
		margin-top: 0;
	}
	.section {
		padding: 0.5rem;
		border-radius: 12px;
		position: relative;
		flex-shrink: 0;
		flex-basis: auto;
	}
	.sections {
		display: flex;
		flex-direction: column;
		/* align-items: stretch; */
		flex: 1;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}

	.links {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.links.section {
		display: inline;
	}

	.tx-id.section {
		margin-top: 0.75rem;
	}
</style>
