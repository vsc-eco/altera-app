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

<!--
	The refusal itself is NOT shown here. This component is mounted once per
	namespace (EVM and BTC), both read the same `loginError` store, and in the
	connect dialog each one sits inside an `.option-button` — a
	`position: absolute; inset: 0` click target over its row. So one message
	was painted twice, out of flow, across the buttons underneath it.
	`ConnectModal` renders it once, in the dialog's own layout.
-->
<PillButton styleType="outline" onclick={connect}>Connect Wallet</PillButton>
