<!--
	The wallet page's shared chrome: the account total, and the tab row that
	moves between Assets / Transactions / Transfer / Receive / Deposit /
	Withdraw.

	Applied from `(authed)/+layout.svelte` to every route in `WALLET_TABS`, so
	each of those pages renders only its own content and inherits this.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { accountBalance } from '$lib/stores/currentBalance';
	import { sumBalance } from '$lib/stores/balanceHistory';
	import { getAuth } from '$lib/auth/store';
	import { poolPositions, loadPoolPositions } from '$lib/stores/poolPositions';
	import { numberFormatLanguage } from '$lib/constants';
	import { WALLET_TABS, activeWalletTab } from './walletTabs';
	import { ChevronLeft, ChevronRight } from '@lucide/svelte';
	import { scrollEdges, type ScrollEdges } from '$lib/ui/scrollEdges';
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();

	/** Whether the tab row has tabs hidden off either end. They do not all
	 *  fit a phone, and a row that is cut off mid-word with nothing to say so
	 *  reads as a bug rather than as something you can swipe. */
	let tabEdges = $state<ScrollEdges>({ start: false, end: false });

	const active = $derived(activeWalletTab(page.url.pathname));

	/**
	 * The total is summed from the CURRENT balances, not from the last point
	 * of `accountBalanceHistory`.
	 *
	 * The history is only ever filled by `fetchAndStoreAccountBalances`, which
	 * runs inside the dashboard's Balance card. Nothing on these pages mounts
	 * it, so the history stays empty here and reading its last point reported
	 * a confident $0.00 over a wallet with money in it. `sumBalance` is what
	 * the history itself is built out of, so this is the same number by a
	 * shorter route — and it is the number the asset rows below add up to.
	 */
	let total = $state(0);
	$effect(() => {
		const bal = $accountBalance.bal;
		let live = true;
		sumBalance(bal).then((value) => {
			if (live) total = value;
		});
		return () => {
			live = false;
		};
	});

	const loading = $derived($accountBalance.loading);

	/** Split a dollar figure the way this header prints one: big dollars, small
	 *  cents. Shared by the wallet total and the pools total so the two line up
	 *  rather than being two different-looking numbers side by side. */
	function split(value: number) {
		const totalCents = Math.round(value * 100);
		return {
			dollars: Math.floor(totalCents / 100),
			cents: new Intl.NumberFormat(numberFormatLanguage, {
				minimumIntegerDigits: 2,
				maximumFractionDigits: 0
			}).format(totalCents % 100)
		};
	}
	const dollars = $derived(split(total).dollars);
	const cents = $derived(split(total).cents);

	/**
	 * What the account has in liquidity pools. Loaded here as well as by the
	 * card on the Assets tab; `loadPoolPositions` serves both from one read.
	 */
	const did = $derived(getAuth()().value?.did);
	$effect(() => {
		if (did && showWalletInfo) void loadPoolPositions(did);
	});
	/** Only this account's rows: between a switch and the next load the store
	 *  still holds the previous one's. */
	const poolsMine = $derived($poolPositions.did === did ? $poolPositions : undefined);
	const poolsLoading = $derived(!poolsMine || poolsMine.loading);
	const poolDollars = $derived(split(poolsMine?.totalUsd ?? 0).dollars);
	const poolCents = $derived(split(poolsMine?.totalUsd ?? 0).cents);

	/**
	 * Transactions can show ANOTHER account's history via `?account=`. The
	 * total is always the signed-in account's, so printing it over someone
	 * else's history would read as theirs. Hide it rather than explain it.
	 */
	const viewingOther = $derived(!!page.url.searchParams.get('account')?.trim());

	/** Assets is the tab the wallet total describes, so it is the only one
	 *  that shows it. */
	const showWalletInfo = $derived(active?.href === WALLET_TABS[0].href);
</script>

