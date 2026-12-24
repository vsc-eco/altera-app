<script lang="ts">
	/** The two ways to a token on OsaSwap. Nothing while listing is not open. */
	import Button from '$lib/ui/Button.svelte';
	import { filesOpen } from './files';
</script>

{#if filesOpen()}
	<div class="start">
		<Button href="/custom-tokens?new">Make a new token</Button>
		<Button href="/migrate">Move a token from Hive Engine</Button>
	</div>
{/if}

<style>
	.start {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin: 12px 0;
	}
</style>
