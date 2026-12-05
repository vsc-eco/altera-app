<script lang="ts">
	/**
	 * The theme control, as one button in the header.
	 *
	 * Preferences has the full three-way picker; this is the same setting with
	 * no page visit. It CYCLES rather than toggling, because the setting has
	 * three values and a two-state toggle would quietly strand anyone on
	 * System — the icon is the current mode, so what the button says and what
	 * the setting is can never drift.
	 */
	import { Monitor, Moon, Sun } from '@lucide/svelte';
	import { THEME_MODES, nextThemeMode, themeMode, type ThemeMode } from '$lib/theme';

	const ICON = { system: Monitor, light: Sun, dark: Moon } as const;
	const labelOf = (m: ThemeMode) => THEME_MODES.find((t) => t.value === m)?.label ?? m;

	const next = $derived(nextThemeMode($themeMode));
	const Icon = $derived(ICON[$themeMode]);
	const title = $derived(`Theme: ${labelOf($themeMode)} — switch to ${labelOf(next)}`);
</script>

<button
	class="theme-toggle"
	type="button"
	{title}
	aria-label={title}
	onclick={() => themeMode.set(next)}
>
	<Icon size={18} />
</button>

<style lang="scss">
	/* Matches `.cog` in AltShell: same 42px round, same border, same hover.
	   `--alt-icon-btn` comes from the header and shrinks on a phone. */
	.theme-toggle {
		box-sizing: border-box;
		width: var(--alt-icon-btn, 42px);
		height: var(--alt-icon-btn, 42px);
		border-radius: 999px;
		border: 1px solid var(--alt-card-border);
		background: transparent;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		color: var(--alt-tx-2);
		cursor: pointer;
		font: inherit;
		padding: 0;
	}
	.theme-toggle:hover {
		background: var(--alt-chip);
		color: var(--alt-tx);
	}
</style>
