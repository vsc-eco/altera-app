<script lang="ts">
	/**
	 * Stands in for StepsMachine in a page test: puts the page's own TxState in
	 * `txStateProbe`, so the test can play the swap card's part (the recipient
	 * it chose) and see what the page itself does to it.
	 */
	import { useTxState } from '$lib/sendswap/utils/txState.svelte';
	import { txStateProbe } from './txStateProbe';

	txStateProbe.state = useTxState();
</script>
