<script lang="ts">
	/**
	 * What this swap will actually cost, and what it is guaranteed to deliver.
	 *
	 * This is the panel the redesign brief called "too complicated", and it
	 * was: six terms of AMM jargon — price impact, slippage tolerance,
	 * protocol fee, exchange fee, expected output, minimum received — stated
	 * as bare labels with no explanation anywhere on the screen, plus a
	 * two-paragraph price-impact warning that was ALWAYS in the DOM at
	 * `visibility: hidden` so the panel would not change height.
	 *
	 * What changed:
	 *   - every term carries a (?) that says what it is in one sentence, so
	 *     the screen needs no explainer and no paragraph of its own;
	 *   - the warning is one line that appears when it applies, with the
	 *     long version behind its (?). Its space is reserved by a min-height
	 *     on the row rather than by rendering both messages invisibly;
	 *   - the rows are `ui/StatRow`, the same label·value row the rest of the
	 *     redesign uses, instead of a fourth private dialect of one.
	 *
	 * The numbers are all computed by the caller (ultimately `$lib/calc`);
	 * this only decides how they read.
	 *
	 * The owner's swap redesign (17.12): one line under the amounts, the rate
	 * on the left and the time and a chevron on the right, opening into every
	 * row below. The warnings and the pool status are never folded away. The
	 * slippage chips moved to the card's header, beside Advanced, so they are
	 * there with Advanced off too; the tolerance in force is a row here.
	 */
	import { ChevronDown, TriangleAlert } from '@lucide/svelte';
	import { Hint, Spinner, StatRow } from '$lib/ui';
	import { impactLevel } from '$lib/calc';
	import { ALTERA_FEE_ACTIVE } from '$lib/magiTransactions/hive/vscOperations/swap';
	import { valueLossLevel, valueLossMessage } from '$lib/sendswap/utils/swapValue';
	import { bpsToPct } from '$lib/calc';

	let {
		slippageBps,
		advanced = false,
		rateLine = null,
		eta = '',
		priceImpactPct,
		expectedOutput,
		expectedOutputUsd,
		minAmountOut,
		minAmountOutUsd,
		protocolFeeUsd,
		swapFeePct = null,
		twoHop = false,
		exchangeFeePct,
		hasQuote,
		poolLoadFailed = false,
		poolLoadingRetry = false,
		onRetry,
		payout = null,
		valueLossPct = null
	}: {
		/** The tolerance in force, shown as a row. Set from the card header. */
		slippageBps: number;
		/** Advanced opens the details by default. */
		advanced?: boolean;
		/** "1 HIVE ≈ 0.0000058 BTC", already formatted; null while unknown. */
		rateLine?: string | null;
		/** "About an hour", the swap's settlement time. */
		eta?: string;
		priceImpactPct: number;
		/** "12.345 HIVE", already formatted. */
		expectedOutput?: string;
		expectedOutputUsd?: string | null;
		minAmountOut?: string;
		minAmountOutUsd?: string | null;
		protocolFeeUsd?: string | null;
		/** The quote's own fee rate, e.g. "0.12%". The fee stopped being a flat
		 *  tier with the slip-parity rule — it is max(slip fee, tier), so it
		 *  rises with the trade's size against the pool and cannot be stated
		 *  from the route alone. null falls back to naming the tier. */
		swapFeePct?: string | null;
		/** Two-hop routes pay the protocol tier twice. */
		twoHop?: boolean;
		/** null hides the row; 0 renders as "Free". */
		exchangeFeePct?: number | null;
		/** False while there is no quote to show. */
		hasQuote: boolean;
		poolLoadFailed?: boolean;
		poolLoadingRetry?: boolean;
		onRetry?: () => void;
		/** A swap paid out on another chain, whose bridge takes fees out of the
		 *  output: what arrives replaces the output as the strong row (FX-1).
		 *  All strings already formatted; `arrives`/`minArrives` say "less gas"
		 *  themselves when the gas is not priced yet. */
		payout?: {
			chain: string;
			fees: string;
			feesHint: string;
			arrives: string;
			arrivesUsd?: string | null;
			minArrives: string;
			minArrivesUsd?: string | null;
		} | null;
		/** How much less the swap delivers than it costs at market prices
		 *  (swapValue.ts); null when it cannot be measured. */
		valueLossPct?: number | null;
	} = $props();

	const valueLevel = $derived(valueLossLevel(valueLossPct));

	/** Folded by default, as in the design; Advanced opens it. */
	let open = $state(false);
	$effect(() => {
		if (advanced) open = true;
	});
	const slippageLabel = $derived(`${parseFloat(bpsToPct(slippageBps).toFixed(2))}%`);

	/**
	 * Price impact is a cost, so a small one is not good news — it is simply
	 * not bad news. Green on 0.04% read as an endorsement and made the colour
	 * meaningless by the time it mattered, so only "low" and above are
	 * coloured and a negligible impact stays plain.
	 *
	 * Thresholds come from `impactLevel` in calc.ts rather than a second set
	 * written here: the two already disagreed (this said 2% / 10%, calc says
	 * 1% / 3% / 5%), and the warning banner below reads its own third set.
	 */
	const impactTone = $derived.by(() => {
		switch (impactLevel(priceImpactPct)) {
			case 'severe':
			case 'high':
				return 'bad';
			case 'medium':
				return 'warn';
			case 'low':
				return 'plain';
			default:
				return 'muted';
		}
	});
	const warnLevel = $derived(
		priceImpactPct >= 15 ? 'severe' : priceImpactPct >= 10 ? 'high' : 'none'
	);
