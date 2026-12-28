<script lang="ts">
	/**
	 * The wait, said out loud before anything leaves the wallet, with a box to
	 * tick.
	 *
	 * A deposit paid from Ethereum shows up on Magi about 30 minutes later
	 * (finality, then a header proof batched up to 10 min, then the credit), and
	 * in the meantime there is nothing to see. People read that as a failure and
	 * send it again: on 2026-12-26/27 one wallet sent 24 USDC->HIVE swaps in a
	 * day, two or three of them within minutes of each other and carrying the
	 * SAME `min_amount_out`. The first moved a shallow pool's price, the copies
	 * missed that minimum and each went back to Ethereum about 0.4 USDC lighter.
	 *
	 * So this is not small print. It sits on the confirm step, in its own box,
	 * and the send button stays disabled until the box is ticked. The three
	 * things it has to say — about 30 minutes, do not send it again, a resend
	 * can fail and costs fees — are the content; the wording may change.
	 *
	 * The tick is per visit, not remembered: it is an acknowledgement of THIS
	 * send, and a stored "yes" would make it furniture.
	 */
	import { Notice } from '$lib/ui';
	import { getUniqueId } from '$lib/zag/idgen';

	let {
		kind,
		acknowledged = $bindable(false),
		disabled = false
	}: {
		/** A swap says what a resend costs; a plain deposit cannot fail on
		 *  slippage, so it says what a resend does instead. */
		kind: 'deposit' | 'swap';
		/** Ticked. The caller keeps the send button disabled until it is. */
		acknowledged?: boolean;
		/** True once the send is under way: the box stops being changeable. */
		disabled?: boolean;
	} = $props();

	const id = `evm-deposit-wait-${getUniqueId()}`;
</script>

<div class="evm-deposit-wait" data-testid="evm-deposit-wait">
	<Notice
		tone="warn"
		title="This takes about 30 minutes."
		hint={kind === 'swap'
			? 'Ethereum finalizes the payment (about 13-15 minutes), the bridge proves that block (batched, up to 10 more), and only then does the swap run on Magi. Nothing shows up before that, on this screen or in your transactions. A second swap sent meanwhile is a second swap: both run, the first moves the price, and the one that misses its minimum is sent back to your Ethereum address less the bridge and network fees.'
			: 'Ethereum finalizes the payment (about 13-15 minutes), the bridge proves that block (batched, up to 10 more), and only then is your balance credited. Nothing shows up before that, on this screen or in your transactions. Sending again does not make the first one arrive sooner - it deposits twice.'}
	>
		{#if kind === 'swap'}
			Your swap only runs after Ethereum finalizes the payment and the bridge proves it.
			<b>Do not send it again</b> while it is pending: a second swap from a small pool can fail on slippage
			and comes back to you minus fees.
		{:else}
			Your deposit only arrives on Magi after Ethereum finalizes it and the bridge proves it.
			<b>Do not send it again</b> while it is pending - it would deposit twice, and each one pays its
			own fees.
		{/if}
	</Notice>
	<label class="ack" for={id}>
		<input {id} type="checkbox" bind:checked={acknowledged} {disabled} />
		<span>
			I understand this takes about 30 minutes, and I will not send it again while it is pending.
		</span>
	</label>
</div>

<style lang="scss">
	.evm-deposit-wait {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		box-sizing: border-box;
	}
	.ack {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		cursor: pointer;
		font-size: 0.875rem;
		line-height: 1.35;
		// base.scss gives every <label> `width: max-content` and a left margin,
		// which on a 390px phone pushed this sentence off the side of the screen
		// in one unwrapped line. A sentence is not a field label.
		width: auto;
		max-width: 100%;
		margin-left: 0;
		input {
			height: auto;
			margin-top: 0.15rem;
			flex: none;
		}
		span {
			min-width: 0;
		}
	}
</style>
