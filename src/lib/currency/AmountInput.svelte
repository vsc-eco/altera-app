<script lang="ts">
	import { untrack } from 'svelte';
	import { Coin, Network, type CoinOnNetwork } from '../sendswap/utils/sendOptions';
	import CoinNetworkIcon from './CoinNetworkIcon.svelte';
	import { CoinAmount, formatUsd } from './CoinAmount';
	import { usdPerUnit } from './convert';
	import PillButton from '$lib/PillButton.svelte';
	import { DollarSign } from '@lucide/svelte';
	import NumberInput from '$lib/zag/NumberInput.svelte';
	import BigInput from './BigInput.svelte';
	import Select from '$lib/zag/Select.svelte';
	import { getHiveAssetName, getHbdAssetName } from '../../client';

	let {
		coinAmount = $bindable(),
		connectedCoinAmount,
		coinOpts,
		expressIn,
		maxAmount,
		balanceAmount,
		minAmount,
		onAmountChange,
		styleType = 'normal',
		hideUnit = false,
		borderless = false,
		hideNetwork = false,
		hideUsd = false,
		id = $bindable(''),
		disabled = false,
		emptyWhenZero = false
	}: {
		coinAmount: CoinAmount<Coin>;
		connectedCoinAmount?: CoinAmount<Coin>;
		coinOpts: CoinOnNetwork[];
		expressIn?: Coin;
		maxAmount?: CoinAmount<Coin>;
		/** What the "Balance:" line shows, when that is not the same as the most
		 *  the user may enter — a pool deposit caps Max below the balance to
		 *  leave HBD for the call's RC, and the balance itself is unchanged.
		 *  Defaults to `maxAmount`, so every other caller is unaffected. */
		balanceAmount?: CoinAmount<Coin>;
		minAmount?: CoinAmount<Coin>;
		onAmountChange?: (amount: CoinAmount<Coin>) => void;
		styleType?: 'normal' | 'big' | 'simple';
		hideUnit?: boolean;
		borderless?: boolean;
		hideNetwork?: boolean;
		hideUsd?: boolean;
		id?: string;
		disabled?: boolean;
		/** Show the empty placeholder, not "0", when the caller sets the
		 *  amount to zero. Off by default, so other callers are unchanged. */
		emptyWhenZero?: boolean;
	} = $props();

	let inputAmt: string = $state(coinAmount?.amount !== 0 ? coinAmount.toAmountString() : '');

	/** USD value of the typed amount, from the unrounded price: converting to
	 *  USD (2 places) showed "$0.00" for any custom-token amount under a cent
	 *  (17.12 drive). 0 = no amount or no price. */
	let inUsd = $state(0);
	const usdText = $derived(
		inUsd > 0 && inUsd < 0.01 ? '< $0.01' : inUsd > 0 ? formatUsd(inUsd) : ''
	);
	let error = $state('');
	const initialFirstOption = untrack(() => coinOpts[0]);
	let selected = $state.raw(initialFirstOption ?? { coin: Coin.unk, network: Network.unknown });
	let lastModification = $state.raw(
		new CoinAmount(coinAmount.toAmountString(), initialFirstOption?.coin ?? Coin.unk)
	);

	let externalSync = false;
	$effect(() => {
		// Always read dependencies to maintain tracking even when guard fires
		const currentMod = lastModification;
		const currentExpressIn = expressIn;
		const currentCoinAmtStr = coinAmount.toAmountString();

		if (externalSync) {
			externalSync = false;
			return;
		}
		if (!currentExpressIn || currentMod.coin.value === currentExpressIn.value) {
			if (currentCoinAmtStr !== currentMod.toAmountString()) coinAmount = currentMod;
		} else {
			const capturedMod = currentMod;
			capturedMod.convertTo(currentExpressIn, Network.lightning).then((coinAmt) => {
				if (untrack(() => lastModification) !== capturedMod) return;
				if (untrack(() => coinAmount.toAmountString()) !== coinAmt.toAmountString())
					coinAmount = coinAmt;
			});
		}
	});
	// Sync external coinAmount changes back to internal inputAmt
	$effect.pre(() => {
		// Read coinAmount to track reassignment from parent
		const ext = coinAmount;
		const extAmt = ext.amount;
		const modAmt = untrack(() => lastModification.amount);
		if (extAmt !== modAmt) {
			externalSync = true;
			inputAmt = emptyWhenZero && extAmt === 0 ? '' : ext.toAmountString();
			lastModification = ext;
		}
	});
	let lastConnected: CoinAmount<Coin> | undefined = $state();
	const quiet = $derived(
		selected.coin.value === Coin.unk.value ||
			(connectedCoinAmount && selected.coin.value === Coin.usd.value)
	);

	function setToMax() {
		inputAmt = maxAmount?.toAmountString() ?? '0';
	}

	let decimals = $derived(selected.coin.decimalPlaces);
	let min = $state<number>();
	let max = $state<number>();
	$effect(() => {
		if (!minAmount) {
			min = undefined;
			return;
		}
		if (minAmount.coin.value === selected.coin.value) {
			min = minAmount.toNumber();
			return;
		}
		(async () => {
			let convertTo = await minAmount.convertTo(selected.coin, Network.lightning);
			let convertBack = await convertTo.convertTo(minAmount.coin, Network.lightning);
			while (convertBack.toNumber() < minAmount.toNumber()) {
				convertTo = new CoinAmount(convertTo.amount + 1, selected.coin, true);
				convertBack = await convertTo.convertTo(minAmount.coin, Network.lightning);
			}
			min = convertTo.toNumber();
		})();
	});
	$effect(() => {
		if (!maxAmount) {
			max = undefined;
			return;
		}
		if (maxAmount.coin.value === selected.coin.value) {
			max = maxAmount.toNumber();
			return;
		}
		(async () => {
			const originalCoinValue = selected.coin.value;
			let convertTo = await maxAmount.convertTo(selected.coin, Network.lightning);
			let convertBack = await convertTo.convertTo(maxAmount.coin, Network.lightning);
			while (convertBack.toNumber() > maxAmount.toNumber()) {
				convertTo = new CoinAmount(convertTo.amount - 1, selected.coin, true);
				convertBack = await convertTo.convertTo(maxAmount.coin, Network.lightning);
			}
			// make sure it hasn't changed again while loop ran
			if (originalCoinValue === selected.coin.value) max = convertTo.toNumber();
		})();
	});

	/** Names the field for a screen reader: the asset chip beside it is the
	 *  visible label, but it is not associated with the input. */
	const amountLabel = $derived(
		selected?.coin?.label && selected.coin.value !== Coin.unk.value
			? `Amount in ${selected.coin.label}`
			: 'Amount'
	);

	let showMax = $derived(
		!disabled &&
			maxAmount !== undefined &&
			maxAmount.toAmountString() !==
				new CoinAmount(inputAmt ?? 0, selected.coin).toAmountString() &&
			selected.coin.value === maxAmount.coin.value
	);

	let showUsd = $derived(
		!hideUsd &&
			!(
				connectedCoinAmount?.coin.value === Coin.usd.value || selected.coin.value === Coin.usd.value
			)
	);

	$effect(() => {
		if (connectedCoinAmount) {
			untrack(() => {
				if (!lastConnected) {
					lastConnected = connectedCoinAmount;
					return;
				}
				if (connectedCoinAmount.toString() === lastConnected?.toString()) {
					return;
				}
				Promise.all([
					connectedCoinAmount.convertTo(selected.coin, Network.lightning),
					new CoinAmount(inputAmt, selected.coin).convertTo(
						connectedCoinAmount.coin,
						Network.lightning
					)
				]).then(([connectedInThis, thisInConnected]) => {
					if (thisInConnected.toString() === connectedCoinAmount.toString()) {
						return;
					}
					const amtString = connectedInThis.toAmountString();
					// do this first to stop future effects
					lastConnected = connectedCoinAmount;
					inputAmt = amtString;
				});
			});
		}
	});
	function updateAmount(newCoin: Coin) {
		if (lastModification.toNumber() === 0) {
			// Still propagate the coin change so parent bindings (and their derived
			// max/validation effects) see the new selection even when amount is 0.
			coinAmount = new CoinAmount(0, newCoin);
			lastModification = coinAmount;
			return;
		}
		if (lastModification.coin.value === newCoin.value) {
			showConverted(lastModification.toAmountString());
		} else {
			// The old amount in the new coin arrives later (a price read). An amount
			// typed meanwhile, or a later coin change, stands: a late answer used to
			// overwrite what was typed, and the swap then took the converted amount.
			const before = lastModification;
			lastModification
				.convertTo(newCoin, Network.lightning)
				.then((amt) => {
					const stale = untrack(
						() => lastModification !== before || selected.coin.value !== newCoin.value
					);
					if (!stale) showConverted(amt.toAmountString(true));
				})
				.catch((err) => {
					console.error('error converting', err.message);
				});
		}
	}
	/** A converted amount into the box, not counted as typed. The guard is set
	 *  only for a write that happens: set ahead of time it swallowed the next
	 *  keystroke (typed while converting, or when the text did not change). */
	function showConverted(text: string) {
		if (text === inputAmt) return;
		coinChangeUpdateGuard = true;
		inputAmt = text;
	}
	$effect(() => {
		const newCoinOpts = coinOpts;
		if (newCoinOpts.length === 0) {
			if (selected.coin !== Coin.unk) {
				selected = { coin: Coin.unk, network: Network.unknown };
			}
			return;
		}

		if (
			newCoinOpts.some(
				(coinOpt) =>
					coinOpt.coin.value === selected.coin.value &&
					coinOpt.network.value === selected.network.value
			)
		) {
			return;
		}
		// default to first new option on change
		const newDefaultCoinOpt = newCoinOpts[0];
		untrack(() => {
			updateAmount(newDefaultCoinOpt.coin);
		});
		selected = newDefaultCoinOpt;
	});
	let coinChangeUpdateGuard = false;
	$effect(() => {
		inputAmt;
		untrack(() => {
			if (coinChangeUpdateGuard) {
				coinChangeUpdateGuard = false;
				return;
			}
			lastModification = new CoinAmount(inputAmt, selected.coin);
			onAmountChange?.(lastModification);
			if (!inputAmt) {
				inUsd = 0;
				return;
			}
			const amount = new CoinAmount(inputAmt, selected.coin).toNumber();
			usdPerUnit(selected.coin)
				.then((price) => {
					inUsd = amount * price;
				})
				.catch(() => {
					inUsd = 0;
				});
		});
	});

	let debouncedMax = $state('');
	$effect(() => {
		let maxString = maxAmount?.toAmountString() ?? '';
		if (debouncedMax !== maxString) {
			debouncedMax = maxString;
		}
	});

	const displayLabel = $derived(
		selected.coin.value === Coin.hive.value
			? getHiveAssetName()
			: selected.coin.value === Coin.hbd.value
				? getHbdAssetName()
				: selected.coin.label
	);
	const displayUnit = $derived(
		selected.coin.value === Coin.hive.value
			? getHiveAssetName()
			: selected.coin.value === Coin.hbd.value
				? getHbdAssetName()
				: selected.coin.unit
	);
	/** The amount the "Balance:" line reports, which is the cap unless the
	 *  caller distinguishes them. */
	const shownBalance = $derived(balanceAmount ?? maxAmount);
	// Balance string with display unit (e.g. TESTS/TBD) for hive/hbd
	const balanceDisplay = $derived(
		shownBalance && selected.coin.value === shownBalance.coin.value
			? (() => {
					// At most 8 places, rounded down: an ETH balance printed all 18
					// ("0.017525370000000000 ETH" on the withdraw form, 17.12 drive).
					const dp = shownBalance.coin.decimalPlaces;
					const shown = Math.min(dp, 8);
					const n = Math.floor(Math.abs(shownBalance.amount) / 10 ** (dp - shown)) / 10 ** shown;
					const formatter = new Intl.NumberFormat(undefined, {
						useGrouping: true,
						minimumFractionDigits: shown,
						maximumFractionDigits: shown
					});
					return `${formatter.format(n)} ${displayUnit}`;
				})()
			: ''
	);
	const selectionItems = $derived(
		coinOpts.map((coinOpt) => ({
			...coinOpt,
			value: coinOpt.coin.value,
			label:
				coinOpt.coin.value === Coin.hive.value
					? getHiveAssetName()
					: coinOpt.coin.value === Coin.hbd.value
						? getHbdAssetName()
						: coinOpt.coin.label
		}))
	);
