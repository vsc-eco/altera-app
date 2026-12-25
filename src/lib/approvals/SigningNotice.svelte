<!-- What came of a member's click. -->
<script lang="ts" generics="T">
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import Button from '$lib/ui/Button.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import type { Signing } from './signing.svelte';

	let {
		signing,
		shown,
		others,
		busy = $bindable(false)
	}: { signing: Signing<T>; shown: T; others: string[]; busy?: boolean } = $props();
	const waits = $derived(signing.waits(shown));
</script>

<div class="said">
	{#if signing.flow.trouble}
		<ProblemNotice problem={signing.flow.trouble} onretry={() => signing.flow.look()} />
	{/if}
	{#if signing.flow.problem}
		<ProblemNotice problem={signing.flow.problem} onretry={signing.again} bind:busy />
	{:else if signing.flow.sent}
		<Notice title="Signed. Waiting for Magi to carry it out." />
	{:else if waits}
		<Notice title={`${waits}: signed by you, waiting for the second signature.`}>
			{others.map((o) => `@${o}`).join(' or ')} gets it in Keychain. It shows here once it has gone through.
			Nothing happens if nobody signs within 24 hours.
			{#snippet actions()}
				<Button variant="ghost" onclick={() => signing.anew()}>Sign anew</Button>
			{/snippet}
		</Notice>
	{/if}
</div>

<style>
	.said:not(:empty) {
		margin-bottom: 0.75rem;
	}
</style>
