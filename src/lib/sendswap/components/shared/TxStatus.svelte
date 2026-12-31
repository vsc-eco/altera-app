<script lang="ts">
	import WaveLoading from '$lib/components/WaveLoading.svelte';
	import PillButton from '$lib/PillButton.svelte';
	import { X, ArrowLeftRight } from '@lucide/svelte';
	import { goto } from '$app/navigation';
	import { startSwapToHbd, type StatusAction } from '$lib/sendswap/utils/swapToHbd';

	let {
		status = { message: '', isError: false },
		waiting = false,
		abort = () => {},
		showHiveWarning = false
	}: {
		status?: { message: string; isError: boolean; action?: StatusAction };
		waiting?: boolean;
		abort?: () => void;
		showHiveWarning?: boolean;
	} = $props();

	/**
	 * The way out a failure offers, performed here: `sendUtils` runs outside
	 * any component, so it names the action (`swapToHbdAction`) and this does
	 * the navigating. "Not enough RC" is the one that has one — RC on Magi is
	 * the HBD you hold there, so swapping into HBD is the other way to get it
	 * besides depositing, and the swap card opens already set to that pair
	 * with the recipient on your own account.
	 */
	function runAction(action: StatusAction) {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- static route; resolve() not exported in this kit version
		goto(startSwapToHbd(action.fromCoin));
	}

	// Portal action: moves the node out of the current stacking/filter context
	// (the Dialog backdrop uses `backdrop-filter: blur(10px)`, which would
	// otherwise capture any child's backdrop-filter and stack two blurs).
	function portal(node: HTMLElement) {
		document.body.appendChild(node);
		return {
			destroy() {
				node.remove();
			}
		};
	}

	// While the waiting overlay is visible, disable the Dialog's own
	// backdrop-filter via a body attribute (see :global rule in the style block).
	$effect(() => {
		if (!waiting) return;
		document.body.setAttribute('data-waiting-signature', '');
		return () => document.body.removeAttribute('data-waiting-signature');
	});
</script>

{#if status.message}
	<div class="status-wrapper">
		<span class="sm-caption">Status</span>
		<p class={{ status: !status.isError, error: status.isError }}>{status.message}</p>
		{#if status.action}
			<div class="status-action">
				<PillButton onclick={() => runAction(status.action!)} theme="secondary">
					<ArrowLeftRight size={16} />
					{status.action.label}
				</PillButton>
			</div>
		{/if}
	</div>
{/if}
{#if waiting}
	<div class="waiting-overlay" use:portal>
		<div class="waiting-card">
			<WaveLoading size={32} />
			<div class="info">
				<p>Waiting for signature</p>
				<span>
					<PillButton onclick={() => abort()} theme="secondary" styleType="invert">
						<X /> Cancel
					</PillButton>
				</span>
				{#if showHiveWarning}
					<p class="warning">
						<b class="error">Warning:</b> Transaction may still occur if it is authorized later via your
						hive wallet.
					</p>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style lang="scss">
	.status-wrapper {
		margin-top: 1rem;
		display: flex;
		flex-direction: column;
		line-height: 1.2;
	}
	.status-action {
		margin-top: 0.75rem;
		display: flex;
		justify-content: flex-start;
	}
	/* Neutralise the Dialog's own blurred backdrop while the waiting overlay
	   is visible — otherwise the dialog backdrop creates a filter context that
	   makes any child or sibling backdrop-filter look washed out or doubled. */

	.waiting-overlay {
		position: fixed;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		background-color: var(--dash-overlay);
		backdrop-filter: var(--dash-overlay-blur);
		-webkit-backdrop-filter: var(--dash-overlay-blur);
		pointer-events: auto;
		z-index: 2147483647;
		.waiting-card {
			font-weight: 500;
			padding: 1.75rem 2rem;
			display: flex;
			flex-direction: column;
			align-items: center;
			background: var(--dash-wash);
			border: 1px solid var(--dash-card-border);
			border-radius: 27px;
			height: min-content;
			.info {
				display: flex;
				flex-direction: column;
				align-items: center;
				gap: 0.5rem;
				.warning {
					max-width: 20rem;
					text-align: center;
				}
			}
		}
	}

	:global(body[data-waiting-signature] [data-part='backdrop']) {
		backdrop-filter: none !important;
		-webkit-backdrop-filter: none !important;
		background-color: transparent !important;
	}
</style>
