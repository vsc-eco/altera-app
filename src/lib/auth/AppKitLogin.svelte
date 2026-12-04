<script lang="ts">
	import { openModal } from '$lib/auth/reown';
	import PillButton from '../PillButton.svelte';
	import { _reownAuthStore, loginRetry, loginError } from './store';

	let { namespace }: { namespace?: 'eip155' | 'bip122' } = $props();

	function connect(e: MouseEvent) {
		// Clear the last refusal: it belongs to the previous attempt, and
		// leaving it up next to a fresh spinner reads as this one failing.
		loginError.set(undefined);
		_reownAuthStore.set({ status: 'pending' });
		let target = e.target as HTMLButtonElement;
		target.disabled = true;
		let unsub = _reownAuthStore.subscribe((v) => {
			if (v.status != 'pending') {
				if (target) target.disabled = false;
				unsub();
			}
		});
		openModal(namespace);
		loginRetry.set('idle');
	}
</script>

<PillButton styleType="outline" onclick={connect}>Connect Wallet</PillButton>
{#if $loginError}
	<!-- A wallet Altera refuses used to drop straight back to signed-out with
	     the reason only in the console, which reads as the button not working. -->
	<p class="login-error" role="alert">{$loginError}</p>
{/if}

<style>
	.login-error {
		margin: 0.5rem 0 0;
		color: var(--dash-error, #ef4444);
		font-size: var(--font-size-label, 0.95rem);
		line-height: 1.35;
		text-align: left;
	}
</style>
