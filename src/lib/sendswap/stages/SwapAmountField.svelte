<script lang="ts">
	/**
	 * One side of the swap card: "Sell" or "Buy".
	 *
	 * The two panels were written out twice in SwapOptions, 60 lines each and
	 * 95% identical — same header, same amount row, same token button, same
	 * USD line, differing only in their labels and their data sources. Which
	 * meant every change to the shape had to be made twice and, twice, was
	 * not: the two sides drifted on their network pill and on which inline
	 * errors they showed.
	 *
	 * The look is the owner's swap redesign (17.12, the "Altera Simple Swap"
	 * design): the label and the chain on one line ("Sell · on Hive"), a big
	 * amount beside the token, the dollar value and the balance under it. The
	 * Sell panel is lighter, the Buy panel darker, and the flip arrow sits on
	 * the seam between them.
	 *
	 * The behaviour stays in the host. This takes the amount input, the error
	 * line and any notice as snippets, because those are wired to the swap
	 * state machine and have no business moving.
	 */
	import type { Snippet } from 'svelte';
	import { ChevronDown } from '@lucide/svelte';
	import { Hint } from '$lib/ui';

	let {
		label,
		hint,
		networkLabel,
		variant = 'sell',
		balance,
		coinIcon,
		coinLabel,
		onPickToken,
		usd,
		priceUnavailable = false,
		minimum,
		arrives = null,
		amount,
		errors,
		notice
	}: {
		/** "Sell" / "Buy". */
		label: string;
		/** One sentence behind a (?) after the label. */
		hint?: string;
		/** The chain, as the reader names it: "Hive", "Bitcoin", "Magi"… */
		networkLabel?: string;
		/** Sell is the lighter panel, Buy the darker one. */
		variant?: 'sell' | 'buy';
		/** "12.345 HIVE", already formatted. Omit on the receive side. */
		balance?: string;
		coinIcon?: string;
		/** The asset's display name, or undefined when nothing is picked. */
		coinLabel?: string;
		onPickToken: () => void;
		/** "≈ $12.34", already formatted; null while unknown. */
		usd?: string | null;
		/** The price feed failed and the user typed an amount. */
		priceUnavailable?: boolean;
		/**
		 * "Minimum 0.001 ETH", already formatted, when a bridge floor applies to
		 * this side. Its own line rather than a slot in the USD row, which the
		 * inline errors already share: the floor is shown whether or not it is
		 * broken, so the two have to be able to appear together.
		 */
		minimum?: string | null;
		/**
		 * What reaches the other chain when a bridge takes its fees out of the
		 * amount above, already formatted (FX-1). Right under the big number, so
		 * that number is never read as what arrives.
		 */
		arrives?: string | null;
		/** The AmountInput, wired by the host. */
		amount: Snippet;
		/** Inline error text for this side. */
		errors?: Snippet;
		/** Something this side needs before it can be paid (connect a wallet),
		 *  shown inside the panel so the flip arrow stays on the seam. */
		notice?: Snippet;
	} = $props();
</script>

