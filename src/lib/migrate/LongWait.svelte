<!--
	Under a spinner: when it turns for longer than it should, the person learns that nothing
	is lost and can reach us. `what` is what is waited for; another one starts the clock anew.
-->
<script lang="ts">
	import { HELP } from '$lib/magiTransactions/problem';
	import Button from '$lib/ui/Button.svelte';

	let { what, minutes = 10 }: { what: string; minutes?: number } = $props();

	let long = $state(false);
	$effect(() => {
		void what;
		long = false;
		const timer = setTimeout(() => (long = true), minutes * 60_000);
		return () => clearTimeout(timer);
	});
</script>

{#if long}
	<div>
		<p>
			This takes longer than usual. Nothing is lost and nothing has to be signed again. You can
			close the page and look later. If it is the same tomorrow, write to us.
		</p>
		<Button variant="soft" href={HELP.href} target="_blank" rel="noopener">{HELP.label}</Button>
	</div>
{/if}

<style>
	div {
		margin-top: 0.75rem;
	}
	p {
		margin: 0 0 0.75rem;
		color: var(--dash-text-muted);
		font-size: 13px;
	}
</style>
