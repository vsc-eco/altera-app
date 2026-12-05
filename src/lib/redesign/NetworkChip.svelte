<script lang="ts">
	/**
	 * Which chain the app is pointed at, in the header.
	 *
	 * Nothing else on screen says. Balances, the asset names and every
	 * signature change with the network, so a testnet session that LOOKS like
	 * mainnet is the one mistake worth a permanent pixel — and the reassuring
	 * half matters too, so mainnet is labelled rather than silent.
	 *
	 * Read once on mount: the network lives in `localStorage` and nothing can
	 * change it without the preferences page's `location.reload()`. Rendering
	 * nothing until then is deliberate — SSR cannot know the answer, and a
	 * chip that says "Mainnet" for a frame on a testnet session is worse than
	 * no chip at all.
	 */
	import { onMount } from 'svelte';
	import { FlaskConical, Globe, SlidersHorizontal } from '@lucide/svelte';
	import {
		PRESETS,
		currentNetworkChoice,
		readNetworkSettings,
		type NetworkChoice
	} from '$lib/network/presets';

	const FACE: Record<NetworkChoice, { icon: typeof Globe; label: string; warn: boolean }> = {
		'vsc-mainnet': { icon: Globe, label: PRESETS['vsc-mainnet'].label, warn: false },
		'vsc-testnet': { icon: FlaskConical, label: PRESETS['vsc-testnet'].label, warn: true },
		custom: { icon: SlidersHorizontal, label: 'Custom', warn: true }
	};

	let choice = $state<NetworkChoice | undefined>(undefined);
	onMount(() => {
		try {
			choice = currentNetworkChoice(readNetworkSettings(localStorage));
		} catch {
			// Private windows and blocked site data throw; say nothing rather
			// than claim a network we could not read.
			choice = undefined;
		}
	});

	const face = $derived(choice ? FACE[choice] : undefined);
	const title = $derived(
		!face
			? ''
			: face.warn
				? `${face.label} — balances and transactions here are not real money. Change it in Preferences.`
				: `${face.label} — change it in Preferences`
	);
</script>

{#if face}
	{@const Icon = face.icon}
	<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- static route; resolve() not exported in this kit version -->
	<a class={['net-chip', { warn: face.warn }]} href="/preferences" {title}>
		<Icon size={14} />
		<span class="net-label">{face.label}</span>
	</a>
{/if}

<style lang="scss">
	/* Shaped like `.rc-badge` in AltShell — the two sit side by side and are
	   both read-outs of the session rather than buttons. */
	.net-chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 34px;
		padding: 0 12px;
		border-radius: 999px;
		background: var(--alt-field);
		border: 1px solid var(--alt-field-border);
		color: var(--alt-tx-2);
		font-size: 12.5px;
		font-weight: 600;
		white-space: nowrap;
		text-decoration: none;
	}
	.net-chip:hover {
		color: var(--alt-tx);
		border-color: var(--alt-card-border);
	}
	/* Anything that is not mainnet is money-shaped but not money. */
	.net-chip.warn {
		background: var(--dash-warn-bg);
		border-color: var(--dash-warn-border);
		color: var(--dash-warn-fg);
	}
	.net-chip.warn:hover {
		color: var(--dash-warn-fg);
		border-color: var(--dash-warn-fg);
	}

	/* Below the nav's wrap point the header is already two rows; the icon
	   alone still says which of the two a chip means, and the colour carries
	   the warning. */
	@media (max-width: 560px) {
		.net-chip {
			height: 30px;
			padding: 0 9px;
		}
		.net-label {
			display: none;
		}
	}
</style>
