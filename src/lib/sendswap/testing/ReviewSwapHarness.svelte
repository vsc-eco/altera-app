<script lang="ts">
	// Test-only wrapper: ReviewSwap reads its tx state from context. It mounts
	// inactive and becomes active after mount, as it does in StepsMachine.
	import { onMount } from 'svelte';
	import { provideTxState, type TxState } from '$lib/sendswap/utils/txState.svelte';
	import ReviewSwap from '$lib/sendswap/stages/ReviewSwap.svelte';

	let {
		txState,
		next,
		goHome,
		onSent,
		active = $bindable(false)
	}: {
		txState: TxState;
		next: () => void;
		goHome: () => void;
		/** What StepsMachine does with a route that broadcasts outside send():
		 *  it sets txId, which moves the flow to Complete. */
		onSent?: (id: string) => void;
		/** Close and reopen the stage, as the steps machine does — the dialog
		 *  is never unmounted, so this is the only way to see what it keeps. */
		active?: boolean;
	} = $props();
	// svelte-ignore state_referenced_locally
	provideTxState(txState);
	onMount(() => {
		active = true;
	});
</script>

<ReviewSwap
	popup
	isActive={active}
	status={{ message: '', isError: false }}
	{next}
	{goHome}
	{onSent}
/>
