<script lang="ts">
	/**
	 * Which chain the app is pointed at, in the header — but only when that is
	 * not the real one.
	 *
	 * Nothing else on screen says. Balances, the asset names and every
	 * signature change with the network, so a testnet session that LOOKS like
	 * mainnet is the one mistake worth a permanent pixel. Mainnet itself stays
	 * silent: it is what all but a handful of sessions are, and a chip that is
	 * always there is a chip nobody reads — which would cost the warning the
	 * attention it exists for. Preferences still shows the network in full.
	 *
	 * Read once on mount: the network lives in `localStorage` and nothing can
	 * change it without the preferences page's `location.reload()`. Rendering
	 * nothing until then is deliberate — SSR cannot know the answer, and this
	 * chip's absence is itself the mainnet reading, so a frame of it on a
	 * testnet session would be worse than a frame of nothing.
	 */
	import { onMount } from 'svelte';
	import { FlaskConical, SlidersHorizontal } from '@lucide/svelte';
	import {
		PRESETS,
		currentNetworkChoice,
		readNetworkSettings,
		type NetworkChoice
	} from '$lib/network/presets';

	/** Mainnet is absent on purpose, and `face` below is undefined for it. */
	const FACE: Partial<
		Record<NetworkChoice, { icon: typeof FlaskConical; label: string; title: string }>
	> = {
		'vsc-testnet': {
			icon: FlaskConical,
			label: PRESETS['vsc-testnet'].label,
			title:
				'Testnet — balances and transactions here are not real money. Change it in Preferences.'
		},
		// Not "not real money": custom is anything that is not a preset, and
		// that includes mainnet with a hand-edited asset name, where the funds
		// are entirely real.
		custom: {
			icon: SlidersHorizontal,
			label: 'Custom',
			title: 'Custom chain settings — check them in Preferences before you sign.'
		}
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
</script>

{#if face}
	{@const Icon = face.icon}
	<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- static route; resolve() not exported in this kit version -->
	<a class="net-chip" href="/preferences" title={face.title}>
		<Icon size={14} />
		<span class="net-label">{face.label}</span>
	</a>
{/if}

<style lang="scss">
	/* Shaped like `.rc-badge` in AltShell — the two sit side by side and are
	   both read-outs of the session rather than buttons. Only ever rendered
	   for a network that is money-shaped but not money, so the warn tone is
	   unconditional. */
	.net-chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 34px;
		padding: 0 12px;
		border-radius: 999px;
		background: var(--dash-warn-bg);
		border: 1px solid var(--dash-warn-border);
		color: var(--dash-warn-fg);
		font-size: 12.5px;
		font-weight: 600;
		white-space: nowrap;
		text-decoration: none;
	}
	.net-chip:hover {
		border-color: var(--dash-warn-fg);
	}

	/* Below the nav's wrap point the header is already two rows; the flask
	   alone still says "not real", and the colour carries the warning. */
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