</script>

<div class="swap-fees">
	{#if hasQuote}
		<button
			type="button"
			class="summary"
			aria-expanded={open}
			aria-controls="swap-fee-details"
			onclick={() => (open = !open)}
		>
			<span class="summary-rate">{rateLine ?? ''}</span>
			<span class="summary-right">
				{#if eta}<span>{eta}</span>{/if}
				<span class="summary-more">Details</span>
				<span class={['chevron', { open }]} aria-hidden="true"><ChevronDown size={14} /></span>
			</span>
		</button>
	{/if}

	<!-- One line, only when it applies. The row keeps a min-height so the
	     panel does not jump as the amount is typed. -->
	<div
		class="impact-warning"
		class:severe={warnLevel === 'severe'}
		class:shown={warnLevel !== 'none'}
	>
		{#if warnLevel !== 'none'}
			<TriangleAlert size={14} />
			<span>
				{warnLevel === 'severe' ? 'Very high price impact' : 'High price impact'}
				<Hint
					size={13}
					label="About this warning"
					text={warnLevel === 'severe'
						? 'There is not enough liquidity in this pool for a trade this size, so you would lose a large part of it to price impact. Try a smaller amount.'
						: 'A trade this size moves the pool price noticeably. A smaller amount, or splitting it over time, gets a better rate.'}
				/>
			</span>
		{/if}
	</div>

	<!-- FX-12: the price impact above is measured against the pool; this is
	     the swap against the market, which an off-price pool hides from it. -->
	{#if hasQuote && valueLossPct != null && valueLevel !== 'none'}
		<div class="value-warning" class:severe={valueLevel === 'confirm'} role="alert">
			<TriangleAlert size={14} />
			<span>
				{valueLossMessage(valueLossPct)}
				<Hint
					size={13}
					label="About this warning"
					text="Both sides are priced from market feeds, not from the pool, and what is compared is what arrives, after any bridge fees. A pool whose price is far from the market, or fees that are large against a small amount, make a swap worth much less than it costs. A larger amount, another route or waiting for the pool to come back to the market price usually helps."
				/>
			</span>
		</div>
	{/if}

	{#if hasQuote}
		<div class="details" id="swap-fee-details" hidden={!open}>
			<div class="rows">
				<StatRow
					label="Price impact"
					tone={priceImpactPct > 0 ? impactTone : 'muted'}
					hint="How much your own trade moves the pool's price. It grows with the size of the trade relative to the pool, and you pay it as a worse rate."
				>
					{#if priceImpactPct > 0}
						{priceImpactPct.toFixed(2)}%
					{:else}
						&mdash;
					{/if}
				</StatRow>

				<StatRow
					label="Max slippage"
					value={slippageLabel}
					hint="How far the price may move against you between signing and execution before the swap is cancelled instead. Set it with the slippage button at the top of the card."
				/>
			</div>
			<div class="fee-details">
				<StatRow
					label="Expected output"
					hint="What you receive at the current pool price, after fees. It is an estimate — the pool can move before your swap executes."
				>
					<span class="stack">
						<span>{expectedOutput}</span>
						{#if expectedOutputUsd}<span class="usd-approx">{expectedOutputUsd}</span>{/if}
					</span>
				</StatRow>

				<StatRow
					label={swapFeePct ? `Swap fee (${swapFeePct})` : 'Protocol fee'}
					value={protocolFeeUsd ?? '—'}
					hint={swapFeePct
						? 'The network charges the larger of its 0.08% tier (per pool) and this trade\u2019s own slip fee, which grows with how much of the pool the trade moves. Already taken out of the expected output above.'
						: twoHop
							? 'The Magi network charges 0.08% per pool. This route goes through two pools, so 0.16% in total.'
							: 'The Magi network charges 0.08% of the swap. It is already taken out of the expected output above.'}
				/>

				{#if exchangeFeePct != null}
					<StatRow
						label="Exchange fee"
						tone={exchangeFeePct === 0 ? 'good' : 'warn'}
						value={exchangeFeePct === 0 ? 'Free' : `${exchangeFeePct}%`}
						hint={exchangeFeePct === 0
							? ALTERA_FEE_ACTIVE
								? "Altera's own fee is not charged on a swap paid straight from Bitcoin or Ethereum: the bridge starts that swap, not Altera."
								: "Altera's own fee for running the swap. It is currently switched off, so every pair is free."
							: `Altera's own fee for running the swap: ${exchangeFeePct}% of what you receive, taken once by the pool. Already taken out of the expected output above.`}
					/>
				{/if}

				{#if payout}
					<StatRow label="Bridge fees" value={payout.fees} hint={payout.feesHint} />
					<StatRow
						label="Arrives on {payout.chain}"
						strong
						hint="What reaches the address on {payout.chain}: the swap's output less the bridge's fees. The swap itself is what the rows above describe."
					>
						<span class="stack">
							<span>{payout.arrives}</span>
							{#if payout.arrivesUsd}<span class="usd-approx">{payout.arrivesUsd}</span>{/if}
						</span>
					</StatRow>
					<StatRow
						label="Min received"
						hint="The swap's floor less the bridge's fees at today's {payout.chain} gas. If the swap cannot deliver its floor it is cancelled on chain and you keep your funds; the gas is set when the bridge sends, so it can move a little."
					>
						<span class="stack">
							<span>{payout.minArrives}</span>
							{#if payout.minArrivesUsd}<span class="usd-approx">{payout.minArrivesUsd}</span>{/if}
						</span>
					</StatRow>
				{:else}
					<StatRow
						label="Min received"
						strong
						hint="The floor your slippage tolerance buys you. If the swap cannot deliver at least this much, it is cancelled on chain and you keep your funds."
					>
						<span class="stack">
							<span>{minAmountOut}</span>
							{#if minAmountOutUsd}<span class="usd-approx">{minAmountOutUsd}</span>{/if}
						</span>
					</StatRow>
				{/if}
			</div>
		</div>
	{:else if poolLoadFailed || poolLoadingRetry}
		<!-- Loading and failing used to share the amber box and the warning
		     triangle, so waiting a moment looked like something had gone
		     wrong. Only the failure is a warning now. -->
		{#if poolLoadingRetry}
			<div class="pool-loading">
				<Spinner size={14} />
				<span>Loading pool data…</span>
			</div>
		{:else}
			<div class="pool-warning">
				<TriangleAlert size={14} />
				<span>Unable to load pool data.</span>
				<button type="button" class="pool-retry-btn" onclick={() => onRetry?.()}>Retry</button>
			</div>
		{/if}
	{/if}
</div>

<style lang="scss">
	/* Inside the card, under the amounts: no box of its own, as in the
	   design. Only the opened details get a panel. */
	.swap-fees {
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		min-width: 0;
		font-size: 13px;
	}
	.summary {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
		row-gap: 2px;
		min-height: 44px;
		padding: 6px 12px;
		border: 0;
		background: transparent;
		color: var(--swap-text-2, #c3c3d8);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
		text-align: left;
	}
	.summary-rate {
		min-width: 0;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.summary-right {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
		/* Stays on the right when a narrow card wraps it under the rate. */
		margin-left: auto;
		color: var(--swap-muted, #b4b4cc);
	}
	.summary-more::before {
		content: '·';
		margin-right: 6px;
	}
	.summary-right > span:first-child.summary-more::before {
		content: none;
	}
	.chevron {
		display: inline-flex;
		transition: transform 0.2s ease;
		&.open {
			transform: rotate(180deg);
		}
	}
	.details {
		display: flex;
		flex-direction: column;
		margin: 0 4px 4px;
		border-radius: 18px;
		background: var(--swap-buy-bg, rgba(0, 0, 0, 0.28));
		border: 1px solid var(--swap-buy-border, rgba(255, 255, 255, 0.06));
		&[hidden] {
			display: none;
		}
	}
	.rows {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 0.625rem 1rem 0.5rem;
	}

	.impact-warning {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 0;
		padding: 0 1rem;
		color: #d97706;
		font-size: var(--text-sm);
		font-weight: 600;

		&.shown {
			min-height: 2rem;
			padding: 0.375rem 12px;
		}
		&.severe {
			color: var(--dash-accent-red, #ff6b6b);
		}
		:global(svg) {
			flex-shrink: 0;
		}
		span {
			display: inline-flex;
			align-items: center;
			min-width: 0;
		}
	}

	.value-warning {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.375rem 12px;
		color: #d97706;
		font-size: var(--text-sm);
		font-weight: 600;

		&.severe {
			color: var(--dash-accent-red, #ff6b6b);
		}
		:global(svg) {
			flex-shrink: 0;
		}
		span {
			display: inline-flex;
			align-items: center;
			gap: 0.25rem;
			min-width: 0;
		}
	}

	.fee-details {
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
		padding: 0.5rem 1rem 0.75rem;
		border-top: 1px solid var(--swap-buy-border, rgba(255, 255, 255, 0.06));
	}
	.stack {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 0.125rem;
		font-family: 'Noto Sans Mono Variable', monospace;
	}
	.usd-approx {
		font-size: var(--text-xs);
		font-weight: 400;
		color: var(--dash-text-muted);
	}

	.pool-loading {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		font-size: var(--text-sm);
		color: var(--dash-text-muted);
		margin: 0.5rem;
		padding: 0.5rem 0.75rem;
	}

	.pool-warning {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-wrap: wrap;
		gap: 0.5rem;
		font-size: var(--text-sm);
		color: #f59e0b;
		margin: 0.5rem;
		padding: 0.5rem 0.75rem;
		border: 1px solid rgba(245, 158, 11, 0.25);
		border-radius: 12px;
		background: rgba(245, 158, 11, 0.06);
	}
	.pool-retry-btn {
		padding: 0.2rem 0.6rem;
		border: 1px solid rgba(111, 106, 248, 0.35);
		border-radius: 12px;
		background: transparent;
		color: var(--dash-text-secondary);
		font: inherit;
		font-size: var(--text-xs);
		font-weight: 600;
		cursor: pointer;
		transition:
			background-color 0.15s ease,
			border-color 0.15s ease,
			color 0.15s ease;
		&:hover {
			background: rgba(111, 106, 248, 0.15);
			color: var(--dash-text-primary);
			border-color: var(--dash-accent-purple);
		}
	}

	@media (max-width: 420px) {
		.rows,
		.fee-details {
			padding-left: 0.75rem;
			padding-right: 0.75rem;
		}
	}
</style>
