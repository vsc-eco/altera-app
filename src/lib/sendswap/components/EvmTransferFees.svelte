<script lang="ts">
	// ETH or USDC sent from Magi to an Ethereum address on the Transfer page:
	// the bridge's minimum and fees, as the Withdraw page shows them
	// (EthereumWithdraw.svelte). The figures come from the same code:
	// withdrawFee.ts prices them, bridgeMinimums.ts gives the floor and
	// describeEvmWithdraw words them. `send()` builds the same unmapETH /
	// unmapERC20 call for a transfer as for a withdrawal.
	import { isAddress } from 'viem';
	import { getAuth } from '$lib/auth/store';
	import { evmWithdrawQuote } from '$lib/sendswap/utils/evmWithdrawQuote.svelte';
	import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
	import {
		evmMinWithdrawal,
		evmProofFee,
		evmEthGasLimit,
		evmUsdcGas
	} from '$lib/stores/currentBalance';
	import {
		describeEvmWithdraw,
		ethWithdrawFee,
		fetchEthBaseFee,
		fetchIsPlainAccount,
		usdcWithdrawFee,
		type EvmWithdrawFee
	} from '$lib/magiTransactions/eth/withdrawFee';
	import {
		belowMinimumMessage,
		bridgeMinimum,
		isBelowMinimum,
		minimumHint
	} from '$lib/sendswap/utils/bridgeMinimums';

	let {
		coin,
		amount,
		address,
		deductFee = $bindable(true),
		fee = $bindable(),
		belowMin = $bindable(false)
	}: {
		/** ETH or USDC. */
		coin: Coin;
		/** The amount in the coin's smallest units. */
		amount: number;
		/** The bare 0x address the bridge pays. */
		address: string;
		deductFee?: boolean;
		/** Out: the priced fee, for Review and the receipt. */
		fee?: EvmWithdrawFee;
		/** Out: the amount is under the bridge's minimum. */
		belowMin?: boolean;
	} = $props();

	const isUsdc = $derived(coin.value === Coin.usdc.value);
	// The bridge takes USDC's gas from the amount whatever the payload says
	// (unmapERC20 never reads deduct_fee), so it is always on for USDC.
	$effect(() => {
		if (isUsdc && !deductFee) deductFee = true;
	});

	const proofFee = $derived(isUsdc ? $evmProofFee.usdc : $evmProofFee.eth);
	const assetText = (units: number, digits: number) =>
		(units / 10 ** coin.decimalPlaces).toLocaleString(undefined, {
			minimumFractionDigits: 2,
			maximumFractionDigits: digits
		}) + ` ${coin.label}`;
	const exactText = (units: number) => assetText(units, isUsdc ? 6 : 8);
	const aboutText = (units: number) => assetText(units, isUsdc ? 2 : 6);
	const proofFeeText = $derived(
		(proofFee / 10 ** coin.decimalPlaces).toLocaleString(undefined, {
			maximumFractionDigits: 6
		}) + ` ${coin.label}`
	);

	// Today's Ethereum base fee, re-read every 30 s while the route is open.
	let baseFee = $state<bigint | null>(null);
	$effect(() => {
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
		if (isUsdc || !isAddress(address)) return;
		const addr = address;
		let live = true;
		fetchIsPlainAccount(addr).then((p) => {
			if (live) recipientPlain = p;
		});
		return () => {
			live = false;
		};
	});

	const auth = $derived(getAuth()());
	const quote = evmWithdrawQuote(() => ({ active: true, did: auth.value?.did, coin, address }));
	const usdcMin = $derived($evmMinWithdrawal.usdc);
	const withdrawFee = $derived(
		isUsdc
			? usdcMin
				? usdcWithdrawFee(
						amount,
						usdcMin,
						proofFee,
						$evmUsdcGas.gasLimit,
						$evmUsdcGas.rate,
						baseFee,
						quote.gas,
						quote.usd
					)
				: undefined
			: ethWithdrawFee(amount, proofFee, $evmEthGasLimit, baseFee, deductFee, recipientPlain, {
					gasLimit: quote.gasLimit,
					quote: quote.gas,
					usdPerUnit: quote.usd
				})
	);

	// The bridge compares its minimum with the requested amount, before any
	// fee (HandleUnmapETH / HandleUnmapERC20), as the Withdraw page says.
	const minimum = $derived(
		bridgeMinimum(coin.value, Network.ethMainnet.value, 'withdraw', $evmMinWithdrawal)
	);
	const minimumLine = $derived(minimumHint(minimum, coin));
	const under = $derived(amount > 0 && isBelowMinimum(amount, minimum));
	const belowMinLine = $derived(under ? belowMinimumMessage(minimum, coin, 'withdraw') : null);
	const showFeeRows = $derived(!!withdrawFee && amount > 0 && !under);
	const feeText = $derived(
		withdrawFee ? describeEvmWithdraw(withdrawFee, exactText, aboutText) : undefined
	);

	$effect(() => {
		belowMin = under;
		fee = showFeeRows ? withdrawFee : undefined;
	});
	$effect(() => () => {
		fee = undefined;
		belowMin = false;
	});
</script>

<div class="evm-transfer-fees" data-testid="evm-transfer-fees">
	{#if belowMinLine}
		<span class="error-message">{belowMinLine}</span>
	{:else if minimumLine}
		<span class="hint">{minimumLine}</span>
	{/if}
	{#if !isUsdc}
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
			>What the Ethereum transaction does not burn of the gas held comes back to your Magi balance,
			usually within an hour of arriving. It usually arrives on Ethereum within a few minutes.{withdrawFee?.maxFee
				? ' If the gas would cost more than the limit above, the withdrawal does not go through and the amount stays in your Magi balance.'
				: ''}</span
		>
	{:else if proofFee > 0}
		<span class="hint"
			>The bridge takes the Ethereum gas {deductFee ? 'out of the amount' : 'on top'} and charges a
			{proofFeeText} proving fee on top. What the gas does not burn comes back to your Magi balance after
			it arrives.</span
		>
	{/if}
</div>

<style lang="scss">
	// The Withdraw page's styles (EthereumWithdraw.svelte), so the two read alike.
	.evm-transfer-fees {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin-top: 0.75rem;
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
		display: block;
	}
</style>
