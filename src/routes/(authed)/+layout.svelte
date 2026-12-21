<script lang="ts">
	import { browser } from '$app/environment';
	import Sidebar from '$lib/Sidebar.svelte';
	import Topbar from '$lib/Topbar/Topbar.svelte';
	import { openModal } from '$lib/auth/reown';
	import { openConnect } from '$lib/auth/connectModal';
	import { ensureWalletConnection } from '$lib/auth/reown/reconnect';
	import { getAuth } from '$lib/auth/store';
	import { startAccountPolling, stopAccountPolling } from '$lib/stores/currentBalance';
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { loginRetry } from '$lib/auth/store';
	import { clearAllStores } from '$lib/stores/txStores';
	import { page } from '$app/state';
	import { getAccountNameFromAuth } from '$lib/getAccountName';
	import UpdateToast from '$lib/components/UpdateToast.svelte';
	import SwitchUserPanel from '$lib/auth/SwitchUserPanel.svelte';
	import AltShell from '$lib/redesign/AltShell.svelte';
	import { isRedesigned, pageWidth } from '$lib/redesign/redesignedRoutes';
	import { isPublicRoute } from '$lib/redesign/publicRoutes';
	import WalletChrome from '$lib/redesign/WalletChrome.svelte';
	import { isWalletRoute } from '$lib/redesign/walletTabs';

	let { children } = $props();
	let showSidebar = $state(false);

	/** Redesigned pages render in the top-bar shell; everything else keeps the
	 *  sidebar until its own redesign lands. The auth bootstrap below (account
	 *  polling, wallet reconnect, the login retry) is shared by both, which is
	 *  why the switch lives here rather than in a separate route group. */
	const redesigned = $derived(isRedesigned(page.url.pathname));
	/** Swap and Pools read public chain data and must survive a logged-out
	 *  visit — including the reown reconnect failing below. */
	const isPublic = $derived(isPublicRoute(page.url.pathname));

	let auth = $derived(getAuth()());
	let username = $derived(getAccountNameFromAuth(auth));
	let displayAddress = $derived.by(() => {
		if (!auth.value) return '';
		const addr = auth.value.did || auth.value.address || '';
		if (addr.length > 16) return addr.slice(0, 6) + '...' + addr.slice(-4);
		return addr;
	});

	$effect(() => {
		if (!browser || !auth.value) return;
		startAccountPolling(auth);
		localStorage.setItem('last_connection', auth.value.provider);
	});
	/** One silent reconnect attempt per page load. Without this the public
	 *  branch below would loop: fail → cooldown → stay → try again. */
	let reconnectTried = false;

	$effect(() => {
		if ($loginRetry === 'logout') return;
		if ($loginRetry === 'cooldown') {
			if (auth.value) {
				loginRetry.set('retry');
				return;
			}
			// 🚨 This redirect was kicking logged-out visitors off the PUBLIC
			// pages. `last_connection` survives a disconnect, so anyone who
			// had ever connected a reown (BTC/EVM) wallet hit `/` or `/pools`,
			// failed the silent reconnect, and got bounced — which looked
			// exactly like the route guard still being wrong. The guard was
			// fine; this was the redirect. A public page stays put, and the
			// visitor connects from the Connect pill when they want to.
			if (isPublic) return;
			clearAllStores();
			// Same landing as the guard: the front door with the dialog open.
			openConnect();
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- static route; resolve() not exported in this kit version
			goto('/');
			return;
		}
		if (!browser || auth.value || reconnectTried) return;
		if (localStorage.getItem('last_connection') !== 'reown') return;
		reconnectTried = true;
		(async () => {
			const success = await ensureWalletConnection();
			if (!success) {
				loginRetry.set('cooldown');
				// Don't throw a wallet modal at someone who only opened the
				// swap page; the Connect pill is right there.
				if (!isPublic) openModal();
			}
		})();
	});
	onDestroy(() => {
		if (browser) {
			stopAccountPolling();
		}
	});
</script>

{#if redesigned}
	<AltShell width={pageWidth(page.url.pathname)} floatingCoins={page.url.pathname === '/'}>
		<!-- The five wallet routes are one tabbed page. Wrapping here rather
		     than in each of them keeps the chrome in the same place as the
		     shell switch, and leaves the routes themselves untouched. -->
		{#if isWalletRoute(page.url.pathname)}
			<WalletChrome>
				{@render children()}
			</WalletChrome>
		{:else}
			{@render children()}
		{/if}
	</AltShell>
{:else}
	<div class="bg-mesh"></div>
	<div class={['app-shell', { showSidebar }]}>
		<Sidebar bind:visible={showSidebar} />
		<div class="main-area">
			<Topbar
				onMenuToggle={() => {
					showSidebar = !showSidebar;
				}}
			/>
			{#if page.url.pathname === '/dashboard'}
				<div class="welcome">
					Welcome, <span class="welcome-address">{displayAddress}</span>
				</div>
			{/if}
			<main>
				{@render children()}
			</main>
		</div>
	</div>
{/if}

<UpdateToast />
<SwitchUserPanel />

<style lang="scss">
	.app-shell {
		display: flex;
		background: transparent;
		min-height: 100dvh;
		color: var(--dash-text-primary);
		position: relative;
		z-index: 1;
	}
	/* Gradient mesh — fixed behind everything for glassmorphism */
	:global(.bg-mesh) {
		position: fixed;
		inset: 0;
		z-index: 0;
		pointer-events: none;
		background:
			radial-gradient(ellipse at 15% 10%, hsla(243, 90%, 65%, 0.45) 0px, transparent 40%),
			radial-gradient(ellipse at 80% 8%, hsla(238, 60%, 55%, 0.3) 0px, transparent 38%),
			radial-gradient(ellipse at 88% 50%, hsla(235, 50%, 50%, 0.2) 0px, transparent 40%),
			radial-gradient(ellipse at 5% 70%, hsla(245, 70%, 55%, 0.25) 0px, transparent 35%),
			radial-gradient(ellipse at 50% 35%, hsla(230, 50%, 40%, 0.2) 0px, transparent 45%),
			radial-gradient(ellipse at 75% 80%, hsla(240, 50%, 45%, 0.15) 0px, transparent 35%);
	}
	.main-area {
		position: relative;
		flex: 1 1 0;
		min-width: 0;
		padding: 0 9.5% 0 9.5%;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		min-height: 100dvh;
		overflow-x: hidden;
	}
	main {
		position: relative;
		flex-grow: 1;
	}
	.welcome {
		font-size: 0.95rem;
		font-weight: 500;
		color: var(--dash-text-secondary);
		margin-bottom: 1.25rem;
	}
	.welcome-address {
		color: var(--dash-text-accent);
	}

	/* Sidebar overlay dimming — any width where sidebar isn't sticky */
	@media screen and (max-width: 860px) {
		.main-area {
			opacity: 1;
			transition: opacity 0.2s;
		}
		.showSidebar .main-area {
			pointer-events: none;
			opacity: 0.2;
		}
	}
	/* True mobile: tighten horizontal padding */
	@media screen and (max-width: 620px) {
		.main-area {
			padding: 0 1rem;
		}
	}
</style>
