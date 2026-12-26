<!--
	The wallet's Assets tab.

	The page title, the account total and the tab row all come from
	`WalletChrome`, applied in `(authed)/+layout.svelte` — this renders only
	what is specific to Assets. There are no Deposit/Swap buttons here any
	more: Deposit and Withdraw are tabs in that row, and Swap is its own
	destination in the top bar, so a button for either would be a second way
	to reach a place already on screen.
-->
<script lang="ts">
	import AccBalance from '$lib/AccBalance.svelte';
	import OsaGlow from '$lib/osa/OsaGlow.svelte';
	import HeldTokenList from '$lib/tokens/HeldTokenList.svelte';
	import Segmented from '$lib/ui/Segmented.svelte';
	import AssetBalanceChart from '$lib/cards/Balance/AssetBalanceChart.svelte';
	import PopOut from '$lib/redesign/PopOut.svelte';
	import ConnectedWalletCard from '$lib/redesign/ConnectedWalletCard.svelte';
	import PoolPositionsCard from '$lib/redesign/PoolPositionsCard.svelte';
	import HeldReturns from '$lib/cards/HeldReturns.svelte';
	import { ACTION_LABEL, ASSET_ACTIONS, assetActionHref } from '$lib/redesign/assetActions';
	import { ArrowDownToLine, ArrowUpFromLine, QrCode, Send } from '@lucide/svelte';
	import { getAuth } from '$lib/auth/store';

	const auth = $derived(getAuth()());
	const did = $derived(auth.value?.did);

	/**
	 * Which group of assets the Assets card is showing.
	 *
	 * The two are different kinds of thing, not two halves of one list: "Base"
	 * is the fixed set of ledger assets every account has a slot for, read from
	 * the VSC node; "Custom" is whatever `magi_token` contracts this account
	 * happens to hold, discovered from the indexer. Running them together put a
	 * reader's five permanent balances in the same column as an open-ended list
	 * of tokens anyone can mint, and pushed the base ones off screen for a
	 * wallet holding a few dozen.
	 */
	type AssetTab = 'base' | 'custom';
	let assetTab = $state<AssetTab>('base');
	const ASSET_TABS = [
		{ value: 'base', label: 'Base' },
		{ value: 'custom', label: 'Custom' }
	];

	/**
	 * Whether the Custom list is taller than the box it is laid over, and
	 * whether the reader has asked to see the whole thing.
	 *
	 * Custom is open-ended — one wallet holds two tokens, the next forty — so
	 * the card cannot be sized for it and the list scrolls inside the box Base
	 * sets. An overlay scrollbar says nothing until it moves, so a reader with
	 * more tokens than fit had nothing on screen telling them there was more.
	 * "Show all" takes the lid off: the panel joins the flow and the card
	 * grows to the whole list. It appears only while something is actually
	 * hidden — measured, not guessed from a row count — so a wallet whose
	 * tokens all fit never sees a button that would do nothing.
	 */
	let showAll = $state(false);
	let clipped = $state(false);
	// Back under the lid when the list is swapped for another account's.
	$effect(() => {
		void did;
		showAll = false;
	});

	/** Tells `onchange` whether `node` has more content than it can show.
	 *  Observes the panel and the list inside it: the panel is a fixed box, so
	 *  what changes is the list, as balances arrive. No ResizeObserver (jsdom)
	 *  means no measurement and no button, rather than a throw. */
	function clipWatch(node: HTMLElement, onchange: (v: boolean) => void) {
		let report = onchange;
		let last: boolean | undefined;
		const measure = () => {
			// 1px of tolerance: `scrollHeight` is rounded, and a box that does
			// not actually scroll can land a sub-pixel over its own height.
			const over = node.scrollHeight - node.clientHeight > 1;
			if (over === last) return;
			last = over;
			report(over);
		};
		if (typeof ResizeObserver === 'undefined') return {};
		const ro = new ResizeObserver(measure);
		ro.observe(node);
		if (node.firstElementChild) ro.observe(node.firstElementChild);
		return {
			update: (next: (v: boolean) => void) => {
				report = next;
			},
			destroy: () => ro.disconnect()
		};
	}

	const ACTION_ICON = {
		transfer: Send,
		// A QR because that is what the Receive tab is: the code someone else
		// scans. An inbound arrow would read as Deposit, which is the next
		// icon along and a different thing.
		receive: QrCode,
		deposit: ArrowDownToLine,
		withdraw: ArrowUpFromLine
	};
</script>

<svelte:head>
	<title>Wallet · Assets</title>
