<!--
	A deposit or swap paid from Ethereum, and where it is right now.

	For about half an hour after it is signed there is NOTHING about it on
	Magi — no transaction to be a row of — and the list used to show exactly
	that: nothing. People read an empty list as a failure and sent it again
	(see $lib/stores/crosschainStore.ts). This row covers that window and then
	steps aside once the Magi transaction itself is in the list.

	Layout follows the spec: `From` is NOT an account — the sender is an
	Ethereum address, which belongs in the detail view, not in a column of
	Magi accounts — and `To` is the receiving account on its own chain.
-->
<script lang="ts">
	import moment from 'moment';
	import type { Snippet } from 'svelte';
	import { ExternalLink } from '@lucide/svelte';
	import BasicCopy from '$lib/components/BasicCopy.svelte';
	import Amount from '../tds/Amount.svelte';
	import Party from '../tds/Party.svelte';
	import Type from '../tds/Type.svelte';
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { fromChainUnits } from '$lib/currency/chainAmount';
	import { Coin } from '$lib/sendswap/utils/sendOptions';
	import { coinForAsset } from '$lib/tokens/assetCoin.svelte';
	import { isVscTestnet } from '$lib/../client';
	import { getVscExplorerTxUrl } from '$lib/constants';
	import {
		STATE_LABELS,
		STATE_SEQUENCE,
		isFinalState,
		type CrosschainState
	} from '$lib/magiTransactions/eth/crosschainStatus';
	import { CROSSCHAIN_ETA_MINUTES, type CrosschainRow } from '$lib/stores/crosschainStore';

	type Props = {
		row: CrosschainRow;
		onRowClick: (op: [string, number], content: () => ReturnType<Snippet>) => void;
	};
	let { row, onRowClick }: Props = $props();

	function coinOf(asset: string | undefined | null): Coin {
		const name = (asset ?? '').toLowerCase();
		if (name === 'usdc') return Coin.usdc;
		if (name === 'eth') return Coin.eth;
		return coinForAsset(name);
	}

	const inCoin = $derived(coinOf(row.asset));
	const paidIn = $derived(
		new CoinAmount(fromChainUnits(row.amount.toString(), inCoin), inCoin, true)
	);
	/**
	 * What came out: the payout once the bridge has made one, otherwise the
	 * minimum the swap was quoted at. Never a made-up number — a row with
	 * neither simply shows what was paid in.
	 */
	const outCoin = $derived(coinOf(row.payout?.asset ?? row.assetOut));
	const paidOut = $derived.by(() => {
		if (row.payout?.amount != null) {
			return new CoinAmount(fromChainUnits(String(row.payout.amount), outCoin), outCoin, true);
		}
		if (row.kind === 'swap' && row.minOut != null) {
			return new CoinAmount(fromChainUnits(row.minOut.toString(), outCoin), outCoin, true);
		}
		return null;
	});
	/** The quoted minimum is a floor, not a result: say so rather than imply it. */
	const outIsEstimate = $derived(row.payout?.amount == null);

	const explorerBase = isVscTestnet() ? 'https://sepolia.etherscan.io' : 'https://etherscan.io';
	const etherscanTx = $derived(row.txHash ? `${explorerBase}/tx/${row.txHash}` : null);

	const stateClass: Record<CrosschainState, string> = {
		'no-deposit': 'waiting',
		sent: 'working',
		'eth-failed': 'bad',
		'awaiting-finality': 'working',
		processing: 'working',
		'sending-to-hive': 'working',
		finished: 'good',
		refunding: 'warn',
		refunded: 'warn'
	};

	/** The steps this row walks, with the one it is on. A swap that pays out on
	 *  Magi never goes to Hive, so that step is only shown when it applies. */
	const steps = $derived(
		STATE_SEQUENCE.filter((s) => {
			if (s === 'no-deposit') return row.state === 'no-deposit';
			if (s === 'sending-to-hive') {
				return row.destChain === 'HIVE' || row.state === 'sending-to-hive' || !!row.payout;
			}
			return true;
		})
	);
	const stepIndex = $derived(steps.indexOf(row.state));

	/** Roughly how long is left of the ~30 minutes the bridge takes. */
	const minutesLeft = $derived(
		Math.max(0, CROSSCHAIN_ETA_MINUTES - Math.floor((Date.now() - row.timestampMs) / 60_000))
	);

	function handleTrigger() {
		onRowClick([`cc:${row.key}`, 0], rowContent);
	}
	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			handleTrigger();
		}
	}
