/**
 * "A Bitcoin wallet is connected for ONE send, not as the login."
 *
 * Kept in its own module with no imports so both ends can read it without a
 * cycle: `bitcoin/sideBtcWallet.ts` sets it around the send, and
 * `auth/reown/index.ts` refuses a bip122 account while it is set.
 *
 * Why it has to survive a reload rather than live in memory: AppKit persists
 * its connections and restores them when `initModal()` runs. A Hive user who
 * reloads in the middle of paying for a swap would come back with the Bitcoin
 * wallet reconnected, and the account handler would make it the login — the
 * user would simply find themselves signed in as their Bitcoin address
 * instead of their Hive account. The send's own `finally` cannot cover a
 * reload, so the marker does.
 *
 * sessionStorage, not localStorage: it is about this tab's unfinished send.
 */
const KEY = 'btc-side-wallet';

export function markBtcSideWallet(): void {
	try {
		sessionStorage.setItem(KEY, '1');
	} catch {
		/* storage blocked: the send still works, only the reload guard is lost */
	}
}

/**
 * Whether a bip122 account arriving now should be refused as a login.
 *
 * Reading CLEARS it: a marker that outlived its send must not refuse the
 * user's next deliberate Bitcoin login for ever. One refusal, then gone.
 */
export function takeBtcSideWalletMark(): boolean {
	try {
		const had = sessionStorage.getItem(KEY) !== null;
		if (had) sessionStorage.removeItem(KEY);
		return had;
	} catch {
		return false;
	}
}

export function clearBtcSideWallet(): void {
	try {
		sessionStorage.removeItem(KEY);
	} catch {
		/* as above */
	}
}
