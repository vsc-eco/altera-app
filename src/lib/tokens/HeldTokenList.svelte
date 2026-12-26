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
	import { customTokenIcon, customTokenCoin } from './customTokens';
	import { heldTokens, refreshHeldTokens, type HeldToken } from './heldTokens';
	import { popularTokens } from './popularTokens';
	import WaveLoading from '$lib/components/WaveLoading.svelte';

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
</script>

<div class="balances-list">
	{#if !ready && $heldTokens.loading}
		<div class="state">
			<WaveLoading size={32} />
		</div>
	{:else if tokens.length === 0}
		<p class="empty">No Magi tokens yet. Tokens you are sent, or that you mint, show up here.</p>
		<!-- An empty list answers "what do I have?" and leaves "what is there?"
		     unanswered: a reader who has never been sent a token has nowhere in
		     the wallet to learn that any exist. So the tab shows what most people
		     hold instead of nothing. Rows, not links: this says what is out
		     there, it does not start a purchase. Nothing renders while the counts
		     are being read, and nothing if they cannot be. -->
		{#await popularTokens() then popular}
			{#if popular.length}
				<p class="suggest-head">Most held on Magi</p>
				{#each popular as token (token.contractId)}
					<div class="balance-row suggest">
						<div class="row-icon">
							<img src={customTokenIcon(token.symbol)} alt="" />
						</div>
						<div class="row-info">
							<div class="name-row">
								<span class="coin-name">{token.label}</span>
								<span class="row-amount">
									{token.holders.toLocaleString('en-US')}
									{token.holders === 1 ? 'holder' : 'holders'}
								</span>
							</div>
							<span class="coin-sub">{token.name}</span>
						</div>
					</div>
				{/each}
			{/if}
		{/await}
	{:else}
		{#each tokens as token (token.contractId)}
			<div class="balance-row">
				<div class="row-icon">
					<img src={customTokenIcon(token.symbol)} alt="" />
				</div>
				<div class="row-info">
					<div class="name-row">
						<span class="coin-name">{token.label}</span>
						<span class="row-amount">{amountOf(token)}</span>
					</div>
					<span class="coin-sub">{token.name}</span>
				</div>
			</div>
		{/each}
	{/if}
</div>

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

	/* The suggestions are not holdings, and the list must not read as though
	   they were: the heading separates them, and the rows themselves are dimmed
	   so the eye reads what is above as the account's own. */
	.suggest-head {
		margin: 0.75rem 0 0.125rem;
		font-size: 0.75rem;
		font-weight: 600;
		letter-spacing: 0.02em;
		color: var(--dash-text-muted);
	}
	.balance-row.suggest {
		opacity: 0.8;
	}
	.balance-row.suggest .row-amount {
		font-weight: 500;
		color: var(--dash-text-muted);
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
