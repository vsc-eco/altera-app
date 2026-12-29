<script lang="ts">
	import Card from '$lib/cards/Card.svelte';
	import ChainResult from '$lib/magiTransactions/ChainResult.svelte';
	import TxDoneFooter from '$lib/sendswap/components/shared/TxDoneFooter.svelte';
	import { liquidityDraftStore } from '$lib/pools/liquidityStore';

	let { txId, onClose = () => {} }: { txId: string; onClose?: () => void } = $props();
	let settled = $state(false);
</script>

<h2>Add liquidity</h2>
<Card>
	{#if $liquidityDraftStore.selectedPool}
		<p class="sm-caption">Pool {$liquidityDraftStore.selectedPool.pair}</p>
		<p class="line">{$liquidityDraftStore.amount0Ca.toPrettyString()}</p>
		<p class="line">{$liquidityDraftStore.amount1Ca.toPrettyString()}</p>
	{/if}
	{#if txId}
		<p class="tx">Transaction: {txId}</p>
	{/if}
</Card>
<ChainResult {txId} done="Your liquidity is in the pool." bind:settled />

<TxDoneFooter enabled={settled} {onClose} />

<style>
	.sm-caption {
		color: var(--dash-text-muted);
	}
	.line {
		margin: 0.35rem 0;
	}
	.tx {
		margin-top: 0.75rem;
		word-break: break-all;
	}
</style>
