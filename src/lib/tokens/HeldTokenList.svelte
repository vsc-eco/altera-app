<!--
	The Magi custom tokens an account holds, in the Assets card's "Custom" tab.

	Deliberately NOT `customTokenBalances`: that store is built from the DEX
	pool registry, so it can only report tokens that have a pool. A holding is
	not a swap — 3SP has no pool and the reader still owns it — so this reads
	the balance rows directly (`heldTokens`) and shows whatever came back.

	Rows mirror `AccBalance` so the two tabs read as one list with a divider
	between groups rather than as two different designs.
-->
<script lang="ts">
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { onMount } from 'svelte';
	import { customTokenIcon, customTokenCoin } from './customTokens';
	import { heldTokens, refreshHeldTokens, type HeldToken } from './heldTokens';
	import { rereads } from './rereads';
	import Button from '$lib/ui/Button.svelte';
	import WaveLoading from '$lib/components/WaveLoading.svelte';
	import StakeDialog, { type StakeToken } from '$lib/staking/StakeDialog.svelte';
	import { stakingOf } from '$lib/staking/lookup.svelte';
	import { stakeLabel } from '$lib/staking/staking';
	import Notice from '$lib/ui/Notice.svelte';

	type Props = {
		did: string;
	};
	let { did }: Props = $props();

	$effect(() => {
		if (did) refreshHeldTokens(did);
	});

	/** The holding, formatted to the token's own decimals. A custom token is
	 *  not always 3dp — LASSECASH is 8 — and the shared `CoinAmount` path is
	 *  what keeps this from drifting from the transfer flow's arithmetic. */
	function amountOf(token: HeldToken): string {
		const coin = customTokenCoin({ ...token, poolContractId: '', routerRegistered: false });
		return new CoinAmount(token.raw, coin, true).toPrettyString();
	}

	/* Only treat the list as empty once a fetch for THIS did has finished.
	   Keyed on `did` too, so switching account shows the spinner again rather
	   than flashing the previous account's "no tokens". */
	const ready = $derived($heldTokens.loaded && $heldTokens.did === did);
	const tokens = $derived(ready ? $heldTokens.tokens : []);

	/** Which of them have staking. Nothing shows until that is known. */
	const ids = $derived(tokens.map((t) => t.contractId).join());
	const staking = stakingOf(() => ids);
	const reread = rereads(() => {
		refreshHeldTokens(did);
		staking.look();
	});
	let open = $state<StakeToken | null>(null);
	const label = (t: HeldToken) => stakeLabel(staking.found, t, did);

	onMount(() => {
		const timer = setInterval(
			() => ($heldTokens.failed || $heldTokens.noStakes) && refreshHeldTokens(did),
			15_000
		);
		return () => clearInterval(timer);
	});
</script>

<div class="balances-list">
	{#if $heldTokens.failed || $heldTokens.noStakes || staking.failed}
		<Notice
			tone="warn"
			title={$heldTokens.failed
				? 'Your Magi tokens cannot be read right now.'
				: 'Staking cannot be read right now.'}
		>
			They are safe on Magi, only the list does not answer. It is asked again by itself.
		</Notice>
	{/if}
	{#if !ready && $heldTokens.failed}
		<!-- The notice says it. -->
	{:else if !ready && $heldTokens.loading}
		<div class="state">
			<WaveLoading size={32} />
		</div>
	{:else if tokens.length === 0}
		<p class="empty">No Magi tokens yet. Tokens you are sent, or that you mint, show up here.</p>
	{:else}
		{#each tokens as token (token.contractId)}
			<div class="balance-row">
				<div class="row-icon">
					<img src={customTokenIcon(token.symbol, token.contractId)} alt="" />
				</div>
				<div class="row-info">
					<div class="name-row">
						<span class="coin-name">{token.label}</span>
						<span class="row-amount">{amountOf(token)}</span>
					</div>
					<span class="coin-sub">{token.name}</span>
				</div>
				{#if label(token)}
					<Button variant="soft" onclick={() => (open = token)}>{label(token)}</Button>
				{/if}
			</div>
		{/each}
	{/if}
</div>

<StakeDialog bind:token={open} onchange={reread} />

<style lang="scss">
	.balances-list {
		display: flex;
		flex-direction: column;
	}

	.balance-row {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.625rem 0;
		border-bottom: 1px solid var(--dash-divider);
	}
	.balance-row:last-child {
		border-bottom: none;
	}

	.row-icon {
		width: 36px;
		height: 36px;
		border-radius: 50%;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}
	.row-icon img {
		width: 36px;
		height: 36px;
		border-radius: 50%;
	}

	.row-info {
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
		flex: 1;
		min-width: 0;
	}

	.name-row {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 0.125rem 0.5rem;
		min-width: 0;
	}

	.coin-name {
		font-size: 0.875rem;
		font-weight: 600;
		color: var(--dash-text-primary);
		display: flex;
		align-items: center;
		gap: 0.25rem;
		min-width: 0;
	}
	.coin-sub {
		font-size: 0.75rem;
		color: var(--dash-text-muted);
		font-weight: 400;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.row-amount {
		font-size: 0.85rem;
		font-weight: 600;
		color: var(--dash-text-primary);
		white-space: nowrap;
		flex-shrink: 0;
	}

	.state {
		display: flex;
		justify-content: center;
		padding: 1.25rem 0;
	}
	.empty {
		color: var(--alt-mut);
		font-size: 14px;
		margin: 0.5rem 0;
	}
</style>
