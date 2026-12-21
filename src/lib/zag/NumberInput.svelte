<script lang="ts">
	import * as numberInput from '@zag-js/number-input';
	import { normalizeProps, useMachine } from '@zag-js/svelte';
	import { untrack } from 'svelte';

	type Props = {
		amount: string;
		error?: string;
		decimals?: number;
		min?: number;
		max?: number;
		inputId?: string;
		disabled?: boolean;
		/**
		 * Accessible name for the field. The visible label is the asset chip
		 * beside it, which is not associated with the input, so without this a
		 * screen reader announces an unnamed spin button.
		 */
		ariaLabel?: string;
	};
	let {
		amount = $bindable(),
		error = $bindable(),
		decimals = 2,
		min: minProp,
		max = Number.MAX_SAFE_INTEGER,
		inputId = $bindable(),
		disabled = false,
		ariaLabel
	}: Props = $props();

	let min = $derived(minProp ?? 10 ** -decimals);

	function inRange(val: number) {
		return val >= min && val <= max;
	}
	let invalid = $state(false);
	let blurred = $state(false);
	function trimOutput(val: number) {
		if (Number.isNaN(val)) {
			return '';
		}
		return Number(val.toFixed(decimals)).toString();
	}

	let value = $state('');
	/** The `amount` this box last wrote itself. An empty `amount` from outside
	 *  (the swap card empties Buy when Sell is cleared, and Sell when Buy is)
	 *  must empty the box; an empty one the box wrote (a lone "." while
	 *  typing) must not, or the keystroke is lost. */
	let ownAmount: string | null = null;

	function setErrors(amt: number) {
		if (amt < min) {
			error = `Amount must be at least ${min.toFixed(decimals)}`;
		} else if (amt > max) {
			error = 'Amount exceeds available balance';
		} else {
			error = '';
		}
	}
	$effect(() => {
		max;
		min;
		if (amount) setErrors(Number(amount));
		invalid = api.value !== '' && !inRange(api.valueAsNumber);
	});

	const id = $props.id();
	// IMPORTANT: Do NOT wrap useMachine in $derived() — it causes the machine to be
	// recreated on every value change (infinite loop). The machine handles reactive
	// context updates internally through the getter pattern.
	const service = useMachine(numberInput.machine, {
		id,
		min: 0,
		locale: 'en-US',
		get disabled() {
			return disabled;
		},
		get step() {
			return 10 ** -decimals;
		},
		allowOverflow: false,
		get formatOptions() {
			return {
				style: 'decimal' as const,
				useGrouping: false,
				minimumFractionDigits: 0,
				maximumFractionDigits: decimals
			};
		},
		get value() {
			return value;
		},
		onValueChange(details) {
			value = details.value;
			if (error !== undefined) {
				invalid = details.value !== '' && !inRange(details.valueAsNumber);
				if (!invalid) error = '';
			}
			amount = trimOutput(details.valueAsNumber);
			ownAmount = amount;
			setErrors(details.valueAsNumber);
		}
	});
	const api = $derived(numberInput.connect(service, normalizeProps));
	$effect(() => {
		const forId = api.getLabelProps().for ?? undefined;
		if (inputId !== forId) inputId = forId;
	});
	$effect(() => {
		const next = amount;
		if (next) {
			// Whatever set it, the box now stands for this amount: a later
			// empty one is not the box's own clear from before.
			ownAmount = next;
		} else {
			// Before, an emptied amount was skipped here, so the box kept its
			// old number: cleared Sell left Buy showing it, and the next key
			// typed in Buy was added to that stale number (owner 17.12).
			untrack(() => {
				if (next !== ownAmount && value !== '') value = '';
			});
			return;
		}
		untrack(() => {
			if (amount !== trimOutput(api.valueAsNumber)) {
				value = amount;
				if (error !== undefined) {
					invalid = value !== '' && !inRange(Number(value));
					if (!invalid) error = '';
				}
			}
		});
	});
</script>

<div {...api.getRootProps()}>
	<div {...api.getScrubberProps()}></div>
	<input
		{...api.getInputProps()}
		aria-label={ariaLabel}
		class={{ invalid: invalid && blurred }}
		placeholder="0"
		onfocus={() => (blurred = false)}
		onblur={() => (blurred = true)}
		onkeydown={(e) => {
			// Arrow-up/down step the value by 10^-decimals, which for
			// crypto amount fields (8 decimals BTC, 3 decimals HIVE)
			// is an unintentional nuisance — one keystroke adds
			// 0.00000001 BTC. Block them entirely.
			if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
				e.preventDefault();
				e.stopPropagation();
			}
			// Treat comma as decimal separator — prevent the comma and
			// insert a dot so Zag processes it as the decimal point.
			if (e.key === ',') {
				e.preventDefault();
				document.execCommand('insertText', false, '.');
			}
		}}
	/>
	<!-- <div class="triggers">
		<button {...api.getIncrementTriggerProps()}>
			<ChevronUp />
		</button>
		<button {...api.getDecrementTriggerProps()}>
			<ChevronDown />
		</button>
	</div> -->
</div>

<style lang="scss">
	[data-part='root'] {
		display: flex;
		align-items: center;
		position: relative;
		flex-grow: 1;
	}
	.triggers {
		display: flex;
		flex-direction: column;
		position: absolute;
		right: 0;
	}
	[data-part='input'] {
		width: 90%;
		max-width: 100%;
		min-width: 0;
		flex-grow: 1;
		padding-right: var(--number-input-padding-right, 2rem);
		font-family: 'Nunito Sans', sans-serif;
		color: var(--dash-text-primary);
		background: transparent;
		&.invalid {
			color: var(--negative-text);
		}
		&::placeholder {
			color: var(--dash-text-muted);
		}
	}
	[data-part='increment-trigger'],
	[data-part='decrement-trigger'] {
		height: 1rem;
		border: none;
		background-color: transparent;
		cursor: pointer;
		display: flex;
		align-items: center;
		color: var(--dash-text-muted);
		&:hover {
			color: var(--dash-text-primary);
		}
		&:active {
			color: var(--fg);
			transform: scale(0.98);
		}
	}
</style>
