<script lang="ts">
	// Test-only stage for StepsMachine: a button that advances, and what the
	// machine passes down. Only the active stage gets `next`, so only it renders
	// (a popup stage keeps the one under it visible).
	let {
		next,
		abort,
		status,
		waiting = false
	}: {
		next?: () => void;
		abort?: () => void;
		status?: { message: string; isError: boolean };
		waiting?: boolean;
	} = $props();
</script>

{#if next}
	<button onclick={() => next?.()}>go</button>
	<button onclick={() => abort?.()}>cancel</button>
	<p data-testid="status">{status?.message ?? ''}</p>
	<p data-testid="waiting">{waiting ? 'waiting' : 'idle'}</p>
{/if}
