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
 * So: one `mode` the reader picks (System, Light, Dark), one `panelStyle`
 * (Glass or Flat) that applies to BOTH appearances, and one subscriber that
 * keeps BOTH the `html` class and the redesign's class in step. The old key
 * (`theme`) is kept so an existing choice survives, and `alt-theme` is read
 * once to carry a developer's glass/flat/light pick over.
 *
 * The panel style used to be a dark-only setting (`darkStyle`), and Light was
 * a third palette with no style of its own. It is a style of either
 * appearance now: the four combinations are glass/flat × light/dark, and
 * `altThemeFor` names each one.
 *
 * Both classes also go on `<html>`, not only on the shell's `.alt-root` div.
 * A popover or dialog that portals to `<body>` lands OUTSIDE `.alt-root`, so
 * that is the only place it can read the panel style from — see the
 * `--dash-pop-*` tokens in colors.scss.
 */
import { browser } from '$app/environment';
import { derived, get, writable, type Readable } from 'svelte/store';

/** What the reader picked. */
export type ThemeMode = 'system' | 'light' | 'dark';
/** How panels are drawn. Glass is the frosted default; flat is opaque. */
export type PanelStyle = 'glass' | 'flat';
/** What `mode` resolves to once the system preference is known. */
export type Appearance = 'light' | 'dark';
/** The class the redesigned shell wears: one per appearance × panel style. */
export type AltTheme = 'glass' | 'flat' | 'light' | 'light-flat';

const MODE_KEY = 'theme';
/** Still `alt-dark-style`: renaming it would forget everyone's choice. */
const PANEL_STYLE_KEY = 'alt-dark-style';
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

export const PANEL_STYLES: { value: PanelStyle; label: string; hint: string }[] = [
	{ value: 'glass', label: 'Glass', hint: 'Frosted, translucent panels over the mesh' },
	{ value: 'flat', label: 'Flat', hint: 'Opaque panels, no blur — lighter on an older machine' }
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
	panelStyle?: PanelStyle;
} {
	if (raw === 'light') return { mode: 'light' };
	if (raw === 'flat') return { panelStyle: 'flat' };
	if (raw === 'glass') return { panelStyle: 'glass' };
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

function readPanelStyle(): PanelStyle {
	const stored = lsGet(PANEL_STYLE_KEY);
	if (stored === 'glass' || stored === 'flat') return stored;
	return migrateLegacyAltTheme(lsGet(LEGACY_ALT_KEY)).panelStyle ?? 'glass';
}

export const themeMode = writable<ThemeMode>(readMode());
export const panelStyle = writable<PanelStyle>(readPanelStyle());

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

/** Pure: which redesign palette an appearance + panel style selects. */
export function altThemeFor(appearance: Appearance, style: PanelStyle): AltTheme {
	if (appearance === 'light') return style === 'flat' ? 'light-flat' : 'light';
	return style;
}

/** Light or dark, after System has been resolved. */
export const appearance: Readable<Appearance> = derived(
	[themeMode, systemPrefersDark],
	([mode, prefersDark]) => resolveAppearance(mode, prefersDark)
);

/** The redesigned shell's palette. `AltShell` turns this into its class. */
export const altTheme: Readable<AltTheme> = derived([appearance, panelStyle], ([appear, style]) =>
	altThemeFor(appear, style)
);

/**
 * The class(es) `redesign.scss` keys on. Dark glass is the unsuffixed
 * default, and light + flat wears both modifiers rather than a class of its
 * own: `.alt-light` carries the palette, `.alt-flat` takes the blur and the
 * mesh away, so neither has to repeat the other's values.
 */
const ALT_CLASSES: Record<AltTheme, string> = {
	glass: '',
	flat: 'alt-flat',
	light: 'alt-light',
	'light-flat': 'alt-light alt-flat'
};

export function altThemeClass(theme: AltTheme): string {
	// A hand-edited value must still render a shell rather than an empty one.
	return ALT_CLASSES[theme] ?? '';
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

/**
 * The same classes the shell's `.alt-root` wears, on `<html>` as well.
 *
 * Inside the shell the div's own classes win (a declaration on a descendant
 * beats an inherited one, whatever the specificity), so this changes nothing
 * there. It is for everything that renders OUTSIDE it: a popover, menu or
 * dialog portalled to `<body>` sees only `<html>`, and without this it had no
 * way to know the reader asked for Flat — which is why those kept their
 * frosted glass on every theme.
 */
function applyAltClass(theme: AltTheme) {
	if (!browser) return;
	const names = altThemeClass(theme).split(' ').filter(Boolean);
	const root = document.documentElement;
	root.classList.toggle('alt-flat', names.includes('alt-flat'));
	root.classList.toggle('alt-light', names.includes('alt-light'));
}

if (browser) {
	themeMode.subscribe((mode) => {
		lsSet(MODE_KEY, mode);
		applyRootClass(resolveAppearance(mode, get(systemPrefersDark)));
	});
	panelStyle.subscribe((style) => lsSet(PANEL_STYLE_KEY, style));
	// Never unsubscribed on purpose: the page's lights are a module-level
	// concern, and `altTheme` is derived from stores that live as long.
	altTheme.subscribe(applyAltClass);
	systemPrefersDark.subscribe((prefersDark) =>
		applyRootClass(resolveAppearance(get(themeMode), prefersDark))
	);
}
