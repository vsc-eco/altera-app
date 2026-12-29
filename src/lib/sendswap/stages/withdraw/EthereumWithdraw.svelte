<script lang="ts">
	// ETH / USDC on Magi -> an Ethereum address (the EVM bridge's unmapETH /
	// unmapERC20). The BitcoinMainnetWithdraw flow with an Ethereum address:
	// the bridge itself refuses a vault or zero-address destination, and the
	// dry run in sendUtils shows its reason before anything is signed.
	import AmountInput from '$lib/currency/AmountInput.svelte';
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { Coin, Network, type CoinOnNetwork } from '$lib/sendswap/utils/sendOptions';
	import { useWithdrawState } from '$lib/sendswap/utils/txState.svelte';
	import {
		accountBalance,
		evmMinWithdrawal,
		evmProofFee,
		evmEthGasLimit,
		evmUsdcGas,
		getBalanceAmount
	} from '$lib/stores/currentBalance';
	import {
		describeEvmWithdraw,
		ethWithdrawFee,
		fetchEthBaseFee,
		fetchIsPlainAccount,
		usdcWithdrawFee
	} from '$lib/magiTransactions/eth/withdrawFee';
	import {
		belowMinimumMessage,
		bridgeMinimum,
		isBelowMinimum,
		minimumHint
	} from '$lib/sendswap/utils/bridgeMinimums';
	import { maxSendableSats } from '$lib/stores/btcSpendable';
	import { isAddress } from 'viem';
	import { getAuth } from '$lib/auth/store';
	import { evmWithdrawQuote } from '$lib/sendswap/utils/evmWithdrawQuote.svelte';
	import { ETH_NETWORK, ETH_PAYOUT_NOTE } from '$lib/sendswap/utils/ethNetworkCopy';

	let { editStage, open }: { editStage: (complete: boolean) => void; open: boolean } = $props();

	const txState = useWithdrawState();

	const assetCoin = $derived(txState.from?.coin ?? Coin.eth);
	let coinAmount = $state(new CoinAmount(0, Coin.eth));
	let inputId = $state('');
	let ethAddress = $state('');
	let ethAddressError = $state<string | undefined>(undefined);
	let isEthAddressValid = $state(false);
	// The address opens empty, never filled from the login (owner 17.12): the
	// user types where the funds go.

	// The bridge charges its Ethereum gas fee in the withdrawn asset; taking it
	// from the amount lets "max" go through. For USDC the bridge always takes it
	// from the amount (unmapERC20 never reads deduct_fee), so there is no box to
	// tick: the payload still says true, as before.
	let deductFee = $state(true);
	const isUsdc = $derived(assetCoin.value === Coin.usdc.value);

	// Its proving fee is charged on top either way (prooffee.go), so max leaves
	// room for it, as the BTC max leaves the miner fee (maxSendableSats).
	const proofFee = $derived(
		assetCoin.value === Coin.usdc.value ? $evmProofFee.usdc : $evmProofFee.eth
	);
	const proofFeeText = $derived(
		(proofFee / 10 ** assetCoin.decimalPlaces).toLocaleString(undefined, {
			maximumFractionDigits: 6
		}) + ` ${assetCoin.label}`
	);
	// Measured on testnet 11-19: requested 17:37:41, mined on Sepolia 17:40:36.
	// EVM-FEE-1: a withdrawal from the account's own balance is charged the most
	// its Ethereum transaction can burn, and the unused part comes back to the
	// account once the bridge has proven it mined (about half an hour). A
	// withdrawal is not a swap: what comes back returns to where it was paid from.
	const feeHint = $derived(
		(deductFee
			? 'The Ethereum gas comes out of the amount. '
			: 'The amount arrives as it is; the Ethereum gas is charged on top. ') +
			'The bridge holds it at the most the transaction can cost; what it does not burn comes ' +
			'back to your Magi balance after it arrives. ' +
			(proofFee > 0 ? `Its proving fee (${proofFeeText}) is charged on top either way.` : '')
	);

	// What the bridge holds for gas, sends and gives back, from its own settings
	// and today's Ethereum base fee (withdrawFee.ts). Review and the receipt
	// show the same figures (txState.evmWithdrawFee).
	let baseFee = $state<bigint | null>(null);
	$effect(() => {
		if (!open) return;
		let live = true;
		const read = () =>
			fetchEthBaseFee().then((b) => {
				if (live && b !== null) baseFee = b;
			});
		read();
		const timer = setInterval(read, 30_000);
		return () => {
			live = false;
			clearInterval(timer);
		};
	});
	// ETH: a plain address burns 21,000 gas; a contract may burn the whole
	// limit, so its "back later" is the least that returns.
	let recipientPlain = $state<boolean | null>(null);
	$effect(() => {
		recipientPlain = null;
		if (!open || isUsdc || !isEthAddressValid) return;
		const addr = ethAddress;
		let live = true;
		fetchIsPlainAccount(addr).then((p) => {
			if (live) recipientPlain = p;
		});
		return () => {
			live = false;
		};
	});
	const auth = $derived(getAuth()());
	const quote = evmWithdrawQuote(() => ({
		active: open,
		did: auth.value?.did,
		coin: assetCoin,
		address: isEthAddressValid ? ethAddress : ''
	}));
	const usdcMin = $derived($evmMinWithdrawal.usdc);
	const withdrawFee = $derived(
		isUsdc
			? usdcMin
				? usdcWithdrawFee(
						coinAmount.amount,
						usdcMin,
						proofFee,
						$evmUsdcGas.gasLimit,
						$evmUsdcGas.rate,
						baseFee,
						quote.gas,
						quote.usd
					)
				: undefined
			: ethWithdrawFee(
					coinAmount.amount,
					proofFee,
					$evmEthGasLimit,
					baseFee,
					deductFee,
					recipientPlain,
					{ gasLimit: quote.gasLimit, quote: quote.gas, usdPerUnit: quote.usd }
				)
	);
	const assetText = (units: number, digits: number) =>
		(units / 10 ** assetCoin.decimalPlaces).toLocaleString(undefined, {
			minimumFractionDigits: 2,
			maximumFractionDigits: digits
		}) + ` ${assetCoin.label}`;
	const exactText = (units: number) => assetText(units, isUsdc ? 6 : 8);
	const aboutText = (units: number) => assetText(units, isUsdc ? 2 : 6);
	const usdcText = (units: number) => assetText(units, 6);

	function onAddressInput(value: string) {
		ethAddress = value;
		if (!value) {
			isEthAddressValid = false;
			ethAddressError = undefined;
		} else if (isAddress(value)) {
			isEthAddressValid = true;
			ethAddressError = undefined;
		} else {
			isEthAddressValid = false;
			ethAddressError = 'Invalid Ethereum address.';
		}
		txState.toUsername = value;
	}

	$effect(() => {
		txState.deductFee = deductFee;
		txState.maxFee = undefined;
	});

	let max = $state(new CoinAmount(0, Coin.eth));
	$effect(() => {
		if (!open || !txState.from) return;
		const balance = getBalanceAmount($accountBalance, txState.from.coin, txState.from.network);
		max = new CoinAmount(maxSendableSats(balance.amount, proofFee), balance.coin, true);
	});

	/**
	 * The bridge's floor for this asset, and whether the typed amount clears it.
	 *
	 * The contract compares its minimum against the REQUESTED amount, before
	 * any fee handling (evm-mapping-contract HandleUnmapETH: "below minimum ETH
	 * withdrawal"), so this needs no fee estimate — unlike the Bitcoin unmap,
	 * which checks the amount again after the miner fee comes out of it.
	 *
	 * `deductFee` does not enter into it for the same reason. The contract's
	 * separate "amount does not cover the L1 fee cap" refusal is about the gas
	 * cap, which is priced at issue and is what the fee note below explains.
	 */
	const minimum = $derived(
		bridgeMinimum(assetCoin.value, Network.ethMainnet.value, 'withdraw', $evmMinWithdrawal)
	);
	const minimumLine = $derived(minimumHint(minimum, assetCoin));
	const belowMin = $derived(coinAmount.amount > 0 && isBelowMinimum(coinAmount.amount, minimum));
	const belowMinLine = $derived(
		belowMin ? belowMinimumMessage(minimum, assetCoin, 'withdraw') : null
	);
	const showFeeRows = $derived(!!withdrawFee && coinAmount.amount > 0 && !belowMin);
	const feeText = $derived(
		withdrawFee ? describeEvmWithdraw(withdrawFee, exactText, aboutText) : undefined
	);
	$effect(() => {
		txState.evmWithdrawFee = showFeeRows ? withdrawFee : undefined;
	});

	// Sync coinAmount -> state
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
			isEthAddressValid &&
			txState.from &&
			coinAmount.amount > 0 &&
			!belowMin &&
			coinAmount.amount <= (max?.amount ?? Number.MAX_SAFE_INTEGER)
		);
		editStage(valid);
	});

	const coinOptions: CoinOnNetwork[] = $derived(
		txState.from ? [txState.from] : [{ coin: assetCoin, network: Network.magi }]
	);