</svelte:head>

<div class="grid">
	<OsaGlow class="assets-cell">
		<section class="alt-card assets">
			<div class="card-head">
				<h2>Assets</h2>
				<!-- Once, above the list. Per-row these were three icons on each of
				     five rows — fifteen controls competing with the balances, which
				     are what the list is for. Here they are asset-agnostic: each
				     flow starts on whatever the reader holds. -->
				<div class="asset-actions">
					{#each ASSET_ACTIONS as action (action)}
						{@const Icon = ACTION_ICON[action]}
						{@const href = assetActionHref(action)}
						{@const label = ACTION_LABEL[action]}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- static route -->
						<a class="asset-action" {href} title={label} aria-label={label}>
							<Icon size={15} aria-hidden="true" />
						</a>
					{/each}
				</div>
			</div>
			{#if did}
				<div class="tabs">
					<Segmented items={ASSET_TABS} bind:value={assetTab} ariaLabel="Asset group" />
				</div>
				<!-- One box, sized by Base, with Custom laid over it.

				     Base is a fixed five-row list; Custom is however many tokens
				     this account happens to hold. Swapping one for the other
				     resized the card under the reader's cursor — 526px on Base,
				     350px on Custom — and the row stopped lining up with the
				     cards beside it. So Base stays in the flow and keeps the box
				     at its own height whichever tab is showing, and Custom is
				     laid over that box and scrolls inside it when it is longer
				     — until "Show all" below, which puts Custom in the flow and
				     lets the card take the length of the list.
				     `visibility: hidden` and not `display: none`: the hidden
				     panel still has to occupy its space, and visibility already
				     takes it out of the tab order and the a11y tree. -->
				<div class="panels" class:expanded={assetTab === 'custom' && showAll}>
					<div class="panel" class:off={assetTab !== 'base'}>
						<AccBalance {did} />
					</div>
					{#if assetTab === 'custom'}
						<div class="panel over" use:clipWatch={(v) => (clipped = v)}>
							<div class="measure">
								<HeldTokenList {did} />
							</div>
						</div>
					{/if}
				</div>
				{#if assetTab === 'custom' && (clipped || showAll)}
					<button type="button" class="show-all" onclick={() => (showAll = !showAll)}>
						{showAll ? 'Show less' : 'Show all'}
					</button>
				{/if}
			{:else}
				<p class="empty">Connect a wallet to see your balances.</p>
			{/if}
		</section>
	</OsaGlow>

	<!-- Both cards answer "where else is my money?", so they stack in one
	     column beside Assets rather than being placed independently — grid
	     auto-placement would have dropped the second one under Assets, a
	     screen away from the card it belongs with. -->
	{#if did}
		<div class="side">
			<ConnectedWalletCard />
			<PoolPositionsCard />
		</div>
	{/if}

	<!-- A payout that failed on Ethereum is held for its sender rather than
	     credited anywhere, so without this the money is invisible until the
	     bridge's bot swaps it back. It renders nothing when there is none. -->
	{#if did}
		<HeldReturns />
	{/if}

	<!-- Full width, under everything else. It is a time series over the whole
	     wallet, not a per-asset detail, and in one grid column the plot had
	     half the room of the list it is explaining — a year of balance
	     squeezed into 380px while the right of the page sat empty. -->
	<OsaGlow class="history-cell">
		<section class="alt-card history">
			<div class="card-head">
				<h2>Balance by asset</h2>
				<PopOut title="Balance by asset">
					{#snippet content(room)}
						<!-- `room` is the height the dialog body has for us. The chart
						     draws a caption row above the plot and a legend plus
						     footnote below it — 116px together, measured — so the plot
						     takes what is left of that, and never less than 260, below
						     which the pop-out would not be showing anything bigger. -->
						<AssetBalanceChart {did} zoomable height={Math.max(260, room - 120)} />
					{/snippet}
				</PopOut>
			</div>
			<AssetBalanceChart {did} />
		</section>
	</OsaGlow>
</div>

<style lang="scss">
	.grid {
		display: grid;
		/* `min(380px, 100%)` and not a bare 380px: a bare floor cannot shrink
		   below 380 even when the column is narrower than that, so on a phone
		   the cards ran 22px past the viewport. */
		grid-template-columns: repeat(auto-fit, minmax(min(380px, 100%), 1fr));
		gap: 16px;
		align-items: start;
	}
	section {
		padding: 18px;
		min-width: 0;
	}
	/* "In your wallet" and "In pools", one under the other. The wrapper is the
	   grid item, so it stretches to the row; the bottom card then takes
	   whatever is left over, which is what squares the column off against
	   Assets beside it. "In your wallet" is two fixed rows and has nothing to
	   do with the slack, so it keeps its own height. */
	.side {
		display: flex;
		flex-direction: column;
		gap: 16px;
		min-width: 0;
		align-self: stretch;
	}
	/* `:global` because the cards are separate components: Svelte scopes this
	   stylesheet to elements written in THIS file, and their roots are not. */
	.side > :global(:last-child) {
		flex: 1;
	}
	/* Every column of the row. `auto-fit` tracks are explicit tracks, so
	   `1 / -1` spans however many the viewport turned out to have — one on a
	   phone, two or three on a desktop. */
	/* On the glow wrapper (osaswap accents), which is the grid item now. */
	:global(.osa-glow-wrap.history-cell) {
		grid-column: 1 / -1;
	}
	h2 {
		margin: 0 0 10px;
		font-size: 16px;
		font-weight: 700;
		color: var(--alt-tx);
	}
	/* The pop-out trigger rides on the card's title row. The h2 keeps its own
	   bottom margin so this card's heading still lines up with the Assets
	   card's next to it. */
	.card-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}
	.asset-actions {
		display: flex;
		align-items: center;
		gap: 4px;
		flex-wrap: wrap;
	}
	/* Icon-only. The name is carried by `title` and `aria-label`, so it is
	   still reachable by hover, by screen reader and by keyboard focus. */
	.asset-action {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 30px;
		height: 30px;
		border: 1px solid var(--alt-field-border);
		border-radius: 10px;
		background: var(--alt-field);
		color: var(--alt-tx-2);
		text-decoration: none;
		transition:
			background 0.15s,
			color 0.15s,
			border-color 0.15s;
	}
	.asset-action:hover {
		background: var(--alt-chip-hover);
		border-color: var(--alt-card-border);
		color: var(--alt-tx);
	}
	/* Between the card title row and the list. The segmented control carries
	   its own 4px padding, so this is the only gap it needs. */
	.tabs {
		margin-bottom: 10px;
	}
	/* The Assets card takes the whole row, not just the height its own list
	   happens to need. The column beside it — wallet plus pools — is the
	   taller of the two on most accounts, and that left over strip was dead
	   space on a card whose Custom list was being cut off a hundred pixels
	   higher up. Stretched, the list gets that room, and the two columns
	   square off instead of ending at different heights.

	   `:global` because the glow wrapper is the grid item, not the section. */
	:global(.osa-glow-wrap.assets-cell) {
		align-self: stretch;
		display: flex;
	}
	.assets {
		flex: 1;
		display: flex;
		flex-direction: column;
	}
	/* `1 0 auto`, not `1`: grow into the row's spare height, but never shrink
	   below the list inside — "Show all" has to be able to push the card past
	   the row, and a basis of 0 would have clipped it instead. */
	.panels {
		position: relative;
		min-width: 0;
		flex: 1 0 auto;
	}
	.panel.off {
		visibility: hidden;
	}
	/* Out of flow, so a long list cannot push the card past the height Base
	   set for it — it scrolls within that box instead. */
	.panel.over {
		position: absolute;
		inset: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		/* An overlay scrollbar is invisible until it moves; the "Show all"
		   button under the box is what actually says there is more. */
		scrollbar-width: thin;
	}
	/* Expanded: Custom joins the flow and sets the card's height, and Base —
	   which is only there to hold the box open — leaves the layout, so the
	   card is the length of the list and nothing else. */
	.panels.expanded .panel.over {
		position: static;
		overflow-y: visible;
	}
	.panels.expanded .panel:not(.over) {
		display: none;
	}
	/* Wraps the list so there is one stable child to measure, whatever the
	   list itself is rendering (spinner, rows, "no tokens yet"). */
	.measure {
		min-width: 0;
	}
	.show-all {
		margin-top: 10px;
		width: 100%;
		padding: 8px 12px;
		border: 1px solid var(--alt-field-border);
		border-radius: 10px;
		background: var(--alt-field);
		color: var(--alt-tx-2);
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
		transition:
			background 0.15s,
			color 0.15s,
			border-color 0.15s;
	}
	.show-all:hover {
		background: var(--alt-chip-hover);
		border-color: var(--alt-card-border);
		color: var(--alt-tx);
	}
	.empty {
		color: var(--alt-mut);
		font-size: 14px;
		margin: 0;
	}
</style>