<div class="wallet">
	<!-- The tab row leads, and the title and total sit under it. The tabs are
	     what the reader came here to use; the total is what they came to read,
	     and it belongs with the content it sums rather than above the
	     navigation. -->
	<nav class="tabs" aria-label="Wallet sections" use:scrollEdges={(e) => (tabEdges = e)}>
		<span class={['alt-rail-arrow', 'start', { on: tabEdges.start }]} aria-hidden="true">
			<ChevronLeft size={12} />
		</span>
		{#each WALLET_TABS as tab (tab.href)}
			<a
				class={['tab', { active: tab.href === active?.href }]}
				href={tab.href}
				aria-current={tab.href === active?.href ? 'page' : undefined}
			>
				{tab.label}
			</a>
		{/each}
		<span class={['alt-rail-arrow', 'end', { on: tabEdges.end }]} aria-hidden="true">
			<ChevronRight size={12} />
		</span>
	</nav>

	<!-- The title and total belong to Assets, which is the tab that is ABOUT
	     what you hold. On Transactions, Transfer, Receive, Deposit and
	     Withdraw the page has its own heading right below, and a running
	     total above it is a second thing to read that the task does not
	     need. -->
	{#if showWalletInfo}
		<header>
			<div class="title-area">
				<h1>Wallet</h1>
				{#if !viewingOther}
					<div class="total" class:loading>
						<span class="dollars">${dollars.toLocaleString(numberFormatLanguage)}</span><span
							class="cents">.{cents}</span
						>
					</div>
				{/if}
			</div>
			<!-- The wallet total counts only what is spendable. Liquidity is
			     held by the pool contract, so money put to work vanished from
			     this header entirely; beside the total it reads as the second
			     half of the same sentence. -->
			{#if !viewingOther && did}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- static route -->
				<a class="title-area pools" href="/pools">
					<h1>Pools</h1>
					<div class="total" class:loading={poolsLoading}>
						{#if poolsLoading}
							<span class="dollars">—</span>
						{:else}
							<span class="dollars">${poolDollars.toLocaleString(numberFormatLanguage)}</span><span
								class="cents">.{poolCents}</span
							>
						{/if}
					</div>
				</a>
			{/if}
		</header>
	{/if}

	<div class="tab-body">
		{@render children()}
	</div>
</div>

<style lang="scss">
	.wallet {
		display: flex;
		flex-direction: column;
		gap: 16px;
		min-height: 0;
	}
	/* The two figures sit side by side, not at opposite ends of the row:
	   `space-between` would have thrown Pools to the far edge of a 1120px
	   page, where it reads as an unrelated statistic rather than as the rest
	   of the same total. */
	header {
		display: flex;
		align-items: flex-end;
		justify-content: flex-start;
		gap: clamp(28px, 5vw, 52px);
		flex-wrap: wrap;
	}
	h1 {
		margin: 0 0 2px;
		font-size: 15px;
		font-weight: 700;
		letter-spacing: 0.02em;
		color: var(--alt-tx-2);
	}
	.total {
		display: flex;
		align-items: flex-start;
		transition: opacity 0.2s;
	}
	.total.loading {
		opacity: 0.55;
	}
	.dollars {
		font-size: 38px;
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.02em;
		color: var(--alt-tx);
	}
	.cents {
		font-size: 16px;
		font-weight: 600;
		color: var(--alt-tx);
	}

	/* The same type as the wallet total, down to the colour. These are two
	   halves of one answer to "what do I have?", and sizing the second one
	   down made it read as a different KIND of number — a statistic beside
	   the total rather than the rest of it. Only the link behaviour differs. */
	.pools {
		display: block;
		text-decoration: none;
		color: inherit;
	}
	.pools:hover .dollars,
	.pools:hover .cents {
		opacity: 0.8;
	}

	/* The handoff's segmented toggle, sized up for navigation rather than a
	   two-way filter. It scrolls rather than wraps: a tab row that reflows to
	   two lines stops reading as one control. */
	.tabs {
		display: flex;
		align-items: center;
		gap: 2px;
		align-self: flex-start;
		max-width: 100%;
		padding: 3px;
		border-radius: 999px;
		background: var(--alt-field);
		border: 1px solid var(--alt-field-border);
		overflow-x: auto;
		scrollbar-width: none;
	}
	.tabs::-webkit-scrollbar {
		display: none;
	}
	.tab {
		padding: 8px 16px;
		border-radius: 999px;
		font-size: 13px;
		font-weight: 700;
		color: var(--alt-mut);
		text-decoration: none;
		white-space: nowrap;
	}
	.tab:hover {
		color: var(--alt-tx-2);
	}
	.tab.active {
		background: var(--alt-chip-hover);
		color: var(--alt-tx);
	}

	/*
	 * Phones: the row is wider than the screen, so let it run edge to edge and
	 * scroll rather than being clipped mid-tab inside the page gutter. The
	 * negative margin cancels `main`'s 16px padding; the matching padding
	 * keeps the first and last tab off the screen edge.
	 */
	@media (max-width: 560px) {
		.tabs {
			/* There is no global border-box in this project, so the inline
			   padding below would otherwise be ADDED to max-width and the row
			   would end up 32px wider than the screen it is bleeding to. */
			box-sizing: border-box;
			margin-inline: -16px;
			padding-inline: 16px;
			max-width: calc(100% + 32px);
			border-radius: 0;
			border-left: 0;
			border-right: 0;
			background: transparent;
		}
		.tab {
			padding: 8px 13px;
		}
		.dollars {
			font-size: 30px;
		}
		h1 {
			font-size: 14px;
		}
	}

	/* Deposit and Withdraw lay themselves out as full-height flex columns. */
	.tab-body {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
	}
</style>
