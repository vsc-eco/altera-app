<!--
	A problem that stands in the way of something signed elsewhere, on top of everything,
	with the click that puts it right. `help` answers true once it is.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { X } from '@lucide/svelte';
	import type { Problem } from './problem';
	import ProblemNotice from './ProblemNotice.svelte';

	let dialog = $state<HTMLDialogElement>();
	let problem = $state.raw<Problem | null>(null);
	let answer: (ok: boolean) => void = () => {};

	export function help(p: Problem): Promise<boolean> {
		end(false);
		problem = p;
		dialog?.showModal();
		return new Promise((r) => (answer = r));
	}
	function end(ok: boolean) {
		answer(ok);
		answer = () => {};
		problem = null;
		dialog?.close();
	}
	onDestroy(() => answer(false));
</script>

<dialog bind:this={dialog} onclose={() => problem && end(false)}>
	{#if problem}
		<button class="close" aria-label="Close" onclick={() => end(false)}><X size={18} /></button>
		<ProblemNotice {problem} onretry={() => end(true)} />
	{/if}
</dialog>

<style>
	dialog {
		width: min(30rem, calc(100vw - 2rem));
		padding: 2.75rem 1rem 1rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 1.5rem;
		background: var(--dash-modal-bg);
		color: var(--dash-text-primary);
	}
	dialog::backdrop {
		background: rgb(0 0 0 / 0.55);
	}
	.close {
		position: absolute;
		top: 0.75rem;
		right: 0.75rem;
		padding: 0.25rem;
		border: 0;
		background: none;
		color: var(--dash-text-secondary);
		cursor: pointer;
	}
</style>
