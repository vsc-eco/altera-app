<script lang="ts">
	import Party from '../tds/Party.svelte';
	import Status from '../tds/Status.svelte';
	import EthPayoutStatus from '../tds/EthPayoutStatus.svelte';
	import EthPayoutSection from './EthPayoutSection.svelte';
	import { ethPayoutStore } from '$lib/stores/ethPayoutStore';
	import { payoutKey } from '$lib/magiTransactions/eth/ethPayout';
	import Amount from '../tds/Amount.svelte';
	import Type from '../tds/Type.svelte';
	import { ExternalLink, X } from '@lucide/svelte';
	import StatusView from './StatusView.svelte';
	import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
	import Clipboard from '$lib/zag/Clipboard.svelte';
	import { CoinAmount, formatUsd, type UnkCoinAmount } from '$lib/currency/CoinAmount';
	import { untrack, type Snippet } from 'svelte';
	import { getAuth } from '$lib/auth/store';
	import { checkOpStatus } from './checkStatus';
	import {
		formatOpType,
		getTimestamp,
		type TransactionInter,
		type TransactionOpType
	} from '$lib/stores/txStores';
	import moment from 'moment';
	import { addNotification, type Notification } from '$lib/Topbar/notifications';
	import { getHiveAssetName, getHbdAssetName } from '../../../../../client';
	import { numberFormatLanguage, getVscExplorerTxUrl, getHiveExplorerTxUrl } from '$lib/constants';
	import { getAccountNameFromDid } from '$lib/getAccountName';
	import { coinForAsset } from '$lib/tokens/assetCoin.svelte';
	import PopupTitleRow from './PopupTitleRow.svelte';

	type Props = {
		tx: TransactionInter;
		op: TransactionOpType;
		ledgerIndex?: number;
		/** The account the table lists; defaults to the signed-in one.
		 *  Incoming/outgoing is relative to it. */
		viewDid?: string;
		onRowClick: (op: [string, number], content: () => ReturnType<Snippet>) => void;
	};
	let { tx, op, ledgerIndex, viewDid, onRowClick }: Props = $props();
	const ownDid = $derived(getAuth()().value?.did ?? '');
	const did = $derived(viewDid ?? ownDid);
	// Status flips feed the signed-in user's bell, so only for their own rows.
	const isOwnAccount = $derived(did === ownDid);
	const {
		ledger,
		anchr_height: block_height,
		timestamp,
		status
		// TODO: change to pending once it's not useful to differentiate for testing
	} = $derived({
		...tx,
		status: tx.status === 'UNCONFIRMED' ? 'unconfirmed' : tx.status,
		timestamp: getTimestamp(tx)
	});
	const { data } = $derived(op);
	const {
		from,
		to,
		coinAmount: amount,
		type: t,
		memo,
		memoNoId
	}: Omit<NonNullable<typeof ledger>[number], 'memo'> & {
		coinAmount: UnkCoinAmount;
		memo: URLSearchParams | null;
		memoNoId: URLSearchParams | null;
	} = $derived.by(() => {
		const source = ledger && ledgerIndex ? ledger[ledgerIndex] : data;
		const memo = source.memo ? new URLSearchParams(data.memo) : null;
		const memoNoId = memo ? new URLSearchParams(memo) : null;
		memoNoId?.delete('altera_id');
		if (ledger == null || ledgerIndex == undefined) {
			return {
				...data,
				memo: memo,
				memoNoId: memoNoId,
				// `coinForAsset`, not the static `Coin` table: a custom token's
				// symbol is not in it, so a STARPRO transfer rendered as "UNK"
				// with 3 decimals instead of the token's own.
				coinAmount: new CoinAmount(
					data.amount,
					coinForAsset(data.asset),
					typeof data.amount == 'number' // whether the number is preshifted (i.e. int without decimal)
				),
				type: op.type
			};
		} else {
			const out = ledger[ledgerIndex];
			return {
				...out,
				memo: memo,
				memoNoId: memoNoId,
				coinAmount: new CoinAmount(out.amount, coinForAsset(out.asset), true)
			};
		}
	});
	// $inspect(status);

	/**
	 * A withdrawal through the EVM bridge is not over when Magi confirms it:
	 * the bridge still has to pay out of its Ethereum vault. Undefined for
	 * every other row, which is almost all of them.
	 */
	const payout = $derived($ethPayoutStore[payoutKey({ txId: tx.id, opIndex: op.index ?? 0 })]);

	const statusStore = $derived(
		tx.isPending ||
			['CONFIRMED', 'FAILED'].includes(tx.status) ||
			moment().diff(moment(getTimestamp(tx)), 'days') > 1
			? null
			: checkOpStatus(tx.id, tx.status)
	);

	$effect(() => {
		if (!statusStore) return;
		return untrack(() => statusStore).subscribe((status) => {
			if (tx.status !== status) {
				tx = { ...tx, status };
				if (untrack(() => isOwnAccount) && ['CONFIRMED', 'FAILED'].includes(status)) {
					if (!tx.ops) return;
					for (const op of tx.ops) {
						if (!op) return;
						const fromYou = op.data.from === did;
						const notification: Notification = fromYou
							? {
									to: op.data.to,
									type: op.type ?? tx.type,
									timestamp: getTimestamp(tx),
									read: false,
									status: tx.status
								}
							: {
									from: op.data.from,
									type: op.type ?? tx.type,
									timestamp: getTimestamp(tx),
									read: false,
									status: tx.status
								};
						addNotification(tx.id, notification);
					}
				}
			}
		});
	});

	const otherAccount = $derived(
		!from
			? to
			: to == from
				? t.includes('unstake')
					? from!
					: t.includes('stake')
						? to!
						: to!
				: to == did
					? from!
					: to!
	);
	let inUsd = $state(0);
	$effect(() => {
		amount.convertTo(Coin.usd, Network.lightning).then((amount) => {
			inUsd = amount.toNumber();
		});
	});

	/**
	 * Protocol (magi) fee legs of this transaction: ledger transfers whose
	 * destination is `pendulum:nodes` — the pool sends the protocol fee
	 * there on every swap. Summed per asset (a two-hop swap can pay fees
	 * in two assets). The LP fee never appears in the ledger — it stays in
	 * the pool and is implicit in the exchange rate — so the popup labels
	 * that explicitly rather than under-reporting the total cost.
	 */
	const protocolFees: UnkCoinAmount[] = $derived.by(() => {
		// A deposit pays no protocol fee. A swap paid from the Hive wallet is one
		// Hive transaction holding the deposit AND the swap, so the swap's fee
		// legs share the deposit row's ledger; they belong on the swap's row only.
		if (t === 'deposit') return [];
		// Plain object, not Map — this is ephemeral local accumulation inside
		// a $derived, not reactive state (svelte/prefer-svelte-reactivity).
		const sums: Record<string, number> = {};
		for (const entry of tx.ledger ?? []) {
			if (!entry || entry.to !== 'pendulum:nodes') continue;
			const assetKey = String(entry.asset ?? '').split('_')[0];
			sums[assetKey] = (sums[assetKey] ?? 0) + Number(entry.amount ?? 0);
		}
		return Object.entries(sums).map(
			([assetKey, total]) =>
				new CoinAmount(total, Coin[assetKey as keyof typeof Coin] || Coin.unk, true)
		);
	});

	function handleTrigger() {
		onRowClick([tx.id, op.index], thisRowContent);
	}
	function handleKeydown(e: KeyboardEvent) {
		if (e.key === ' ' || e.key === 'Enter') {
			handleTrigger();
			e.preventDefault();
		}
	}
	function prettyWithDisplayUnit(amt: UnkCoinAmount): string {
		const isNegative = amt.amount < 0;
		const n = Math.abs(amt.amount) / 10 ** amt.coin.decimalPlaces;
		const formatter = new Intl.NumberFormat(numberFormatLanguage, {
			useGrouping: true,
			minimumFractionDigits: amt.coin.decimalPlaces
		});
		const unit =
			amt.coin.value === Coin.hive.value
				? getHiveAssetName()
				: amt.coin.value === Coin.hbd.value
					? getHbdAssetName()
					: amt.coin.unit;
		return `${isNegative ? '-' : ''}${formatter.format(n)} ${unit}`;
	}
	const direction: 'incoming' | 'outgoing' | 'swap' = $derived.by(() => {
		if (to === from) {
			if (t.includes('stake') || t.includes('unstake')) {
				return 'swap';
			}
			if (t.includes('withdraw')) {
				return 'outgoing';
			}
			if (t.includes('transfer')) {
				return 'swap';
			}
			return 'incoming';
		}
		// A consensus unstake has from=you, to=node — but the HIVE comes back to
		// YOU, so it's incoming (+), not outgoing (−) like a send.
		if (t.includes('unstake')) {
			return 'incoming';
		}
		if (to == did) {
			return 'incoming';
		}
		return 'outgoing';
	});
