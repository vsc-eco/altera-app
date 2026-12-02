<script lang="ts">
	import { BTC_SENDER_REFUNDS_ACTIVE } from '$lib/constants';

	// A swap paid with Bitcoin that cannot complete goes back to the address that
	// sent the BTC, which the BTC mapping contract proves from the transaction
	// that funded it. It keeps about a month of Bitcoin blocks, so coins received
	// earlier (and an exchange's withdrawal) cannot be traced to their sender.

	let {
		/**
		 * Whether a Bitcoin refund address travels with the instruction as a
		 * fallback for the unprovable case. Only a Bitcoin wallet login has one:
		 * a Hive or EVM login has no Bitcoin address, so `refund_to` is omitted
		 * and the proven sender is the ONLY route a refund can take. Those users
		 * carry the most risk from paying out of an exchange, so they are the
		 * ones who need telling.
		 */
		hasBtcRefundFallback = true
	}: { hasBtcRefundFallback?: boolean } = $props();
</script>

{#if BTC_SENDER_REFUNDS_ACTIVE}
	<p class="btc-sender-notice">
		Send from your own Bitcoin wallet, using coins it received within the last month. If the swap
		cannot complete, the BTC goes back to the address that sent it. Coins sent from an exchange, or
		received more than about a month ago, cannot be traced to their sender and wait for a manual
		refund.
		{#if !hasBtcRefundFallback}
			<strong
				>This account has no Bitcoin address, so that is the only way a refund can reach you — there
				is no second address to fall back on. Do not send from an exchange.</strong
			>
		{/if}
	</p>
{/if}

<style lang="scss">
	.btc-sender-notice {
		color: var(--dash-text-secondary);
		font-size: 0.8rem;
		line-height: 1.4;
		margin: 0.25rem 0;
	}
</style>
