<!--
	The status cell for a transaction whose money LEAVES Magi for Ethereum.

	Magi confirming the call is not the money arriving: the bridge still has to
	spend out of its Ethereum vault, minutes to an hour later. A plain
	"confirmed" there says the opposite of what is true, so this cell says
	which of the two steps the row is on.
-->
<script lang="ts">
	import { PAYOUT_LABELS } from '$lib/magiTransactions/eth/ethPayout';
	import type { EthPayout } from '$lib/stores/ethPayoutStore';

	let { payout }: { payout: EthPayout } = $props();
</script>

<td>
	<span class="chip {payout.state === 'sent' ? 'good' : payout.slow ? 'warn' : 'working'}">
		{PAYOUT_LABELS[payout.state]}
	</span>
</td>

<style>
	td {
		justify-content: center;
	}
	.chip {
		display: inline-block;
		padding: 0.15rem 0.5rem;
		border-radius: 999px;
		font-size: var(--text-xs, 0.72rem);
		line-height: 1.5;
		white-space: nowrap;
	}
	.chip.working {
		background: var(--dash-accent-purple-light, rgba(111, 106, 248, 0.12));
		color: var(--dash-accent-purple, #6f6af8);
	}
	.chip.good {
		background: var(--dash-badge-green-bg, rgba(34, 197, 94, 0.15));
		color: var(--dash-badge-green-text, #22c55e);
	}
	.chip.warn {
		background: var(--dash-warn-bg, rgba(251, 191, 36, 0.12));
		color: var(--dash-warn-fg, #fbbf24);
	}
</style>