<div class={['swap-section', variant]}>
	<div class="section-header">
		<span class="section-label">
			{label}
			{#if hint}<Hint text={hint} label="About {label}" size={13} />{/if}
		</span>
		{#if networkLabel}
			<span class="section-chain">on {networkLabel}</span>
		{/if}
	</div>

	<div class="section-input-row">
		<div class="input-field">{@render amount()}</div>
		<button class="token-selector-btn" type="button" onclick={onPickToken}>
			{#if coinLabel}
				{#if coinIcon}
					<img src={coinIcon} alt={coinLabel} class="token-icon" />
				{/if}
				<span class="token-name">{coinLabel}</span>
			{:else}
				<span class="token-name">Select</span>
			{/if}
			<ChevronDown size={14} />
		</button>
	</div>

	<div class="section-usd-row">
		<span class="section-usd-approx">
			{#if usd != null}
				{usd}
			{:else if priceUnavailable}
				<span class="price-unavailable">Price unavailable</span>
			{/if}
		</span>
		{#if errors}{@render errors()}{/if}
		{#if balance}
			<span class="section-balance">{balance}</span>
		{/if}
	</div>

	{#if arrives}
		<span class="section-arrives">{arrives}</span>
	{/if}

	{#if minimum}
		<span class="section-minimum sm-caption">{minimum}</span>
	{/if}

	{#if notice}{@render notice()}{/if}
</div>

<style lang="scss">
	.swap-section {
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-width: 0;
		padding: 18px 18px 18px 20px;
		border-radius: 22px;
		/* Sell: the lighter, raised panel. */
		background: var(
			--swap-sell-bg,
			linear-gradient(135deg, rgba(255, 255, 255, 0.09) 0%, rgba(255, 255, 255, 0.03) 100%)
		);
		border: 1px solid var(--swap-sell-border, rgba(255, 255, 255, 0.12));
		&.buy {
			background: var(--swap-buy-bg, rgba(0, 0, 0, 0.28));
			border-color: var(--swap-buy-border, rgba(255, 255, 255, 0.06));
		}
	}
	.section-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
		font-size: 14px;
		color: var(--swap-muted, #b4b4cc);
	}
	.section-label {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		white-space: nowrap;
	}
	.section-chain {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.section-minimum {
		color: var(--swap-muted, #b4b4cc);
	}
	.section-arrives {
		font-size: 0.85rem;
		font-weight: 600;
		color: var(--alt-tx, var(--dash-text-primary));
	}

	.section-input-row {
		display: flex;
		align-items: center;
		gap: 12px;
		min-width: 0;
	}
	.input-field {
		flex: 1;
		min-width: 0;
		--number-input-padding-right: 0;
	}
	/* AmountInput brings its own label, unit icons, border and validation
	   line; inside the swap card the section supplies all of those, so they
	   are turned off rather than duplicated. */
	.input-field :global(.normal-wrapper label) {
		display: none;
	}
	.input-field :global(.normal-wrapper .amount-input) {
		border: none;
		background: transparent;
		padding: 0;
		gap: 8px;
	}
	.input-field :global(.normal-wrapper .amount-input > .icons),
	.input-field :global(.normal-wrapper .amount-input > svg) {
		display: none;
	}
	.input-field :global(.normal-wrapper .amount-input [data-part='input']) {
		font-size: 38px;
		font-weight: 600;
		letter-spacing: -0.03em;
		font-variant-numeric: tabular-nums;
		line-height: 1.15;
		height: auto;
		border: none;
		border-radius: 0;
		padding: 0;
		background: transparent;
		color: var(--alt-tx, var(--dash-text-primary));
	}
	.input-field :global(.normal-wrapper .amount-input [data-part='input']::placeholder) {
		color: var(--swap-placeholder, #5f5f7a);
	}
	.input-field :global(.normal-wrapper .amount-input:has(input:focus-visible)) {
		box-shadow: none;
		border-bottom-color: transparent;
		border-radius: 0;
	}
	/* The Max chip AmountInput brings: a quiet text button in the accent
	   colour, as in the design, not a second pill beside the token. */
	.input-field :global(.normal-wrapper .max-button-wrapper button) {
		margin: 0;
		height: 28px;
		padding: 0 10px;
		border: 0;
		border-radius: 10px;
		background: var(--alt-acc-soft, rgba(111, 106, 248, 0.15));
		color: var(--alt-acc-tx, #a9a3ff);
		font-size: 13px;
		font-weight: 600;
		box-shadow: none;
	}
	.input-field :global(.normal-wrapper .max-button-wrapper button:hover) {
		background: var(--alt-acc-soft-hover, rgba(111, 106, 248, 0.25));
	}
	/* Errors show on the USD row instead, which does not shift the layout. */
	.input-field :global(.normal-wrapper .bottom-info) {
		display: none;
	}

	.token-selector-btn {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: 8px;
		flex: none;
		height: 44px;
		padding: 0 12px 0 6px;
		background: var(--swap-pill-bg, rgba(255, 255, 255, 0.08));
		border: 1px solid var(--swap-pill-border, rgba(255, 255, 255, 0.14));
		border-radius: 22px;
		cursor: pointer;
		color: var(--alt-tx, var(--dash-text-primary));
		font: inherit;
		font-size: 17px;
		font-weight: 700;
		white-space: nowrap;
		transition: background-color 0.15s ease;
		&:hover {
			background: var(--swap-pill-hover, rgba(255, 255, 255, 0.14));
		}
		.token-icon {
			width: 32px;
			height: 32px;
			border-radius: 50%;
			box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14);
		}
		.token-name:only-child {
			padding-left: 8px;
		}
	}

	.section-usd-row {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		min-height: 1.4em;
		gap: 0.125rem 0.75rem;
		min-width: 0;
		font-size: 13px;
		color: var(--swap-muted, #b4b4cc);
	}
	.section-usd-approx {
		font-variant-numeric: tabular-nums;
	}
	.section-balance {
		margin-left: auto;
		text-align: right;
		overflow-wrap: anywhere;
	}
	.price-unavailable {
		font-style: italic;
	}
	/* The host renders the error text; this styles it from here because the
	   snippet is rendered inside this component's tree. */
	.section-usd-row :global(.section-error-inline) {
		font-size: 13px;
		color: var(--alt-red, #ff6b6b);
		font-weight: 600;
		margin-left: auto;
		text-align: right;
		overflow-wrap: anywhere;
	}

	/* 390px: the amount and the token button cannot share a row once the
	   amount reaches six figures. */
	@media (max-width: 420px) {
		.swap-section {
			padding: 14px 14px 14px 16px;
		}
		.input-field :global(.normal-wrapper .amount-input [data-part='input']) {
			font-size: 30px;
		}
		.token-selector-btn {
			font-size: 15px;
		}
	}
</style>
