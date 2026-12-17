import type { TxState } from '$lib/sendswap/utils/txState.svelte';

/** Filled by TxStateProbe.svelte with the TxState of the page it is mounted in. */
export const txStateProbe: { state?: TxState } = {};
