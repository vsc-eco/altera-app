<!--
	Paying a swap from Ethereum or Bitcoin with a login that is not that
	wallet. The owner's rule (17.12): the asset paid must be in the connected
	wallet, so the card says to connect it, and nothing else. Review stays shut
	until it is (`walletNeededToPay`).

	The Hive case keeps its own notice (HiveSourceConnectNotice): connecting a
	Hive account makes it the login by itself, because Hive takes priority in
	`authStore`. A wallet does not. Connected under a Hive login it would sit
	behind it and the card would keep asking. So for a Hive login the Hive
	session is ended once the wallet has connected, and the wallet is the login
	from then on. That is said under the button.

	When: each time the wallet dialog closes, and only if a wallet of the right
	kind is connected by then (`onModalClose`). Not on the first account event:
	opening the dialog restores a stored session, "connected" for a moment and
	dropped when the wallet does not confirm it, and acting on that signed the
	user out of Hive with no wallet behind it (seen in Chrome 17.12). Closing
	the dialog without connecting leaves the Hive login as it was.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { get } from 'svelte/store';
	import { onModalClose, openModalUntilShown } from '$lib/auth/reown';
	import { _reownAuthStore, getAuth, loginError, type Auth } from '$lib/auth/store';
	import PillButton from '$lib/PillButton.svelte';

	let { wallet, assetLabel }: { wallet: 'evm' | 'btc'; assetLabel: string } = $props();

	const auth = $derived(getAuth()());
	const walletName = $derived(wallet === 'evm' ? 'an EVM wallet' : 'a Bitcoin wallet');
	/** The chain by name: the Bitcoin network's label is "BTC Mainnet". */
	const chainName = $derived(wallet === 'evm' ? 'Ethereum' : 'Bitcoin');
	const buttonLabel = $derived(wallet === 'evm' ? 'Connect EVM wallet' : 'Connect Bitcoin wallet');
	const hiveName = $derived(auth.value?.provider === 'aioha' ? auth.value.username : undefined);

	let stopWaiting: (() => void) | undefined;
	onDestroy(() => {
		stopWaiting?.();
		// A check already scheduled after a close sees this and does nothing.
		stopWaiting = undefined;
	});

	function connect() {
		loginError.set(undefined);
		const didPrefix = wallet === 'evm' ? 'did:pkh:eip155:' : 'did:pkh:bip122:';
		const connected = (v: Auth) =>
			v.status === 'authenticated' && !!v.value?.did?.startsWith(didPrefix);
		const hive = auth.value?.provider === 'aioha' ? auth.value : undefined;
		if (hive) {
			// Already connected behind the Hive login (an EVM login that
			// connected Hive on top): only the Hive session has to go.
			if (connected(get(_reownAuthStore))) {
				void hive.logout();
				return;
			}
			stopWaiting?.();
			stopWaiting = onModalClose(() => {
				// AppKit's account event lands after the call that caused it
				// (sideWallet.ts SETTLE_MS), so give it a moment before reading.
				setTimeout(() => {
					if (!stopWaiting || !connected(get(_reownAuthStore))) return;
					stopWaiting();
					stopWaiting = undefined;
					void hive.logout();
				}, 1500);
			});
		}
		openModalUntilShown(wallet === 'evm' ? 'eip155' : 'bip122');
	}
</script>

<div class="wallet-connect-notice">
	<p class="wallet-connect-text">
		Connect {walletName} to pay with {assetLabel} on {chainName}.
	</p>
	<div class="wallet-connect-action">
		<PillButton styleType="outline" onclick={connect}>{buttonLabel}</PillButton>
	</div>
	{#if hiveName}
		<p class="wallet-connect-note sm-caption">This signs you out of @{hiveName}.</p>
	{/if}
</div>

<style lang="scss">
	.wallet-connect-notice {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin: 0.5rem 0 0;
		padding: 0.75rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 12px;
		background: oklch(from var(--dash-accent) l c h / 0.06);
	}
	.wallet-connect-text {
		margin: 0;
		color: var(--dash-text-primary);
		font-size: 0.85rem;
		line-height: 1.4;
	}
	.wallet-connect-note {
		margin: 0;
		color: var(--dash-text-secondary);
	}
	.wallet-connect-action {
		display: flex;
		:global(button) {
			margin: 0;
			width: auto;
		}
	}
</style>
