<script lang="ts">
	import type { Snippet } from 'svelte';

	type Props = {
		children: Snippet;
		style?: string;
		defaultBg?: boolean;
		opaque?: boolean;
	};
	let { children, style = '', defaultBg = false, opaque = false }: Props = $props();
</script>

<div class={[{ defaultBg, opaque }, 'card']} {style}>
	{@render children()}
</div>

<style>
	div {
		background: var(--dash-card-bg);
		border: 1px solid var(--dash-card-border);
		border-radius: 27px;
		box-shadow: var(--dash-card-shadow);
		padding: 1.25rem;
		overflow: auto;
		max-height: 100%;
		flex: 1 1 auto;
		display: grid;
	}
	div.defaultBg {
		background:
			linear-gradient(135deg, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0.03) 100%),
			linear-gradient(
				160deg,
				rgba(111, 106, 248, 0.15) 0%,
				rgba(60, 50, 140, 0.08) 50%,
				transparent 100%
			);
		-webkit-backdrop-filter: blur(8px);
		backdrop-filter: blur(8px);
		will-change: transform;
	}
	/* Flat: the same card with nothing frosted. `.alt-flat` is on <html>, so
		 this reaches a Card wherever it renders — the shell's own tokens cannot,
		 because this background is inlined rather than read from them. */
	:global(.alt-flat) div.defaultBg {
		background: var(--dash-card-opaque);
		-webkit-backdrop-filter: none;
		backdrop-filter: none;
	}
	:global(.light-theme) div.defaultBg {
		background: #ffffff;
		-webkit-backdrop-filter: none;
		backdrop-filter: none;
	}

	/* Opaque variant: keeps the glass silhouette (rounded corners, inset
	   highlights from --dash-card-shadow, outer shadow, gradient direction)
	   but uses a solid fill so content underneath doesn't bleed through.
	   `--dash-card-opaque` approximates what the translucent card renders as
	   over each theme's canvas, so it lines up with glass cards. It used to
	   be an inlined gradient plus a one-off `.light-theme` override here;
	   three other components inlined the same gradient WITHOUT that override
	   and stayed dark on light, so it is a token now. */
	div.opaque {
		background: var(--dash-card-opaque);
		-webkit-backdrop-filter: none;
		backdrop-filter: none;
	}
</style>
