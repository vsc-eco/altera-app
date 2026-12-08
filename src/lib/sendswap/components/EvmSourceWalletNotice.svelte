<!--
	Paying a swap with ETH or USDC held on Ethereum, from a login that cannot
	sign on Ethereum — a Hive one.

	The mirror of HiveSourceConnectNotice, one chain over, with one difference
	that decides the shape of this card: there is nothing to connect FIRST.

	Hive needs an account named and a wallet signature before the swap can even
	be built, so that notice carries a Connect button. Ethereum does not: the
	swap is one transfer to the bridge vault whose calldata carries the
	instruction (evmSwapDeposit.ts), and the wallet that signs it is chosen at
	Review from the wallets this browser announces (EIP-6963) — the same way the
	Ethereum deposit page does it. Asking for a connection here would either be
	a second login (Reown would adopt the wallet, and after a Hive logout that
	wallet becomes the login) or a step with nothing behind it.

	So this says what will be asked for and what it costs, and stops the card
	looking like it knows a balance it cannot read: the figure is the wallet's
	own, on a chain, under an address nobody has named yet.
-->
<script lang="ts">
	let { assetLabel }: { assetLabel: string } = $props();
</script>

<div class="evm-wallet-notice">
	<p class="evm-wallet-text">
		{assetLabel} on Ethereum is paid by your own Ethereum wallet, which signs the transfer at the last
		step — your {assetLabel} balance there is not something this account can read, so no figure is shown.
		You stay signed in as you are; the wallet signs that one transfer and nothing else, and Ethereum charges
		its own gas in ETH.
	</p>
</div>

<style lang="scss">
	.evm-wallet-notice {
		margin: 0.5rem 0 0;
		padding: 0.75rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 12px;
		background: oklch(from var(--dash-accent) l c h / 0.06);
	}
	.evm-wallet-text {
		margin: 0;
		color: var(--dash-text-secondary);
		font-size: 0.8rem;
		line-height: 1.4;
	}
</style>
