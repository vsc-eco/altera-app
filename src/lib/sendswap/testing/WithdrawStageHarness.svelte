<script lang="ts">
	// Test-only wrapper for a withdraw stage: the stages read their tx state
	// from context and report completeness through `editStage`, so a test needs
	// both sides of that wiring. Takes the stage as a prop rather than one
	// harness per screen — Bitcoin and Ethereum differ in what they enforce but
	// not in how they are mounted.
	import { provideTxState, type TxState } from '$lib/sendswap/utils/txState.svelte';
	import type { Component } from 'svelte';

	let {
		txState,
		stage,
		onEditStage
	}: {
		txState: TxState;
		stage: Component<{ editStage: (complete: boolean) => void; open: boolean }>;
		/** Called with every completeness verdict, so a test can assert the
		 *  stage refuses to advance. */
		onEditStage: (complete: boolean) => void;
	} = $props();
	// svelte-ignore state_referenced_locally
	provideTxState(txState);
	const Stage = $derived(stage);
</script>

<Stage editStage={onEditStage} open={true} />
