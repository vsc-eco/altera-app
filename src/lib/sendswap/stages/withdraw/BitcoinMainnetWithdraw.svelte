<script lang="ts">
	import { getAuth } from '$lib/auth/store';
	import AmountInput from '$lib/currency/AmountInput.svelte';
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { Coin, Network, type CoinOnNetwork } from '$lib/sendswap/utils/sendOptions';
	import { useWithdrawState } from '$lib/sendswap/utils/txState.svelte';
	import { accountBalance, getBalanceAmount } from '$lib/stores/currentBalance';
	import { validate, Network as BtcNetwork } from 'bitcoin-address-validation';
	import { checkBtcRecipient, fetchUserBtcDepositAddress } from '$lib/sendswap/utils/btcAddressGuard';
	import {
		estimateBtcUnmapFee,
		type BtcFeeEstimate
	} from '$lib/magiTransactions/bitcoin/btcFeeEstimate';
	import BtcVaultRotationNotice from '$lib/sendswap/components/BtcVaultRotationNotice.svelte';
	import { payoutFeeLimit } from '$lib/sendswap/utils/payoutFeeLimit';
	import { usdPerUnit } from '$lib/currency/convert';
	import { BTC_MIN_UNMAP_SATS, numberFormatLanguage } from '$lib/constants';
	import {
		belowMinimumMessage,
		bridgeMinimum,
		isBelowMinimum,
		minimumHint
	} from '$lib/sendswap/utils/bridgeMinimums';

	let { editStage, open }: { editStage: (complete: boolean) => void; open: boolean } = $props();

	const txState = useWithdrawState();
	const auth = $derived(getAuth()());

	let coinAmount = $state(new CoinAmount(0, Coin.btc));
	let inputId = $state('');
	let btcAddress = $state('');
	let btcAddressError = $state<string | undefined>(undefined);
	let isBtcAddressValid = $state(false);

	// The user's own BTC deposit address (bridge-controlled). Withdrawing to it
	// returns funds to the vault and strands them, so we refuse it.
	let depositAddress = $state<string | null>(null);
	let fetchedForDid = $state<string | null>(null);
	$effect(() => {
		const did = auth.value?.did ?? null;
		if (!did || did === fetchedForDid) return;
		fetchedForDid = did;
		depositAddress = null;
		fetchUserBtcDepositAddress(did).then((a) => {
			if (auth.value?.did === did) depositAddress = a;
		});
	});
	const depositBlock = $derived(checkBtcRecipient(btcAddress.trim(), depositAddress));

	// The address opens empty, never filled from the login (owner 17.12): the
	// user types where the funds go.

	let deductFee = $state(false);
	let maxFeeRaw = $state('');
	let btcFeeEstimate = $state<BtcFeeEstimate | null>(null);
	let btcUsd = $state(0);
	$effect(() => {
		if (!open) return;
		let live = true;
		usdPerUnit(Coin.btc)
			.then((p) => {
				if (live) btcUsd = p;
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	});
	$effect(() => {
		if (!open) return;
		let cancelled = false;
		estimateBtcUnmapFee().then((est) => {
			if (!cancelled) btcFeeEstimate = est;
		});
		return () => {
			cancelled = true;
		};
	});
	function formatSats(sats: number): string {
		return new Intl.NumberFormat(numberFormatLanguage, { useGrouping: true }).format(
			Math.max(0, Math.round(sats))
		);
	}

	function onAddressInput(value: string) {
		btcAddress = value;
		if (!value) {
			isBtcAddressValid = false;
			btcAddressError = undefined;
		} else if (validate(value, BtcNetwork.mainnet)) {
			isBtcAddressValid = true;
			btcAddressError = undefined;
		} else {
			isBtcAddressValid = false;
			btcAddressError = 'Invalid Bitcoin mainnet address.';
		}
		txState.toUsername = value;
	}

	/** The limit signed when the field is left empty (payoutFeeLimit): the fee is
	 *  set when the bridge sends, so a withdrawal never goes out with none. */
	const autoMaxFee = $derived(
		payoutFeeLimit({
			coin: Coin.btc,
			amount: coinAmount.amount,
			fee: btcFeeEstimate?.maxSats ?? null,
			usdPerUnit: btcUsd
		})
	);
	// Sync deductFee and maxFee into state
	$effect(() => {
		const own = maxFeeRaw ? parseInt(maxFeeRaw) : NaN;
		txState.deductFee = deductFee;
		txState.maxFee = own > 0 ? own : autoMaxFee ? Number(autoMaxFee.maxFee) : undefined;
	});

	let max = $state(new CoinAmount(0, Coin.btc));
	$effect(() => {
		if (!open || !txState.from) return;
		max = getBalanceAmount($accountBalance, txState.from.coin, txState.from.network);
	});

	/**
	 * The unmap floor, and the two ways an amount can fall under it.
	 *
	 * btc-mapping-contract checks Bitcoin's dust limit twice in HandleUnmap:
	 * against the requested amount, and — when the miner fee is deducted from
	 * the amount rather than added on top — against what is left after it
	 * ("amount too small to cover fees"). The second one is why this screen
	 * needs the fee estimate the Review step already fetches: 1,000 sats with
	 * "deduct fee" on is a valid request that the contract still refuses.
	 *
	 * The estimate is a LOWER bound (it skips the contract's change outputs),
	 * so this catches the clear-cut cases and does not pretend to be exact;
	 * the contract remains the authority.
	 */
	const minimum = $derived(bridgeMinimum(Coin.btc.value, Network.btcMainnet.value, 'withdraw'));
	const minimumLine = $derived(minimumHint(minimum, Coin.btc));
	const belowMin = $derived(coinAmount.amount > 0 && isBelowMinimum(coinAmount.amount, minimum));
	/** With the fee coming out of the amount, what the bridge would actually
	 *  send; null while no estimate has arrived or the fee is added on top. */
	const netAfterFee = $derived(
		deductFee && btcFeeEstimate && coinAmount.amount > 0
			? coinAmount.amount - btcFeeEstimate.maxSats
			: null
	);
	const netBelowMin = $derived(netAfterFee != null && netAfterFee < BTC_MIN_UNMAP_SATS);
	const amountError = $derived.by(() => {
		if (belowMin) return belowMinimumMessage(minimum, Coin.btc, 'withdraw');
		if (netBelowMin)
			return (
				`With the fee deducted this would send about ${Math.max(0, netAfterFee ?? 0).toLocaleString(numberFormatLanguage)} sats, ` +
				`under the ${BTC_MIN_UNMAP_SATS}-sat minimum: the bridge refuses it. Raise the amount or add the fee on top.`
			);
		return null;
	});

	// Sync coinAmount → state
	let lastSyncedAmt = '';
	$effect(() => {
		if (!open) return;
		const amt = coinAmount.toAmountString();
		if (amt === lastSyncedAmt) return;
		lastSyncedAmt = amt;
		txState.fromAmount = amt;
		txState.toAmount = amt;
	});

	// Signal stage completion
	$effect(() => {
		if (!open) return;
		const valid = !!(
			isBtcAddressValid &&
			!depositBlock.blocked &&
			txState.from &&
			coinAmount.amount > 0 &&
			!belowMin &&
			!netBelowMin &&
			coinAmount.amount <= (max?.amount ?? Number.MAX_SAFE_INTEGER)
		);
		editStage(valid);
	});

	const coinOptions: CoinOnNetwork[] = $derived(
		txState.from ? [txState.from] : [{ coin: Coin.btc, network: Network.magi }]
	);
</script>

<div class="sections">
	<BtcVaultRotationNotice />
	<div class="section">
		<label for="btc-address">Bitcoin Address</label>
		<input
			id="btc-address"
			class="btc-address-input"
			type="text"
			placeholder="bc1q…"
			value={btcAddress}
			oninput={(e) => onAddressInput(e.currentTarget.value.trim())}
		/>
		{#if btcAddressError}
			<span class="error-message">{btcAddressError}</span>
		{:else if depositBlock.blocked}
			<span class="error-message">{depositBlock.reason}</span>
		{/if}
	</div>
	<div class="section">
		<label for={inputId}>Amount</label>
		<div class="amount-row">
			<div class="amount-input">
				<AmountInput
					bind:coinAmount
					coinOpts={coinOptions}
					expressIn={txState.from?.coin ?? Coin.btc}
					maxAmount={max}
					bind:id={inputId}
				/>
			</div>
		</div>
		{#if amountError}
			<span class="error-message">{amountError}</span>
		{:else if minimumLine}
			<span class="hint">{minimumLine}</span>
		{/if}
	</div>
	<div class="section fee-options">
		<label class="checkbox-label">
			<input type="checkbox" bind:checked={deductFee} />
			<span>Deduct fee from amount</span>
		</label>
		<span class="hint">Fee is subtracted from your withdrawal instead of added on top</span>
		<div class="fee-row">
			<div class="fee-field">
				<label for="estimated-fee">Estimated Fee</label>
				<div id="estimated-fee" class="fee-display">
					{#if btcFeeEstimate}
						~{formatSats(btcFeeEstimate.minSats)} - {formatSats(btcFeeEstimate.maxSats)} sats
					{:else}
						…
					{/if}
				</div>
				<span class="hint">Approximate network fee at the current base rate</span>
			</div>
			<div class="fee-field">
				<label for="max-fee">Max fee (sats)</label>
				<input
					id="max-fee"
					class="max-fee-input"
					type="number"
					min="0"
					placeholder={autoMaxFee ? formatSats(autoMaxFee.units) : ''}
					bind:value={maxFeeRaw}
				/>
				<span class="hint"
					>Above this the withdrawal does not go through and your BTC stays on Magi</span
				>
			</div>
		</div>
	</div>
</div>

<style lang="scss">
	.sections {
		display: flex;
		flex-direction: column;
		gap: 1.5rem;
	}
	.btc-address-input,
	.max-fee-input {
		width: 100%;
		box-sizing: border-box;
		background: var(--card-bg, transparent);
		border: 1px solid var(--border-color, #444);
		border-radius: 8px;
		padding: 0.75rem 1rem;
		color: inherit;
		font-size: 1rem;
		&::placeholder {
			opacity: 0.4;
		}
		&:focus {
			outline: none;
			border-color: var(--dash-accent-blue, #4a9eff);
		}
	}
	.amount-row {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		.amount-input {
			flex-grow: 1;
			height: 65px;
		}
	}
	.fee-options {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.checkbox-label {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		cursor: pointer;
		input {
			height: auto;
		}
	}
	.hint {
		font-size: 0.8rem;
		opacity: 0.6;
	}
	.fee-row {
		display: flex;
		gap: 1rem;
		margin-top: 0.75rem;
	}
	.fee-field {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		label {
			font-size: 0.9rem;
		}
	}
	.fee-display {
		width: 100%;
		box-sizing: border-box;
		background: var(--card-bg, transparent);
		border: 1px solid var(--border-color, #444);
		border-radius: 8px;
		padding: 0.75rem 1rem;
		color: inherit;
		font-size: 1rem;
		opacity: 0.85;
	}
	.error-message {
		color: var(--dash-accent-red);
		font-size: 0.875rem;
		margin-top: 0.25rem;
		display: block;
	}
</style>
