<!-- Picks a token's logo and shows it as it will look: round, and small. -->
<script lang="ts">
	import { makeLogo } from './logo';

	let {
		logo = $bindable(''),
		symbol,
		now = '',
		disabled = false
	}: {
		/** The picked one, as a data URL. */
		logo?: string;
		symbol: string;
		/** Address of the one it has. */
		now?: string;
		disabled?: boolean;
	} = $props();

	let problem = $state('');
	const shown = $derived(logo || now);

	async function picked(e: Event & { currentTarget: HTMLInputElement }) {
		const input = e.currentTarget;
		const file = input.files?.[0];
		if (!file) return;
		problem = '';
		try {
			logo = await makeLogo(file);
		} catch (err) {
			problem = err instanceof Error ? err.message : String(err);
		}
		input.value = ''; // the same file again is a change too
	}
</script>

<label class="logo" class:disabled>
	<span class="round">
		{#if shown}<img src={shown} alt="" />{:else}{symbol.slice(0, 3) || '+'}{/if}
	</span>
	<span class="words">
		<span class="what">{shown ? 'Change the logo' : 'Add a logo'}</span>
		<span class="hint" class:problem role={problem ? 'alert' : undefined}
			>{problem || 'Any picture works, we make it fit the circle.'}</span
		>
	</span>
	<input type="file" accept="image/*" {disabled} onchange={picked} />
</label>

<style>
	.logo {
		position: relative;
		display: flex;
		align-items: center;
		gap: 14px;
		width: 100%;
		margin: 0 0 14px;
		text-align: left;
		cursor: pointer;
	}
	.disabled {
		opacity: 0.6;
		cursor: default;
	}
	.round {
		flex: none;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 56px;
		height: 56px;
		overflow: hidden;
		border: 1px dashed var(--dash-text-muted);
		border-radius: 50%;
		color: var(--dash-text-muted);
		font-weight: 600;
	}
	.round:has(img) {
		border: 0;
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.words {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.what {
		color: var(--dash-text-primary);
		font-weight: 600;
		text-decoration: underline;
	}
	.hint {
		font-size: 13px;
		color: var(--dash-text-muted);
	}
	.problem {
		color: var(--dash-accent-red, #e5484d);
	}
	/* Off the eye, not off the keyboard. */
	input {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		opacity: 0;
		cursor: inherit;
	}
	.logo:focus-within .round {
		outline: 2px solid var(--dash-accent-purple);
		outline-offset: 2px;
	}
</style>
