<!--
	The Ethereum half of a transaction that leaves Magi: where the payout is,
	what actually arrived, and the link to see it.
-->
<script lang="ts">
	import { ExternalLink } from '@lucide/svelte';
	import BasicCopy from '$lib/components/BasicCopy.svelte';
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { fromChainUnits } from '$lib/currency/chainAmount';
	import { coinForAsset } from '$lib/tokens/assetCoin.svelte';
	import { Coin } from '$lib/sendswap/utils/sendOptions';
	import { isVscTestnet } from '$lib/../client';
	import { PAYOUT_SLOW_MINUTES } from '$lib/magiTransactions/eth/ethPayout';
	import { CROSSCHAIN_ETA_MINUTES } from '$lib/stores/crosschainStore';
	import type { EthPayout } from '$lib/stores/ethPayoutStore';

	let { payout }: { payout: EthPayout } = $props();

	const explorerBase = isVscTestnet() ? 'https://sepolia.etherscan.io' : 'https://etherscan.io';
	const etherscanTx = $derived(payout.ethTxHash ? `${explorerBase}/tx/${payout.ethTxHash}` : null);
	const arrived = $derived.by(() => {
		if (!payout.amount) return null;
		// `true`: fromChainUnits hands back SMALLEST units, so CoinAmount has to
		// be told they are already shifted — without it a 36.8 USDC payout reads
		// as 36,836,488 USDC.
		const coin =
			payout.asset === 'usdc'
				? Coin.usdc
				: payout.asset === 'eth'
					? Coin.eth
					: coinForAsset(payout.asset);
		try {
			return new CoinAmount(fromChainUnits(payout.amount, coin), coin, true);
		} catch {
			return null;
		}
	});
</script>

<div class="payout section">
	<h3>On Ethereum</h3>
	{#if payout.state === 'sent'}
		<p class="line">
			{#if arrived}{arrived.toPrettyString()} arrived at{:else}Paid to{/if}
			<BasicCopy value={payout.to} />
		</p>
		<p class="note">
			The bridge's network fee is already off this amount — it is what the address received.
		</p>
	{:else}
		<p class="line">
			On its way to <BasicCopy value={payout.to} />
		</p>
		<p class="note">
			{#if payout.slow}
				This has been waiting over {PAYOUT_SLOW_MINUTES} minutes. The swap itself is done and the funds
				are held by the bridge; the payout is queued and will go out. Nothing is lost.
			{:else}
				Magi has done its part. The bridge now pays the address out of its Ethereum vault, usually
				within {CROSSCHAIN_ETA_MINUTES} minutes.
			{/if}
		</p>
	{/if}
	{#if etherscanTx}
		<a href={etherscanTx} target="_blank" rel="noreferrer">
			Etherscan<ExternalLink />
		</a>
	{/if}
</div>

<style>
	.line {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		flex-wrap: wrap;
	}
	.note {
		color: var(--dash-text-secondary);
		font-size: var(--text-sm, 0.85rem);
		margin-top: 0.25rem;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		margin-top: 0.4rem;
	}
</style>
