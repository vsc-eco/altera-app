<script lang="ts">
	/**
	 * What this wallet has already sent and is still waiting on, and the
	 * question that stands in the way of sending another.
	 *
	 * Two jobs, one component, because they are two halves of the same fact:
	 *
	 *  - a status row per pending send ("Arriving on Magi in about 12 minutes"),
	 *    with its Etherscan link, so the wait is visible instead of being
	 *    guessed at. This is the part that stops most resends;
	 *  - when the user presses send with one still pending, the screen asks
	 *    before it signs. Cancel is the prominent button and the one Escape-like
	 *    reflexes land on; "Send another anyway" is the plain one. The user is
	 *    never actually blocked — the guard is a localStorage note, it knows
	 *    nothing about other devices, and it must not be the reason a deposit
	 *    cannot be made.
	 *
	 * The parent owns the decision: it asks for `asking` when its own send
	 * handler finds pending entries, and acts on `onsendanyway`.
	 */
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { Coin } from '$lib/sendswap/utils/sendOptions';
	import { Notice } from '$lib/ui';
	import PillButton from '$lib/PillButton.svelte';
	import { etherscanTxUrl } from '$lib/magiTransactions/eth/bridgeDeposit';
	import {
		clearPendingDeposit,
		minutesLeft,
		minutesSince,
		type PendingEvmDeposit
	} from '$lib/magiTransactions/eth/pendingDeposits';

	let {
		pending,
		asking = false,
		onsendanyway,
		oncancel
	}: {
		/** This wallet's pending sends, newest first (`pendingForWallet`). */
		pending: PendingEvmDeposit[];
		/** The user pressed send with one of them still in flight. */
		asking?: boolean;
		onsendanyway?: () => void;
		oncancel?: () => void;
	} = $props();

	/**
	 * Re-read the clock every 30 s so "in about 12 minutes" is not the number
	 * the page happened to open with. One timer for every row.
	 */
	let now = $state(Date.now());
	$effect(() => {
		const t = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(t);
	});

	const newest = $derived(pending[0]);

	/** The amount as it was typed, in whichever bridge asset it was. */
	function amountText(entry: PendingEvmDeposit): string {
		const coin = entry.asset === Coin.usdc.value ? Coin.usdc : Coin.eth;
		return new CoinAmount(entry.amount, coin, true).toString();
	}

	function waitText(entry: PendingEvmDeposit): string {
		const left = minutesLeft(entry, now);
		if (left <= 0) return 'Arriving on Magi any minute now';
		return `Arriving on Magi in about ${left} minute${left === 1 ? '' : 's'}`;
	}

	function sentText(entry: PendingEvmDeposit): string {
		const mins = minutesSince(entry, now);
		if (mins < 1) return 'sent just now';
		return `sent ${mins} minute${mins === 1 ? '' : 's'} ago`;
	}
</script>

{#if pending.length > 0}
	<div class="pending-evm" data-testid="pending-evm-deposits">
		{#if asking && newest}
			<Notice
				tone="warn"
				title="You already have one of these in progress."
				hint="It was signed on Ethereum and the bridge has not credited it yet. Sending another does not make the first arrive sooner: both go through, and if this is a swap from a small pool the second can miss its minimum and come back to your Ethereum address minus fees."
			>
				{amountText(newest)}
				{newest.kind === 'swap' ? 'swap' : 'deposit'}
				{sentText(newest)}, tx
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external Etherscan link, not an app route -->
				<a href={etherscanTxUrl(newest.txHash)} target="_blank" rel="noopener noreferrer"
					>{newest.txHash.slice(0, 10)}…</a
				>. It usually takes about 30 minutes. Send another anyway?
				{#snippet actions()}
					<div class="ask-actions">
						<PillButton theme="secondary" styleType="invert" onclick={() => oncancel?.()}>
							Cancel
						</PillButton>
						<PillButton theme="secondary" styleType="outline" onclick={() => onsendanyway?.()}>
							Send another anyway
						</PillButton>
					</div>
				{/snippet}
			</Notice>
		{/if}
		<ul class="rows">
			{#each pending as entry (entry.txHash)}
				<li>
					<span class="wait">{waitText(entry)}</span>
					<span class="detail">
						{amountText(entry)}
						{entry.kind === 'swap' ? 'swap' : 'deposit'}, {sentText(entry)} ·
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external Etherscan link, not an app route -->
						<a href={etherscanTxUrl(entry.txHash)} target="_blank" rel="noopener noreferrer"
							>{entry.txHash.slice(0, 10)}…</a
						>
					</span>
					<button
						type="button"
						class="dismiss"
						onclick={() => clearPendingDeposit(entry.txHash)}
						title="I have this one, stop reminding me"
					>
						Dismiss
					</button>
				</li>
			{/each}
		</ul>
	</div>
{/if}

<style lang="scss">
	.pending-evm {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		box-sizing: border-box;
	}
	.ask-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.rows {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		li {
			display: flex;
			flex-wrap: wrap;
			align-items: baseline;
			gap: 0.25rem 0.5rem;
			font-size: 0.85rem;
		}
	}
	.wait {
		font-weight: 600;
		flex: 1 1 100%;
	}
	.detail {
		opacity: 0.7;
	}
	.dismiss {
		margin-left: auto;
		background: none;
		border: none;
		padding: 0;
		font: inherit;
		font-size: 0.8rem;
		opacity: 0.6;
		cursor: pointer;
		text-decoration: underline;
		color: inherit;
		&:hover {
			opacity: 1;
		}
	}
</style>
