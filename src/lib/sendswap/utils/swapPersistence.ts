import { browser } from '$app/environment';
import { getFromOption, getToOption, Coin, Network } from './sendOptions';

/**
 * Persists the user's last source/target selection on swap surfaces
 * (full /swap page, dashboard QuickSwap, …) to localStorage so it
 * survives reloads. Each surface uses its own key — selections are
 * NOT shared between the dashboard and the swap page.
 */
export const SWAP_PAGE_PREF_KEY = 'altera-swap-selection-page';
export const SWAP_QUICK_PREF_KEY = 'altera-swap-selection-quick';

export type SwapSelection = {
	fromCoin?: string;
	fromNetwork?: string;
	toCoin?: string;
	toNetwork?: string;
};

export function loadSwapSelection(key: string): SwapSelection | null {
	if (!browser) return null;
	try {
		const raw = localStorage.getItem(key);
		return raw ? (JSON.parse(raw) as SwapSelection) : null;
	} catch {
		return null;
	}
}

export function saveSwapSelection(key: string, sel: SwapSelection) {
	if (!browser) return;
	try {
		localStorage.setItem(key, JSON.stringify(sel));
	} catch {
		/* ignore quota / unavailable */
	}
}

/** Resolve the rich `from` coin option (with networks) by Coin.value. */
export function findFromOpt(coinValue: string | undefined) {
	return getFromOption(coinValue);
}

/** Resolve the rich `to` coin option (with networks) by Coin.value. */
export function findToOpt(coinValue: string | undefined) {
	return getToOption(coinValue);
}

/** Resolve a Network instance by Network.value. */
export function findNetwork(networkValue: string | undefined) {
	if (!networkValue) return undefined;
	return Object.values(Network).find((n) => n.value === networkValue);
}

/**
 * The swap card's "Advanced" switch, remembered across visits (owner 21.12,
 * reversing 17.12's "off whenever the card opens"). Someone who swaps on Magi,
 * or in custom tokens, had to switch it on again on every single visit.
 *
 * Its own key rather than a field of `SwapSelection`: the pair keys are
 * per-surface, and only the full swap card carries this switch — the dashboard
 * QuickSwap has no Advanced at all — so there is nothing to keep apart.
 *
 * Stored as the string "true"/"false", matching the Bitcoin signing preference
 * (`BitcoinMainnetDeposit`). Anything else, including a missing key, reads as
 * off: a first visit opens plain, which is still the default the 17.12 rule
 * was after.
 */
export const SWAP_ADVANCED_PREF_KEY = 'altera-swap-advanced';

export function loadSwapAdvanced(): boolean {
	if (!browser) return false;
	try {
		return localStorage.getItem(SWAP_ADVANCED_PREF_KEY) === 'true';
	} catch {
		return false;
	}
}

export function saveSwapAdvanced(on: boolean) {
	if (!browser) return;
	try {
		localStorage.setItem(SWAP_ADVANCED_PREF_KEY, String(on));
	} catch {
		/* ignore quota / unavailable */
	}
}
