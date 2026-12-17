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
-->
<script lang="ts">
	import HiveLogin from '$lib/auth/HiveLogin.svelte';

	let {
		assetLabel,
		networkLabel,
		magiOffered = true
	}: {
		assetLabel: string;
		networkLabel: string;
		/** The pickers list Magi (Advanced on). Off, the way to Magi is Advanced. */
		magiOffered?: boolean;
	} = $props();
</script>

<div class="hive-connect-notice">
	<p class="hive-connect-text">
		{assetLabel} on {networkLabel} is paid from a Hive account, which signs the swap. Enter your Hive
		username and sign with a Hive wallet to pay from it — or {magiOffered
			? 'pick Magi above'
			: 'turn on Advanced'} to swap the {assetLabel} you hold on Magi.
	</p>
	<div class="hive-connect-action">
		<HiveLogin label="Connect Hive account" />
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
		color: var(--dash-text-secondary);
		font-size: 0.8rem;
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
