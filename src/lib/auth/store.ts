import { goto } from '$app/navigation';
import type { Aioha } from '@aioha/aioha';
import { getContext } from 'svelte';
import { derived, writable } from 'svelte/store';
import { clearAllStores } from '$lib/stores/txStores';
import { clearLocalTransactions } from '$lib/stores/localStorageTxs';
import { clearNotifications } from '$lib/Topbar/notifications';
import { accountBalance, getDefaultBalance } from '$lib/stores/currentBalance';
import { accountBalanceHistory } from '$lib/stores/balanceHistory';

export type Auth = {
	status: 'none' | 'pending' | 'authenticated';
	value?: unknown & {
		username?: string;
		address: string;
		did: string;
		logout: () => Promise<void>;
		provider: 'aioha' | 'reown';
		openSettings: () => void;
		profilePicUrl?: string | undefined;
		aioha?: Aioha;
	};
};

/**
 * Clear everything scoped to the signed-in ACCOUNT (notifications, pending
 * txs, balances). Called on logout AND on account switching — notifications
 * and pending transactions live under global localStorage keys, so without
 * this the next account inherits the previous account's data (the
 * cross-account leak fixed in 0.3.x would come back via switching).
 */
export function cleanUpAccountData() {
	clearAllStores();
	clearNotifications();
	clearLocalTransactions();
	accountBalance.set({
		loading: true,
		bal: getDefaultBalance(),
		connectedBal: undefined
	});
	accountBalanceHistory.set([]);
}

export function cleanUpLogout() {
	cleanUpAccountData();
	/**
	 * Logging out lands on the swap screen.
	 *
	 * It used to land on `/login`, which asks you to connect — the opposite of
	 * what someone who just logged out asked for. That made sense when every
	 * page needed an account; `/` is the public front door (see
	 * `publicRoutes.ts`), reads perfectly well logged out, and has a Connect
	 * pill for whenever they do want back in. `/login` has since been deleted
	 * outright.
	 *
	 * A navigation is still needed rather than staying put: the logout may
	 * have happened on a guarded page, and leaving them there would just have
	 * the route guard bounce them to `/` anyway.
	 */
	// eslint-disable-next-line svelte/no-navigation-without-resolve -- static route; resolve() not exported in this kit version
	goto('/');
}

export const getAuth = () => {
	const auth = getContext<() => Auth>('auth');
	return auth;
};
export const _hiveAuthStore = writable<Auth>({ status: 'pending' });
export const _reownAuthStore = writable<Auth>({ status: 'none' });

export const authStore = derived([_hiveAuthStore, _reownAuthStore], ([$hive, $reown]) => {
	if ($hive.status !== 'none') {
		return $hive;
	} else if ($reown.status !== 'none') {
		return $reown;
	} else {
		const noneAuth = { status: 'none' as const };
		return noneAuth as Auth;
	}
});

export const loginRetry = writable<'idle' | 'retry' | 'cooldown' | 'logout'>('idle');

/**
 * Why the last wallet connection did not result in a login, for the connect UI
 * to show. A rejected wallet used to log only to the console and drop back to
 * signed-out, which is indistinguishable from nothing having happened.
 * Cleared when a connection is started.
 */
export const loginError = writable<string | undefined>(undefined);
