/**
 * One appearance setting for the whole app.
 *
 * There used to be two, and only one of them was reachable. `theme`
 * (system/light/dark) toggled `html.light-theme`, which drives the `--dash-*`
 * palette — but the redesigned shell re-points every `--dash-*` token at its
 * own `--alt-*` ones inside `.alt-root` (see redesign.scss), so on every page
 * that has moved to the top-bar shell — which is now nearly all of them — the
 * Light/Dark control in preferences changed nothing a reader could see. The
 * theme that DID control those pages, `alt-theme` (glass/flat/light), had no
 * UI at all. And `getInitialTheme()` returned a hard-coded 'dark', so even on
 * an old-shell page the choice was forgotten on the next load.
 *
 * So: one `mode` the reader picks (System, Light, Dark), one `darkStyle` for
 * which of the two dark palettes to use, and one subscriber that keeps BOTH
 * the `html` class and the redesign's class in step. The old key (`theme`) is
 * kept so an existing choice survives, and `alt-theme` is read once to carry
 * a developer's glass/flat/light pick over.
 */
import { browser } from '$app/environment';
import { derived, get, writable, type Readable } from 'svelte/store';

/** What the reader picked. */
export type ThemeMode = 'system' | 'light' | 'dark';
/** Which dark palette. Glass is the frosted default; flat is opaque. */
export type DarkStyle = 'glass' | 'flat';
/** What `mode` resolves to once the system preference is known. */
export type Appearance = 'light' | 'dark';
/** The class the redesigned shell wears. */
export type AltTheme = 'glass' | 'flat' | 'light';

const MODE_KEY = 'theme';
const DARK_STYLE_KEY = 'alt-dark-style';
/** The redesign's old standalone key, read once for migration. */
const LEGACY_ALT_KEY = 'alt-theme';

export const THEME_MODES: { value: ThemeMode; label: string; hint: string }[] = [
	{ value: 'system', label: 'System', hint: 'Follow the device setting' },
	{ value: 'light', label: 'Light', hint: 'Always light' },
	{ value: 'dark', label: 'Dark', hint: 'Always dark' }
];

/**
 * The next mode in the header toggle's cycle.
 *
 * It cycles rather than flipping light/dark because the setting has three
 * values: a two-state toggle would strand anyone on System with no way back
 * except the preferences page. `THEME_MODES` is the order, so the button and
 * the picker can never disagree about what comes next.
 */
export function nextThemeMode(mode: ThemeMode): ThemeMode {
	const order = THEME_MODES.map((m) => m.value);
	const i = order.indexOf(mode);
	// An unknown value (hand-edited storage) resolves to the first mode.
	return order[(i + 1) % order.length];
}

export const DARK_STYLES: { value: DarkStyle; label: string; hint: string }[] = [
	{ value: 'glass', label: 'Glass', hint: 'Frosted panels over the mesh' },
	{ value: 'flat', label: 'Flat', hint: 'Opaque panels, no blur' }
];

function lsGet(key: string): string | null {
	try {
		return browser ? (localStorage?.getItem?.(key) ?? null) : null;
	} catch {
		// Private windows and blocked site data throw on access.
		return null;
	}
}

function lsSet(key: string, value: string) {
	try {
		if (browser) localStorage?.setItem?.(key, value);
	} catch {
		// Not being able to remember the choice must not break switching it.
	}
}

/** `alt-theme` held one value for two questions. Split it. */
export function migrateLegacyAltTheme(raw: string | null): {
	mode?: ThemeMode;
	darkStyle?: DarkStyle;
} {
	if (raw === 'light') return { mode: 'light' };
	if (raw === 'flat') return { darkStyle: 'flat' };
	if (raw === 'glass') return { darkStyle: 'glass' };
	return {};
}

function readMode(): ThemeMode {
	const stored = lsGet(MODE_KEY);
	if (stored === 'system' || stored === 'light' || stored === 'dark') return stored;
	// Dark, not system, when nothing is stored: the app has always rendered
	// dark, and defaulting to the OS would repaint every light-mode visitor's
	// wallet white on an upgrade they did not ask for.
	return migrateLegacyAltTheme(lsGet(LEGACY_ALT_KEY)).mode ?? 'dark';
}

function readDarkStyle(): DarkStyle {
	const stored = lsGet(DARK_STYLE_KEY);
	if (stored === 'glass' || stored === 'flat') return stored;
	return migrateLegacyAltTheme(lsGet(LEGACY_ALT_KEY)).darkStyle ?? 'glass';
}

export const themeMode = writable<ThemeMode>(readMode());
export const darkStyle = writable<DarkStyle>(readDarkStyle());

/**
 * Whether the device asks for dark. A store rather than a one-off read so
 * "System" keeps up when the OS flips at sunset without a reload.
 */
export const systemPrefersDark = writable<boolean>(
	browser ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true) : true
);

if (browser) {
	const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
	mq?.addEventListener?.('change', (e) => systemPrefersDark.set(e.matches));
}

/** Pure: what a mode means once the system preference is known. */
export function resolveAppearance(mode: ThemeMode, prefersDark: boolean): Appearance {
	if (mode === 'system') return prefersDark ? 'dark' : 'light';
	return mode;
}

/** Pure: which redesign palette an appearance + dark style selects. */
export function altThemeFor(appearance: Appearance, style: DarkStyle): AltTheme {
	return appearance === 'light' ? 'light' : style;
}

/** Light or dark, after System has been resolved. */
export const appearance: Readable<Appearance> = derived(
	[themeMode, systemPrefersDark],
	([mode, prefersDark]) => resolveAppearance(mode, prefersDark)
);

/** The redesigned shell's palette. `AltShell` turns this into its class. */
export const altTheme: Readable<AltTheme> = derived([appearance, darkStyle], ([appear, style]) =>
	altThemeFor(appear, style)
);

/** The class `redesign.scss` keys on. Glass is the unsuffixed default. */
export function altThemeClass(theme: AltTheme): string {
	return theme === 'glass' ? '' : `alt-${theme}`;
}

/**
 * `colors.scss` keys the OLD palette on `html.light-theme` / `.dark-theme`,
 * and the pages still on the sidebar shell read it directly. Both shells have
 * to agree, or moving between them changes the lights.
 */
function applyRootClass(appear: Appearance) {
	if (!browser) return;
	const root = document.documentElement;
	root.classList.toggle('light-theme', appear === 'light');
	root.classList.toggle('dark-theme', appear === 'dark');
	// Lets the browser paint form controls, scrollbars and the like to match.
	root.style.colorScheme = appear;
}

if (browser) {
	themeMode.subscribe((mode) => {
		lsSet(MODE_KEY, mode);
		applyRootClass(resolveAppearance(mode, get(systemPrefersDark)));
	});
	darkStyle.subscribe((style) => lsSet(DARK_STYLE_KEY, style));
	systemPrefersDark.subscribe((prefersDark) =>
		applyRootClass(resolveAppearance(get(themeMode), prefersDark))
	);
}