</script>

{#if styleType === 'normal'}
	<div class="normal-wrapper">
		<label for={id}>
			<span>
				{#if shownBalance !== undefined && selected.coin.value === shownBalance.coin.value}
					<span style="white-space: nowrap;">
						Balance:
						<span class="balance-amount">
							{balanceDisplay || shownBalance!.toPrettyString()}
						</span>
					</span>
				{/if}
			</span>
		</label>
		<div class={['amount-input', { borderless }]}>
			{#if selected.coin.value === Coin.usd.value}
				<DollarSign />
			{:else}
				<CoinNetworkIcon coin={selected.coin} network={selected.network} {hideNetwork} />
			{/if}
			{#key [selected, debouncedMax, min]}
				{#if quiet}
					<NumberInput
						bind:amount={inputAmt}
						bind:inputId={id}
						{max}
						{decimals}
						{min}
						{disabled}
						ariaLabel={amountLabel}
					/>
				{:else}
					<NumberInput
						bind:amount={inputAmt}
						bind:error
						bind:inputId={id}
						{max}
						{decimals}
						{min}
						{disabled}
						ariaLabel={amountLabel}
					/>
				{/if}
			{/key}
			{#if !hideNetwork && selected?.network?.label && selected.network.value !== Network.unknown.value}
				<span class="network-badge">
					{selected.network.value === Network.magi.value ? 'Magi' : 'Mainnet'}
				</span>
			{/if}
			{#if showMax}
				<div class="max-button-wrapper">
					<PillButton type="button" onclick={setToMax}>Max</PillButton>
				</div>
			{/if}
			{#if !hideUnit}
				<hr />
				{#if coinOpts.length > 1}
					<Select
						items={selectionItems}
						initial={selected.coin.value}
						onValueChange={(v) => {
							if (v.items[0] === undefined) return;
							if (v.items[0].value === Coin.unk.value) return;
							if (selected.coin.value !== v.items[0].value) {
								selected = v.items[0];
								updateAmount(selected.coin);
							}
						}}
					/>
				{:else}
					<div class="coin-label">
						{displayLabel}
					</div>
				{/if}
			{/if}
		</div>
		<span class={['bottom-info', { hidden: !(showUsd || error) }]}>
			{#if error != ''}
				<span class="error">
					{error}
				</span>
			{:else if showUsd && coinOpts && inputAmt !== '0' && (usdText || !inputAmt || selected.coin.value == Coin.unk.value)}
				<span class="approx-usd">
					Approx. USD value:
					{#if selected.coin.value != Coin.unk.value}
						{usdText || formatUsd(0)}
					{:else}
						Unknown
					{/if}
				</span>
			{/if}
		</span>
	</div>
{:else if styleType === 'simple'}
	<div class="simple-wrapper">
		{#key [selected, debouncedMax, min]}
			<NumberInput bind:amount={inputAmt} bind:inputId={id} {max} {decimals} {min} {disabled} />
		{/key}
		{#if showUsd && inputAmt && inputAmt !== '0' && usdText}
			<span class="simple-usd">{usdText.startsWith('<') ? usdText : `≈ ${usdText}`}</span>
		{/if}
	</div>
{:else}
	<div class="big-wrapper">
		<div class="amount-input">
			<label for={id}>
				{displayLabel}
			</label>
			{#key [selected, debouncedMax, min]}
				<BigInput bind:amount={inputAmt} bind:inputId={id} {decimals} {min} {disabled} />
			{/key}
		</div>
	</div>
{/if}

<style lang="scss">
	.normal-wrapper,
	.big-wrapper {
		:global(input) {
			border: none;
			color: var(--dash-text-primary);
			font-family: 'Nunito Sans', sans-serif;
			&:focus-visible {
				box-shadow: none;
			}
			&::placeholder {
				color: var(--dash-text-muted);
			}
		}
	}

	.normal-wrapper {
		position: relative;
		flex: 1;
		label {
			position: absolute;
			top: -1.25rem;
			right: 0.25rem;
			color: var(--dash-text-secondary);
			font-family: 'Nunito Sans', sans-serif;
			font-size: 0.8rem;
		}
		.balance-amount {
			font-family: 'Nunito Sans', sans-serif;
			font-weight: 400;
		}
		.amount-input {
			border: 1px solid var(--dash-card-border);
			background: var(--dash-swap-field-bg);
			color: var(--dash-text-primary);
			border-radius: 12px;
			display: flex;
			align-items: center;
			gap: 0.5rem;
			flex-basis: 1;
			box-sizing: border-box;
			&:has(:global(input):focus-visible) {
				box-shadow: 0 -1px inset #6f6af8;
				border-bottom-color: #6f6af8;
				outline: none;
				border-radius: 12px 12px 0 0;
				hr {
					border-color: #6f6af8;
					border-width: 1.5px;
				}
			}

			hr {
				height: 1.5rem;
				border-right: 1px solid var(--dash-card-border);
			}

			.max-button-wrapper {
				margin-right: 0.25rem;
				:global(button) {
					font-size: var(--text-sm);
					padding: 0.5rem 0.75rem;
					height: fit-content;
				}
			}
			.network-badge {
				margin-right: 0.25rem;
				padding: 0.25rem 0.55rem;
				border-radius: 12px;
				border: 1px solid var(--dash-accent-purple);
				color: var(--dash-accent-purple);
				font-size: var(--text-xs);
				font-weight: 600;
				letter-spacing: 0.02em;
				height: fit-content;
				white-space: nowrap;
				text-transform: uppercase;
			}
		}
		.amount-input.borderless {
			border: none;
			background: transparent;
			box-shadow: none;
			padding: 0;
			&:has(:global(input):focus-visible) {
				box-shadow: none;
				border: none;
				border-radius: 0;
			}
			:global(.icons img:nth-child(2)) {
				display: none;
			}
		}
		.coin-label {
			width: 4rem;
			text-align: center;
			color: var(--dash-text-primary);
			font-family: 'Nunito Sans', sans-serif;
		}
		.bottom-info {
			position: absolute;
			display: flex;
			flex-wrap: wrap;
			text-wrap: wrap;
			margin-bottom: 0;
			padding-top: 0.25rem;
			line-height: 1.2;
			&.hidden {
				visibility: hidden;
			}
			.error {
				font-size: var(--text-sm);
			}
		}
		.approx-usd {
			color: var(--dash-text-muted);
			font-size: var(--text-sm);
			font-family: 'Nunito Sans', sans-serif;
		}
		@media screen and (min-width: 450px) and (max-width: 650px) {
			.amount-input > .max-button-wrapper > :global(button) {
				background-color: transparent;
				padding: 0;
			}
			label {
				visibility: hidden;
			}
		}
	}
	.simple-wrapper {
		:global(input) {
			border: none;
			background: transparent;
			color: var(--dash-text-primary);
			font-family: 'Nunito Sans', sans-serif;
			font-size: 1.25rem;
			font-weight: 600;
			padding: 0;
			width: 100%;
			height: auto;
			&:focus-visible {
				box-shadow: none;
				outline: none;
			}
			&::placeholder {
				color: var(--dash-text-muted);
			}
		}
		.simple-usd {
			display: block;
			color: var(--dash-text-muted);
			font-size: 0.7rem;
			font-family: 'Nunito Sans', sans-serif;
			margin-top: 0.25rem;
		}
	}
	.big-wrapper {
		--text-size: 3rem;
		display: flex;
		justify-content: center;
		.amount-input {
			display: flex;
			align-items: flex-end;
			gap: 0.5rem;
			width: min-content;
			position: relative;
			label {
				margin: 0;
				position: absolute;
				left: calc(100% + 0.5rem);
				transform: translateY(-30%);
				color: var(--dash-text-primary);
				font-family: 'Nunito Sans', sans-serif;
			}
			:global(:input) {
				padding: 0;
				width: 100%;
				height: var(--text-size);
				border: none;
				&:focus-visible {
					box-shadow: none;
				}
			}
		}
	}
</style>
