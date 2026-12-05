<script lang="ts">
	/**
	 * An optional Bitcoin refund address, offered to a login that cannot produce
	 * one (a Hive or EVM login) when it pays a swap with BTC.
	 *
	 * The contract refunds a failed swap to the address that SENT the BTC, proven
	 * by the mapping bot, and that proof is the primary path — it needs nothing
	 * from the login. But when the proof races the map or cannot be made, an
	 * instruction with no `refund_to` leaves the BTC HELD for a manual release.
	 * Naming an address here is the fallback that lets it go home by itself.
	 *
	 * Deliberately optional and never pre-filled: blank behaves exactly as today.
	 * The rule lives in bitcoin/swapDeposit.ts (`checkBtcRefundAddress`), which
	 * the builder enforces too — this component only renders it.
	 */
	let {
		value = $bindable(''),
		error = null,
		testnet = false
	}: {
		/** The address as typed; '' means "no fallback", which is allowed. */
		value?: string;
		/** `checkBtcRefundAddress`'s reason, or null when it is happy. */
		error?: string | null;
		testnet?: boolean;
	} = $props();
</script>

<div class="refund-field">
	<label for="btc-refund-address" class="refund-label">Bitcoin refund address (optional)</label>
	<div class="refund-input-wrap" class:error={!!error}>
		<input
			id="btc-refund-address"
			type="text"
			bind:value
			placeholder={testnet ? 'tb1... (optional)' : 'bc1... (optional)'}
			autocomplete="off"
			spellcheck="false"
		/>
	</div>
	{#if error}
		<p class="refund-hint refund-warn">{error}</p>
	{:else}
		<p class="refund-hint">
			A failed swap goes back to the address you send the BTC from. Add one here only as a backup,
			for the case where that address cannot be proven — without it the BTC waits for a manual
			refund instead.
		</p>
	{/if}
</div>

<style>
	/* Follows the convention the swap surfaces already use: --dash-* tokens with
	   a literal fallback, so this renders correctly both inside the dashboard
	   shell (QuickSwap) and outside it (/swap's review dialog). */
	.refund-field {
		display: flex;
		flex-direction: column;
		width: 100%;
		margin: 0.75rem 0 0;
	}
	.refund-label {
		font-size: 0.75rem;
		color: var(--dash-text-muted, rgba(255, 255, 255, 0.6));
		margin-bottom: 0.35rem;
	}
	.refund-input-wrap {
		display: flex;
		align-items: center;
		background: var(--dash-swap-field-bg);
		border: 1px solid var(--dash-card-border);
		border-radius: 16px;
		padding: 0.875rem 1rem;
	}
	.refund-input-wrap.error {
		border-color: var(--dash-accent-red, #e2595b);
	}
	.refund-input-wrap input {
		flex: 1;
		min-width: 0;
		background: none;
		border: none;
		outline: none;
		color: inherit;
		font: inherit;
	}
	.refund-hint {
		margin: 0.35rem 0 0;
		font-size: 0.75rem;
		line-height: 1.45;
		color: var(--dash-text-muted, rgba(255, 255, 255, 0.6));
	}
	.refund-warn {
		color: var(--dash-accent-red, #e2595b);
	}
</style>
