<script module lang="ts">
	import type { Component } from 'svelte';

	export type SegmentedItem<T extends string = string> = {
		value: T;
		label: string;
		/** A second line under the label. Omit for the compact row. */
		hint?: string;
		icon?: Component<{ size?: number | string }>;
	};
</script>

<script lang="ts">
	/**
	 * A row of mutually exclusive choices, shown all at once.
	 *
	 * For a short, closed set the reader should be able to compare — Light /
	 * Dark / System, Mainnet / Testnet / Custom. A `<select>` hides every
	 * option but one behind a click, and a checkbox per option says they are
	 * independent when they are not.
	 *
	 * It is a real radio group: `role="radiogroup"` over `role="radio"`
	 * buttons with a roving tabindex, so Tab reaches the group once and the
	 * arrow keys move within it, which is what a screen reader announces and
	 * what keyboard users expect.
	 */
	let {
		items,
		value = $bindable(),
		ariaLabel,
		disabled = false
	}: {
		items: SegmentedItem[];
		value: string;
		ariaLabel: string;
		disabled?: boolean;
	} = $props();

	/** Stacked when any option explains itself; one compact row otherwise. */
	const detailed = $derived(items.some((item) => !!item.hint));

	let buttons = $state<(HTMLButtonElement | undefined)[]>([]);

	function move(from: number, by: number) {
		const next = (from + by + items.length) % items.length;
		value = items[next].value;
		buttons[next]?.focus();
	}

	function onkeydown(e: KeyboardEvent, index: number) {
		if (disabled) return;
		// Both axes: the compact row reads horizontally, the stacked one
		// vertically, and the same component is used for each.
		if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
			e.preventDefault();
			move(index, 1);
		} else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
			e.preventDefault();
			move(index, -1);
		}
	}
</script>

<div class={['segmented', { detailed, disabled }]} role="radiogroup" aria-label={ariaLabel}>
	{#each items as item, i (item.value)}
		{@const on = item.value === value}
		<button
			bind:this={buttons[i]}
			type="button"
			role="radio"
			class={['segment', { on }]}
			aria-checked={on}
			{disabled}
			tabindex={on ? 0 : -1}
			onclick={() => (value = item.value)}
			onkeydown={(e) => onkeydown(e, i)}
		>
			<span class="head">
				{#if item.icon}
					{@const Icon = item.icon}
					<Icon size={16} />
				{/if}
				<span class="label">{item.label}</span>
			</span>
			{#if item.hint}
				<span class="hint">{item.hint}</span>
			{/if}
		</button>
	{/each}
</div>

<style lang="scss">
	.segmented {
		box-sizing: border-box;
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: 1fr;
		gap: 4px;
		padding: 4px;
		border-radius: 14px;
		background: var(--alt-field, rgba(0, 0, 0, 0.25));
		border: 1px solid var(--alt-field-border, rgba(255, 255, 255, 0.06));
	}
	/* Three explained options do not fit a phone side by side, and the hint is
	   the part that would be cut. Stack them there instead. */
	@media (max-width: 560px) {
		.segmented.detailed {
			grid-auto-flow: row;
			grid-auto-columns: auto;
		}
	}
	.segmented.disabled {
		opacity: 0.55;
	}
	.segment {
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		justify-content: center;
		gap: 2px;
		min-width: 0;
		padding: 8px 12px;
		border: 1px solid transparent;
		border-radius: 10px;
		background: transparent;
		color: var(--alt-tx-2, #9ca3af);
		font: inherit;
		font-size: 0.95rem;
		text-align: left;
		cursor: pointer;
		transition:
			background 0.15s ease,
			color 0.15s ease;
	}
	.segmented:not(.detailed) .segment {
		align-items: center;
		justify-content: center;
		text-align: center;
	}
	.segment:hover:not(:disabled):not(.on) {
		background: var(--alt-chip, rgba(255, 255, 255, 0.07));
		color: var(--alt-tx, #fff);
	}
	.segment.on {
		background: var(--alt-acc-soft, rgba(111, 106, 248, 0.15));
		border-color: var(--alt-accent, #6f6af8);
		color: var(--alt-tx, #fff);
	}
	.segment:disabled {
		cursor: not-allowed;
	}
	.segment:focus-visible {
		outline: 2px solid var(--alt-accent, #6f6af8);
		outline-offset: 2px;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 7px;
		min-width: 0;
	}
	.label {
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.hint {
		font-size: 0.78rem;
		line-height: 1.35;
		color: var(--alt-mut, #6b7280);
	}
	.segment.on .hint {
		color: var(--alt-tx-2, #9ca3af);
	}
</style>
