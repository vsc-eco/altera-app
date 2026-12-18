<script module lang="ts">
	/*
	 * The 1px top-edge line goes on the TOP windows of a page only (owner
	 * 18.12: "just on top ones"); every window keeps its glow. Each glow on the
	 * page registers here, and whenever one appears, goes or changes size the
	 * outermost ones are compared: those level with the highest get
	 * `data-osa-top`, which shows their line. Windows inside another window or
	 * inside a dialog never get one.
	 */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a registry read imperatively, nothing renders from it
	const live = new Set<HTMLElement>();
	let queued = false;
	const later = (f: () => void) =>
		typeof requestAnimationFrame === 'function' ? requestAnimationFrame(f) : setTimeout(f, 0);
	export function relayoutTops() {
		if (queued) return;
		queued = true;
		later(() => {
			queued = false;
			const page: HTMLElement[] = [];
			for (const n of live) {
				const shown = n.isConnected && n.getClientRects().length > 0;
				if (shown && !n.parentElement?.closest('.osa-glow-wrap, [role="dialog"]')) page.push(n);
				else n.removeAttribute('data-osa-top');
			}
			const tops = page.map((n) => n.getBoundingClientRect().top);
			const min = Math.min(...tops);
			page.forEach((n, i) => n.toggleAttribute('data-osa-top', tops[i] - min < 4));
		});
	}
</script>

<script lang="ts">
	/**
	 * Wraps one window (card / panel): a soft yellow glow behind it and a 1px
	 * highlight on its top edge (osaswap accents, HANDOFF section 3).
	 *
	 * The glow is sized from the window by the handoff's formula: past each
	 * side 0.1875 x width, above 0.133 x height, below 0.178 x height, each
	 * rounded and held to 24-140px. A 480 x 450 window gets the design's
	 * 90 / 60 / 80. Pass x / top / bottom to set them by hand.
	 *
	 * `pointer` adds the wasp trail: one window per page at most, and only the
	 * one the user should act on next.
	 */
	import type { Snippet } from 'svelte';
	import OsaPointerTrail from './OsaPointerTrail.svelte';

	let {
		x,
		top,
		bottom,
		edge = true,
		pointer = false,
		class: cls = '',
		children
	}: {
		x?: string;
		top?: string;
		bottom?: string;
		edge?: boolean;
		pointer?: boolean;
		/** Class on the wrapper, which takes the window's place in the layout. */
		class?: string;
		children: Snippet;
	} = $props();

	let w = $state(0);
	let h = $state(0);
	const fit = (v: number) => `${Math.min(140, Math.max(24, Math.round(v)))}px`;
	const gx = $derived(x ?? fit(0.1875 * w));
	const gt = $derived(top ?? fit(0.133 * h));
	const gb = $derived(bottom ?? fit(0.178 * h));

	// Measures the window. Not `bind:clientWidth`: that needs ResizeObserver
	// unconditionally and throws where there is none (jsdom in the tests, old
	// browsers). Without it the glow keeps the 24px floor.
	function measure(node: HTMLElement) {
		live.add(node);
		relayoutTops();
		if (typeof ResizeObserver === 'undefined')
			return { destroy: () => (live.delete(node), relayoutTops()) };
		const ro = new ResizeObserver(() => {
			w = node.clientWidth;
			h = node.clientHeight;
			relayoutTops();
		});
		ro.observe(node);
		return {
			destroy: () => {
				ro.disconnect();
				live.delete(node);
				relayoutTops();
			}
		};
	}
</script>

<div
	class={['osa-glow-wrap', cls]}
	use:measure
	style:--osa-glow-x={gx}
	style:--osa-glow-top={gt}
	style:--osa-glow-bottom={gb}
>
	<div class="osa-glow" aria-hidden="true"></div>
	{#if pointer}<OsaPointerTrail />{/if}
	{#if edge}<span class="osa-glow-edge" aria-hidden="true"></span>{/if}
	{@render children()}
</div>
