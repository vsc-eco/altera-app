<!--
	What the Magi chain did with a transaction that was just signed. Hive having taken it says
	nothing yet: Magi can still refuse it, and nothing moves then.
-->
<script lang="ts">
	import Notice from '$lib/ui/Notice.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import { awaitL2Result } from './l2Result';
	import { refusedAfter, type Problem } from './problem';

	let {
		txId,
		done,
		settled = $bindable(false)
	}: {
		txId: string;
		/** Said once it has been carried out. */
		done: string;
		/** True once it has been carried out. */
		settled?: boolean;
	} = $props();

	let problem = $state.raw<Problem | null>(null);
	let slow = $state(false);

	$effect(() => {
		const tx = txId;
		[settled, problem, slow] = [false, null, false];
		if (!tx) return;
		const gone = new AbortController();
		void (async () => {
			while (!gone.signal.aborted) {
				const r = await awaitL2Result(tx, { timeoutMs: 90_000, signal: gone.signal });
				if (gone.signal.aborted) return;
				if (r.state === 'confirmed') return (settled = true);
				if (r.state === 'failed') return (problem = refusedAfter(r.error));
				slow = true;
			}
		})();
		return () => gone.abort();
	});
</script>

{#if problem}
	<Notice tone="error" title={problem.title}>{problem.message}</Notice>
{:else if settled}
	<Notice tone="success" title={done} />
{:else}
	<Spinner show label="Signed. Waiting for Magi to carry it out" />
	{#if slow}
		<Notice title="It takes longer than usual.">
			Do not sign it again. You can close this, the result shows in your transactions.
		</Notice>
	{/if}
{/if}
