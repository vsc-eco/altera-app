<!--
	Paying a swap with HIVE or HBD held on Hive L1, from a login that cannot
	sign on Hive.

	The source is offered to every login: the HIVE/HBD leave a Hive account in
	the same Hive transaction as the swap (the gateway deposit op `send()`
	prepends), and a Hive account can be connected to sign that — type the
	username, sign with Keychain, HiveAuth, Ledger, Peak Vault or MetaMask
	Snap. Hiding the source instead left a BTC or EVM login no route at all to
	the HIVE it holds on Hive: the card showed Magi, where that balance is not.

	So the card asks here, next to the amount, rather than letting Review
	explain it after a button press. The connected Hive account becomes the
	active login (Hive takes priority in `authStore`) and the ordinary Hive-L1
	swap path runs from there — nothing about the signing changes.

	The words are the owner's (17.12), the same as for an EVM or Bitcoin
	wallet: "Connect a Hive wallet to swap HBD.", no chain, no "pay".
-->
<script lang="ts">
	import HiveLogin from '$lib/auth/HiveLogin.svelte';

	let { assetLabel }: { assetLabel: string } = $props();
</script>

<div class="hive-connect-notice">
	<p class="hive-connect-text">Connect a Hive wallet to swap {assetLabel}.</p>
	<div class="hive-connect-action">
		<HiveLogin label="Connect Hive wallet" />
	</div>
</div>

<style lang="scss">
	.hive-connect-notice {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin: 0.5rem 0 0;
		padding: 0.75rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 12px;
		background: oklch(from var(--dash-accent) l c h / 0.06);
	}
	.hive-connect-text {
		margin: 0;
		color: var(--dash-text-primary);
		font-size: 0.85rem;
		line-height: 1.4;
	}
	.hive-connect-action {
		display: flex;
		/* The dialog trigger is a full-width PillButton by default, which reads
		   as the card's primary action — it is not. */
		:global(button) {
			margin: 0;
			width: auto;
		}
	}
</style>
