import { describe, expect, it } from 'vitest';
import {
	PANEL_STYLES,
	THEME_MODES,
	altThemeClass,
	altThemeFor,
	migrateLegacyAltTheme,
	nextThemeMode,
	resolveAppearance,
	type ThemeMode
} from './theme';

describe('resolveAppearance', () => {
	it('takes an explicit choice at its word, whatever the device says', () => {
		for (const prefersDark of [true, false]) {
			expect(resolveAppearance('light', prefersDark)).toBe('light');
			expect(resolveAppearance('dark', prefersDark)).toBe('dark');
		}
	});

	it('follows the device on System', () => {
		expect(resolveAppearance('system', true)).toBe('dark');
		expect(resolveAppearance('system', false)).toBe('light');
	});

	it('resolves every mode the control offers', () => {
		for (const mode of THEME_MODES) {
			expect(['light', 'dark']).toContain(resolveAppearance(mode.value, true));
		}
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
				for (const prefersDark of [true, false]) {
					const theme = altThemeFor(resolveAppearance(mode.value, prefersDark), style.value);
					expect(['glass', 'flat', 'light', 'light-flat']).toContain(theme);
					// Every class it names has to be one redesign.scss actually keys on.
					for (const cls of altThemeClass(theme).split(' ').filter(Boolean)) {
						expect(['alt-flat', 'alt-light']).toContain(cls);
					}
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
	it('lists exactly the three modes', () => {
		expect(THEME_MODES.map((m) => m.value)).toEqual<ThemeMode[]>(['system', 'light', 'dark']);
	});

	it('explains every option it offers', () => {
		for (const item of [...THEME_MODES, ...PANEL_STYLES]) {
			expect(item.label).toBeTruthy();
			expect(item.hint).toBeTruthy();
		}
	});
});

describe('nextThemeMode', () => {
	it('visits every mode and returns to where it started', () => {
		const seen: ThemeMode[] = [];
		let mode: ThemeMode = 'system';
		for (let i = 0; i < THEME_MODES.length; i++) {
			seen.push(mode);
			mode = nextThemeMode(mode);
		}
		expect(seen).toEqual(THEME_MODES.map((m) => m.value));
		// Back to the start: the header button can reach every mode, so nobody
		// who lands on System has to visit preferences to get out of it.
		expect(mode).toBe('system');
	});

	it('never leaves the reader on a mode the picker does not offer', () => {
		const offered = THEME_MODES.map((m) => m.value);
		for (const mode of offered) expect(offered).toContain(nextThemeMode(mode));
		// Hand-edited storage can hold anything; it must still land somewhere real.
		expect(offered).toContain(nextThemeMode('neon' as ThemeMode));
	});
});