</script>

{#snippet rowContent()}
	<span><h2>{row.kind === 'swap' ? 'Swap from Ethereum' : 'Deposit from Ethereum'}</h2></span>
	<div class="sections">
		<div class="amount section">
			{paidIn.toPrettyAmountString()}
			{inCoin.unit}
			{#if paidOut}
				<span class="arrow">→</span>
				{paidOut.toPrettyAmountString()}
				{outCoin.unit}
			{/if}
			{#if paidOut && outIsEstimate}
				<span class="approx">at least - the quoted minimum, not the settled amount</span>
			{/if}
		</div>

		<div class="section">
			<h3>Status</h3>
			<ol class="steps">
				{#each steps as step, i (step)}
					<li
						class:done={stepIndex >= 0 && i < stepIndex}
						class:current={step === row.state}
						class:final={step === 'finished' && row.state === 'finished'}
					>
						{STATE_LABELS[step]}
					</li>
				{/each}
			</ol>
			{#if row.state === 'refunding' || row.state === 'refunded'}
				<p class="warn">
					{STATE_LABELS[row.state]}{#if row.reason}: {row.reason}{/if}
				</p>
				<p class="muted">
					The swap could not run, so the bridge is sending the deposit back to the Ethereum address
					that paid it. Nothing is lost beyond the Ethereum fees.
				</p>
			{:else if row.state === 'eth-failed'}
				<p class="bad">The Ethereum transaction reverted, so nothing was deposited.</p>
			{:else if row.slow}
				<p class="warn">
					This is taking longer than usual. The bridge proves Ethereum blocks in batches and can
					fall behind; it will still be processed. Do NOT send it again - a second deposit is a
					second deposit, not a retry.
				</p>
			{:else if !isFinalState(row.state)}
				<p class="muted">
					A deposit from Ethereum takes about {CROSSCHAIN_ETA_MINUTES} minutes: Ethereum finality first,
					then the bridge proves the block and credits it.{#if minutesLeft > 0}
						About {minutesLeft} minutes left.{/if}
				</p>
			{/if}
		</div>

		<div class="section">
			<h3>Sender (Ethereum)</h3>
			<div class="copyable-text"><BasicCopy value={row.sender || 'unknown'} /></div>
		</div>

		{#if row.receiver}
			<div class="section">
				<h3>{row.kind === 'swap' ? 'Pays out to' : 'Credits'}</h3>
				<div class="copyable-text"><BasicCopy value={row.receiver} /></div>
			</div>
		{/if}

		{#if row.txHash}
			<div class="section">
				<h3>Ethereum transaction</h3>
				<div class="copyable-text"><BasicCopy value={row.txHash} /></div>
			</div>
		{/if}

		{#if row.mapTxId}
			<div class="section">
				<h3>Magi transaction</h3>
				<div class="copyable-text"><BasicCopy value={row.mapTxId} /></div>
			</div>
		{/if}

		<div class="links section">
			<h3>External Links</h3>
			<div class="links">
				{#if etherscanTx}
					<a href={etherscanTx} target="_blank" rel="noreferrer">
						Etherscan<ExternalLink />
					</a>
				{/if}
				{#if row.mapTxId}
					<a href={getVscExplorerTxUrl(row.mapTxId)} target="_blank" rel="noreferrer">
						VSC Block Explorer<ExternalLink />
					</a>
				{/if}
			</div>
		</div>
	</div>
{/snippet}

<tr
	data-tx-id={`cc:${row.key}`}
	tabindex="0"
	onclick={handleTrigger}
	onkeydown={handleKeydown}
	class="clickable-row"
>
	<td class="date">{moment(row.timestampMs).format('MMM DD')}</td>
	<!-- An Ethereum address is not a Magi account, so it is named, not shown
	     as one: the address itself is one click away in the detail view. -->
	<Party account={undefined} placeholder="Ethereum" />
	<Party account={row.receiver} />
	<td class="state">
		<span class="chip {stateClass[row.state]}">{STATE_LABELS[row.state]}</span>
	</td>
	{#if paidOut}
		<Amount
			amount={paidOut}
			direction="swap"
			fromAmount={paidIn}
			pendingAmount={outIsEstimate}
			failed={row.state === 'eth-failed'}
		/>
	{:else}
		<Amount amount={paidIn} direction="incoming" failed={row.state === 'eth-failed'} />
	{/if}
	<Type
		direction={row.kind === 'swap' ? 'swap' : 'incoming'}
		t={row.kind === 'swap' ? 'swap' : 'deposit'}
	/>
</tr>

<style>
	tr:hover,
	tr {
		cursor: pointer;
		transition: background-color 1s;
		animation: highlight-in 1s both;
	}
	h2 {
		margin-top: 0 !important;
	}
	.date {
		color: var(--dash-text-secondary);
		white-space: nowrap;
		min-width: 4rem;
	}
	.state {
		justify-content: center;
	}
	.chip {
		display: inline-block;
		padding: 0.15rem 0.5rem;
		border-radius: 999px;
		font-size: var(--text-xs, 0.72rem);
		line-height: 1.5;
		white-space: nowrap;
		border: 1px solid transparent;
	}
	.chip.working {
		background: var(--dash-accent-purple-light, rgba(111, 106, 248, 0.12));
		color: var(--dash-accent-purple, #6f6af8);
	}
	.chip.waiting {
		background: var(--dash-chip);
		color: var(--dash-text-secondary);
	}
	.chip.good {
		background: var(--dash-badge-green-bg, rgba(34, 197, 94, 0.15));
		color: var(--dash-badge-green-text, #22c55e);
	}
	.chip.bad {
		background: var(--dash-badge-red-bg, rgba(239, 68, 68, 0.15));
		color: var(--dash-badge-red-text, #ef4444);
	}
	.chip.warn {
		background: var(--dash-warn-bg, rgba(251, 191, 36, 0.12));
		color: var(--dash-warn-fg, #fbbf24);
	}
	.amount {
		font-size: var(--text-4xl);
		margin: 1rem 0;
	}
	.arrow {
		opacity: 0.6;
		margin: 0 0.25rem;
	}
	.approx {
		display: block;
		color: var(--dash-text-muted);
		font-size: var(--text-sm);
		margin-top: 0.5rem;
	}
	.steps {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		font-size: var(--text-sm);
	}
	.steps li {
		color: var(--dash-text-muted);
		padding-left: 1.2rem;
		position: relative;
	}
	.steps li::before {
		content: '○';
		position: absolute;
		left: 0;
	}
	.steps li.done {
		color: var(--dash-text-secondary);
	}
	.steps li.done::before {
		content: '●';
	}
	.steps li.current {
		color: var(--dash-text-primary);
		font-weight: 600;
	}
	.steps li.current::before {
		content: '◉';
		color: var(--dash-accent-purple, #6f6af8);
	}
	.steps li.final::before {
		color: var(--dash-badge-green-text, #22c55e);
	}
	p.muted {
		color: var(--dash-text-muted);
		font-size: var(--text-sm);
		line-height: 1.45;
	}
	p.warn {
		color: var(--dash-warn-fg, #fbbf24);
		font-size: var(--text-sm);
		line-height: 1.45;
	}
	p.bad {
		color: var(--dash-badge-red-text, #ef4444);
		font-size: var(--text-sm);
		line-height: 1.45;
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
		flex: 1;
		gap: 0.5rem;
	}
	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.links.section {
		display: inline;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
	}
	a :global(svg) {
		width: 16px;
	}
	.copyable-text {
		font-size: var(--text-sm);
		word-break: break-all;
	}
</style>