</script>

<tr
	data-tx-id={tx.id}
	tabindex="0"
	onclick={handleTrigger}
	onkeydown={handleKeydown}
	class="clickable-row"
>
	<td class="date">{moment(timestamp).format('MMM DD')}</td>
	<Party account={from} />
	<Party account={to} memo={memoNoId?.get('msg') ?? undefined} />
	{#if payout}
		<EthPayoutStatus {payout} />
	{:else}
		<Status {status} {tx} opIndex={op.index} />
	{/if}
	<Amount {amount} {direction} />
	<Type {direction} {t} />
</tr>

{#snippet thisRowContent()}
	<PopupTitleRow title={formatOpType(t)} status={tx.status} {tx} opIndex={op.index} />
	<p class="popup-subtitle">
		{moment(timestamp).format('MMM DD, YYYY [at] H:mm')}
		{#if otherAccount}
			·
			{#if direction === 'incoming'}
				Received from {getAccountNameFromDid(otherAccount)}
			{:else if direction === 'outgoing'}
				Sent to {getAccountNameFromDid(otherAccount)}
			{:else}
				{getAccountNameFromDid(otherAccount)}
			{/if}
		{/if}
	</p>
	<div class="amount">
		{prettyWithDisplayUnit(amount)}
		<span class="approx-usd">
			Approx. {formatUsd(inUsd)}
		</span>
	</div>

	<StatusView
		anchor_ts={timestamp}
		memo={memo?.toString().trim() || undefined}
		{from}
		{to}
		{status}
		{block_height}
	/>
	<div class="sections">
		{#if memo}
			<div class="memo section">
				<h3>Memo</h3>
				<p>{memo.get('msg') ?? data.memo}</p>
			</div>
		{/if}
		{#if protocolFees.length > 0}
			<div class="fees section">
				<h3>Fees</h3>
				<div class="fee-rows">
					{#each protocolFees as fee (fee.coin.value)}
						<div class="fee-row">
							<span class="fee-row-label">Protocol fee</span>
							<span>{prettyWithDisplayUnit(fee)}</span>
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
				{#if to.slice(0, 5) === 'hive:' && from.slice(0, 5) === 'hive:'}
					<a href={getHiveExplorerTxUrl(tx.id)} target="_blank" rel="noreferrer">
						Hive Block Explorer<ExternalLink /></a
					>
				{/if}
			</div>
		</div>
	</div>
{/snippet}

<style>
	tr:hover,
	tr {
		cursor: pointer;
		transition: background-color 1s;
		animation: highlight-in 1s both;
	}

	.amount {
		font-size: var(--text-4xl);
		margin: 0.75rem 0 0;
	}
	.approx-usd {
		display: block;
		text-wrap: wrap;
		color: var(--dash-text-muted);
		font-size: var(--text-sm);
		margin-top: 0.25rem;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
	}
	a :global(svg) {
		width: 16px;
	}

	.popup-subtitle {
		margin: 0;
		font-size: 0.8rem;
		color: var(--dash-text-muted);
	}

	.section h3 {
		font-size: var(--text-sm);
		font-weight: 600;
		margin-top: 0;
	}
	.memo p {
		/* min-height: 2rem; */
		display: flex;
		padding-top: 0.25rem;
		word-wrap: break-word;
		overflow-wrap: break-word;
		word-break: break-word; /* This tries to break at word boundaries first */
		white-space: pre-wrap;
		max-width: 100%;
	}
	.misc.section {
		display: flex;
		flex-wrap: wrap;
		gap: 1rem;
	}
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
		justify-content: space-between;
		/* align-items: stretch; */
		flex: 1;
		gap: 0.5rem;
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

	.links-disabled a {
		pointer-events: none;
		color: var(--dash-text-muted) !important;
		text-decoration: none !important;
		filter: grayscale(50%);
	}

	.date {
		color: var(--dash-text-secondary);
		white-space: nowrap;
		min-width: 4rem;
	}
</style>
