import { describe, expect, it } from 'vitest';
import {
	PANEL_STYLES,
	THEME_MODES,
	altThemeClass,
	altThemeFor,
	migrateLegacyAltTheme,
	modeFromStorage,
	nextThemeMode,
	type ThemeMode
} from './theme';

describe('modeFromStorage: the mode a page load starts in', () => {
	it('keeps a stored Light or Dark', () => {
		expect(modeFromStorage('light', null)).toBe('light');
		expect(modeFromStorage('dark', null)).toBe('dark');
	});

	it('starts in Dark when nothing is stored', () => {
		expect(modeFromStorage(null, null)).toBe('dark');
	});

	it("reads the retired 'system' as Dark, the default", () => {
		expect(modeFromStorage('system', null)).toBe('dark');
	});

	it('lands on Dark for anything else in storage', () => {
		for (const raw of ['', 'neon', 'DARK']) expect(modeFromStorage(raw, null)).toBe('dark');
	});

	it('still carries a legacy alt-theme light over when no mode is stored', () => {
		expect(modeFromStorage(null, 'light')).toBe('light');
		expect(modeFromStorage('system', 'light')).toBe('light');
		// A stored mode wins over the legacy key.
		expect(modeFromStorage('dark', 'light')).toBe('dark');
	});
});

describe('altThemeFor: which redesign palette an appearance selects', () => {
	/**
	 * The bug this file exists for: `theme` (light/dark) drove only
	 * `html.light-theme`, which `redesign.scss` overrides inside `.alt-root`
	 * — so on every redesigned page the Light/Dark control changed nothing,
	 * while `alt-theme`, which did control them, had no UI at all.
	 */
	it('keeps the chosen panel style in BOTH appearances', () => {
		expect(altThemeFor('dark', 'glass')).toBe('glass');
		expect(altThemeFor('dark', 'flat')).toBe('flat');
		// Light used to discard the style and always answer 'light', so Flat
		// was a dark-only setting and the light theme had one look.
		expect(altThemeFor('light', 'glass')).toBe('light');
		expect(altThemeFor('light', 'flat')).toBe('light-flat');
	});

	it('offers a distinct palette for every appearance x style pair', () => {
		const seen = new Set(
			(['light', 'dark'] as const).flatMap((appear) =>
				PANEL_STYLES.map((style) => altThemeFor(appear, style.value))
			)
		);
		expect(seen.size).toBe(2 * PANEL_STYLES.length);
	});

	it('names a class for every palette, with dark glass unsuffixed', () => {
		expect(altThemeClass('glass')).toBe('');
		expect(altThemeClass('flat')).toBe('alt-flat');
		expect(altThemeClass('light')).toBe('alt-light');
		// Both modifiers, so neither CSS block has to repeat the other's values.
		expect(altThemeClass('light-flat')).toBe('alt-light alt-flat');
	});

	/** Every combination has to produce a palette that exists in
	 *  `redesign.scss`, or the shell renders with no tokens set. */
	it('covers every mode × style pair', () => {
		for (const mode of THEME_MODES) {
			for (const style of PANEL_STYLES) {
				const theme = altThemeFor(mode.value, style.value);
				expect(['glass', 'flat', 'light', 'light-flat']).toContain(theme);
				// Every class it names has to be one redesign.scss actually keys on.
				for (const cls of altThemeClass(theme).split(' ').filter(Boolean)) {
					expect(['alt-flat', 'alt-light']).toContain(cls);
				}
			}
		}
	});
});

describe('migrateLegacyAltTheme', () => {
	// `alt-theme` answered two questions with one value. Light is a mode;
	// glass and flat are panel styles, which either mode can wear.
	it('reads a stored light as a mode', () => {
		expect(migrateLegacyAltTheme('light')).toEqual({ mode: 'light' });
	});

	it('reads glass and flat as panel styles, not modes', () => {
		expect(migrateLegacyAltTheme('flat')).toEqual({ panelStyle: 'flat' });
		expect(migrateLegacyAltTheme('glass')).toEqual({ panelStyle: 'glass' });
	});

	it('claims nothing about an absent or unknown value', () => {
		for (const raw of [null, '', 'neon']) {
			expect(migrateLegacyAltTheme(raw)).toEqual({});
		}
	});
});

describe('the control offers what the code understands', () => {
	it('lists exactly Light and Dark, with no System', () => {
		expect(THEME_MODES.map((m) => m.value)).toEqual<ThemeMode[]>(['light', 'dark']);
	});

	it('explains every option it offers', () => {
		for (const item of [...THEME_MODES, ...PANEL_STYLES]) {
			expect(item.label).toBeTruthy();
			expect(item.hint).toBeTruthy();
		}
	});
});

describe('nextThemeMode', () => {
	it('flips with ONE click: dark to light, light to dark', () => {
		// The bug: the button cycled System -> Light -> Dark, so from Dark the
		// first click went to System, which looks dark on most devices, and
		// reaching Light took a second click.
		expect(nextThemeMode('dark')).toBe('light');
		expect(nextThemeMode('light')).toBe('dark');
	});

	it('every click changes what the reader sees', () => {
		for (const mode of THEME_MODES) expect(nextThemeMode(mode.value)).not.toBe(mode.value);
	});

	it('never leaves the reader on a mode the picker does not offer', () => {
		const offered = THEME_MODES.map((m) => m.value);
		for (const mode of offered) expect(offered).toContain(nextThemeMode(mode));
		// Hand-edited storage can hold anything; it must still land somewhere real.
		expect(offered).toContain(nextThemeMode('neon' as ThemeMode));
	});
});
