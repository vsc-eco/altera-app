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
	import {
		customTokenIcon,
		customTokenCoin,
		fetchTokenRegistry,
		type TokenRegistryEntry
	} from './customTokens';
	import { heldTokens, refreshHeldTokens, type HeldToken } from './heldTokens';
	import { popularTokens } from './popularTokens';
	import { rereads } from './rereads';
	import Button from '$lib/ui/Button.svelte';
	import WaveLoading from '$lib/components/WaveLoading.svelte';
	import StakeDialog, { type StakeToken } from '$lib/staking/StakeDialog.svelte';
	import { stakingOf } from '$lib/staking/lookup.svelte';
	import { stakeLabel } from '$lib/staking/staking';
	import Notice from '$lib/ui/Notice.svelte';

	type Props = {
		did: string;
		/** Show every Magi token there is, not only the ones this account
		 *  holds. The holdings stay at the top; the rest follow, dimmed. */
		all?: boolean;
	};
	let { did, all = false }: Props = $props();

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

	/* Every token the indexer knows, for "Show all". Fetched only once that is
	   switched on, and kept after it is switched off again so flipping back is
	   instant. `fetchTokenRegistry` caches and never throws: an indexer that
	   will not answer leaves the holdings on screen by themselves. */
	let registry = $state<TokenRegistryEntry[]>([]);
	$effect(() => {
		if (!all || registry.length) return;
		fetchTokenRegistry().then((r) => (registry = r));
	});

	/** The holdings, then — with `all` — every other token, by symbol. `held`
	 *  is carried rather than read off `raw`, because a token held only staked
	 *  has a raw balance of 0 and is still the reader's own. */
	const rows = $derived.by((): { token: HeldToken; held: boolean }[] => {
		const mine = tokens.map((token) => ({ token, held: true }));
		if (!all) return mine;
		const have = new Set(tokens.map((t) => t.contractId));
		const rest = registry
			.filter((t) => !have.has(t.contractId))
			.sort((a, b) => a.label.localeCompare(b.label))
			.map((t) => ({ token: { ...t, raw: 0 }, held: false }));
		return [...mine, ...rest];
	});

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
	{:else if rows.length === 0}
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
							<img src={customTokenIcon(token.symbol, token.contractId)} alt="" />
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
		<!-- The row links to this token's history. An anchor and not a click
		     handler, so it opens in a new tab and shows its target on hover like
		     any other link; the Stake button stays OUTSIDE it, because a button
		     inside an anchor is neither valid nor operable. -->
		{#each rows as row (row.token.contractId)}
			{@const token = row.token}
			<div class="balance-row" class:unheld={!row.held}>
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- fixed route, token in the query -->
				<a class="row-link" href="/transactions?contract={token.contractId}">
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
				</a>
				{#if row.held && label(token)}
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

	/* The link fills the row so the whole of it is the target, except the
	   Stake button beside it. Colour and underline come from the row, not the
	   browser's link default. */
	.row-link {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex: 1;
		min-width: 0;
		color: inherit;
		text-decoration: none;
		border-radius: 8px;
	}
	.row-link:hover .coin-name,
	.row-link:focus-visible .coin-name {
		text-decoration: underline;
	}
	.row-link:focus-visible {
		outline: 2px solid var(--alt-tx-2);
		outline-offset: 2px;
	}

	/* A token the reader does not hold: there to be found, not to be read as a
	   balance. Same treatment as the suggestions below an empty list. */
	.balance-row.unheld {
		opacity: 0.65;
	}
	.balance-row.unheld .row-amount {
		font-weight: 500;
		color: var(--dash-text-muted);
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
