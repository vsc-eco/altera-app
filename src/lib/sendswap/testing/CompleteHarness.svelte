<script lang="ts">
	// Test-only wrapper: Complete reads its tx state from context.
	import { provideTxState, type TxState } from '$lib/sendswap/utils/txState.svelte';
	import Complete from '$lib/sendswap/stages/Complete.svelte';

	let { txState }: { txState: TxState } = $props();
	// svelte-ignore state_referenced_locally
	provideTxState(txState);
</script>

<Complete txId="test-tx" />