</script>

<div class="sections">
	<div class="section">
		<label for="eth-address">{ETH_NETWORK} address</label>
		<input
			id="eth-address"
			class="eth-address-input"
			type="text"
			placeholder="0x…"
			value={ethAddress}
			oninput={(e) => onAddressInput(e.currentTarget.value.trim())}
		/>
		<span class="hint">{ETH_PAYOUT_NOTE}</span>
		{#if ethAddressError}
			<span class="error-message">{ethAddressError}</span>
		{/if}
	</div>
	<div class="section">
		<label for={inputId}>Amount</label>
		<div class="amount-row">
			<div class="amount-input">
				<AmountInput
					bind:coinAmount
					coinOpts={coinOptions}
					expressIn={assetCoin}
					maxAmount={max}
					bind:id={inputId}
				/>
			</div>
		</div>
		{#if belowMinLine}
			<span class="error-message">{belowMinLine}</span>
		{:else if minimumLine}
			<span class="hint">{minimumLine}</span>
		{/if}
	</div>
	<div class="section fee-options" data-testid="evm-withdraw-fees">
		{#if !isUsdc}
			<!-- The bridge takes USDC's gas from the amount whatever this says
			     (unmapERC20 never reads deduct_fee), so only ETH has the box. -->
			<label class="checkbox-label">
				<input type="checkbox" bind:checked={deductFee} />
				<span>Deduct fee from amount</span>
			</label>
		{/if}
		{#if showFeeRows && feeText}
			<dl class="fee-rows">
				<div>
					<dt>{feeText.gasLabel}</dt>
					<dd>{feeText.gas}</dd>
				</div>
				<div class="strong">
					<dt>Arrives on Ethereum</dt>
					<dd>{feeText.arrives}</dd>
				</div>
				<div>
					<dt>Gas not burned, back on Magi later</dt>
					<dd>{feeText.back}</dd>
				</div>
				<div>
					<dt>Proving fee, on top</dt>
					<dd>{feeText.proof}</dd>
				</div>
				<div>
					<dt>Leaves your Magi balance</dt>
					<dd>{feeText.debit}</dd>
				</div>
			</dl>
			<span class="hint"
				>What the Ethereum transaction does not burn of the gas held comes back to your Magi
				balance, usually within an hour of arriving. It usually arrives on Ethereum within a few
				minutes.{withdrawFee?.maxFee
					? ' If the gas would cost more than the limit above, the withdrawal does not go through and the amount stays in your Magi balance.'
					: ''}</span
			>
		{:else if isUsdc}
			<span class="hint"
				>The bridge takes the Ethereum gas out of the amount{usdcMin
					? ` (at most ${usdcText(Math.floor(usdcMin / 2))})`
					: ''}{proofFee > 0 ? ` and charges a ${proofFeeText} proving fee on top` : ''}. What the
				gas does not burn comes back to your Magi balance after it arrives.</span
			>
		{:else}
			<span class="hint">{feeHint}</span>
		{/if}
	</div>
</div>

<style lang="scss">
	.sections {
		display: flex;
		flex-direction: column;
		gap: 1.5rem;
	}
	.section {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.eth-address-input {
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
	.fee-rows {
		margin: 0;
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		font-size: 0.875rem;
		div {
			display: flex;
			justify-content: space-between;
			gap: 1rem;
		}
		dt {
			opacity: 0.7;
		}
		dd {
			margin: 0;
			text-align: right;
		}
		.strong {
			font-weight: 600;
			dt {
				opacity: 1;
			}
		}
	}
	.error-message {
		color: var(--dash-accent-red);
		font-size: 0.875rem;
		margin-top: 0.25rem;
		display: block;
	}
</style>
