<script lang="ts">
	import { page } from '$app/state';
	import OsaWasp from '$lib/osa/OsaWasp.svelte';
	import { getAuth } from '$lib/auth/store';
	import { getAccountNameFromAuth } from '$lib/getAccountName';
	import { getProfilePicUrl } from '$lib/auth/hive/getProfilePicUrl';
	import { altTheme, altThemeClass } from '$lib/theme';
	import { WALLET_TABS } from './walletTabs';
	import { ChevronDown, ChevronLeft, ChevronRight, LogOut, Settings, Users } from '@lucide/svelte';
	import { scrollEdges, type ScrollEdges } from '$lib/ui/scrollEdges';
	import Notifications from '$lib/Topbar/Notifications.svelte';
	import NetworkChip from './NetworkChip.svelte';
	import ThemeToggle from './ThemeToggle.svelte';
	import { accountBalance } from '$lib/stores/currentBalance';
	import { openConnect } from '$lib/auth/connectModal';
	import { switchUserPanelOpen } from '$lib/auth/switchUserStore';
	import { isPublicRoute } from './publicRoutes';
	import { deskOf } from '$lib/approvals/approvals';
	import { filesOpen } from '$lib/migrate/files';
	import { isVscTestnet } from '../../client';
	import { FREE_RC_ALLOWANCE, compactCount, formatAmountGrouped, maxRc } from '$lib/calc';
	import { onMount, type Snippet } from 'svelte';

	type Props = {
		children: Snippet;
		/** `task` centres a single card (swap, transfer); `wide` is for lists. */
		width?: 'task' | 'wide';
		/** Drawn behind the content on the swap screen only. */
		floatingCoins?: boolean;
	};
	let { children, width = 'task', floatingCoins = false }: Props = $props();

	const auth = $derived(getAuth()());
	const account = $derived(getAccountNameFromAuth(auth));
	const connected = $derived(!!auth.value);

	/**
	 * The account's own picture for the header chip and the menu under it.
	 * The redesign shell never asked for one, so every account showed the
	 * initial on a purple disc — including the many that have set a picture.
	 *
	 * `getProfilePicUrl` is the same lookup the old topbar's Avatar used: a
	 * Hive account resolves to its images.hive.blog avatar when its posting
	 * metadata names one, an Ethereum login to its effigy.im blockie, and
	 * anything else to null. Null, a failed fetch and an image that will not
	 * load all land on the initial, which is what was there before.
	 */
	let avatarUrl = $state<string | null>(null);
	$effect(() => {
		const did = auth.value?.did;
		avatarUrl = null;
		if (!did) return;
		// The DID can change (switch user) while a lookup is in flight, so a
		// slow answer for the previous account must not land on the new one.
		let live = true;
		getProfilePicUrl(did, 'small')
			.then((url) => {
				if (live) avatarUrl = url;
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	});

	/**
	 * Same figure the old top bar showed. Hive accounts get a 10k free tier on
	 * top of their HBD-derived allowance; see `vsc_rc_derivation`.
	 *
	 * Two forms, because the full one is most of a phone's header. The short
	 * one collapses thousands and drops the "MAGI" — the chip itself says what
	 * it is, and on a 390px screen it was pushing the account chip off the
	 * edge. CSS picks the form; both are rendered.
	 *
	 * The numbers go through `$lib/calc`, not a bare `toLocaleString()`: that
	 * takes the BROWSER's locale, so this chip read "13.463" to a German
	 * reader while every other number in the app used en-US grouping.
	 */
	const rc = $derived.by(() => {
		const bal = $accountBalance.bal;
		if (!bal) return { now: 0, max: 0 };
		return {
			now: bal.resource_credits || 0,
			max: maxRc(bal.hbd, auth.value?.provider === 'aioha')
		};
	});
	/**
	 * Until balances arrive this showed "MAGI RC: 0 / 10,000" (L10) — a real
	 * number, and an alarming one: zero RC means nothing can be signed. An
	 * em dash says "not known yet", which is what is true.
	 */
	const rcLoading = $derived($accountBalance.loading);
	const rcDisplay = $derived(
		rcLoading
			? 'MAGI RC: -'
			: `MAGI RC: ${formatAmountGrouped(rc.now, 0)} / ${formatAmountGrouped(rc.max, 0)}`
	);
	const rcCompact = $derived(
		rcLoading ? 'RC -' : `RC ${compactCount(rc.now)} / ${compactCount(rc.max)}`
	);
	/**
	 * The explainer under the chip. "17,864 / 17,946" is a reading on a dial
	 * nobody was told the name of: it is not a balance, it is not spendable,
	 * and the number it is measured against moves when you deposit. So the
	 * chip says what the figure is, where the allowance comes from, and that
	 * the spent part comes back — the three things a reader asks on seeing it
	 * go down.
	 *
	 * Hover on a mouse, focus on a keyboard, tap on a phone (where there is no
	 * hover at all, and the compact chip is the one that most needs the full
	 * figures).
	 */
	let rcTip = $state(false);

	type MenuName = 'wallet' | 'market' | 'account' | null;
	let menu = $state<MenuName>(null);

	/**
	 * For a Hive (aioha) login, "logging out" is really account switching —
	 * re-logging in with Keychain is just picking another username — so those
	 * sessions get the switcher panel as well as a plain log out. An EVM wallet
	 * has only the disconnect. Same split the old sidebar and topbar made.
	 */
	const isHiveSession = $derived(auth.value?.provider === 'aioha');

	function openSwitchUser() {
		closeMenus();
		switchUserPanelOpen.set(true);
	}

	async function handleLogout() {
		closeMenus();
		await auth.value?.logout?.();
		// This shell had no logout at all before now, so nothing has ever moved
		// the reader off a page that needs an account; the layout guard stays
		// out of the way on purpose while `loginRetry` is 'logout'. Leaving
		// them on a signed-out `/portfolio` would just show an empty wallet.
		// A full load rather than `goto`, so every in-memory wallet object
		// goes with it — nothing survives a log out that a reload wouldn't.
		if (!isPublicRoute(page.url.pathname)) window.location.href = '/';
	}

	/** Marks the nav item for the page being viewed. Query strings matter here:
	 *  Swap and Pools are the same route today, split only by `?tab=`. */
	/**
	 * True when the current route is one of a dropdown's destinations, so the
	 * Wallet / Magi Market items highlight like the plain links do. They only
	 * ever carried `open` (is the menu showing), never `active` (are we on one
	 * of its pages), so every wallet page left the top bar with nothing lit.
	 */
	function groupActive(items: { href: string }[]): boolean {
		const path = page.url.pathname;
		return items.some((i) => path === i.href || path.startsWith(`${i.href}/`));
	}

	function isActive(href: string): boolean {
		const [path, query] = href.split('?');
		if (page.url.pathname !== path) return false;
		if (!query) return !page.url.search || page.url.search === '?tab=swap';
		return page.url.search.includes(query);
	}

	// The menu IS the wallet page's tab row — same entries, same order — so
	// picking one lands on the wallet with that tab already open rather than
	// on a page the reader then has to orient in.
	// `/dashboard` is NOT in this list. The old shell is still live at that URL
	// as the working backup of the controls the redesigned pages have not
	// picked up yet, but offering it in the menu invites the reader into a
	// second, different-looking app from a menu that otherwise never leaves
	// this one. It stays reachable by typing the URL.
	const walletItems = [
		...WALLET_TABS.map((tab) => ({
			href: tab.href,
			title: tab.label,
			hint: tab.hint
		})),
		/**
		 * HBD staking had no way in from the new UI at all: `/stake` was
		 * reachable only from `/dashboard` (the old shell, no longer linked)
		 * and the old command palette — while the front page still advertised
		 * staking as a feature (M4).
		 *
		 * It goes in this menu rather than the tab row on purpose: the wallet
		 * tabs share one width so the row does not resize as you move along
		 * it, and staking is a task you visit, not a view you flick between.
		 */
		{ href: '/stake', title: 'Stake HBD', hint: 'Earn yield on your HBD' }
	];
	/** The account signs for magi.dao. Looked up when the menu opens, as few people do. */
	let decides = $state(false);
	let lookedUp: string | undefined;
	$effect(() => {
		const me = auth.value?.username;
		if (menu !== 'market' || !filesOpen() || lookedUp === me) return;
		[lookedUp, decides] = [me, false];
		if (!me) return;
		deskOf(me).then(
			(d) => {
				if (lookedUp === me) decides = d.mine !== 'no';
			},
			() => (lookedUp = undefined)
		);
	});
	const marketItems = $derived([
		{ href: '/custom-tokens', title: 'Magi Tokens / NFTs', hint: 'What you hold' },
		{ href: '/market', title: 'Magi Market', hint: 'Buy and sell' },
		...(decides
			? [{ href: '/approvals', title: 'Approvals', hint: 'Tokens that wait for you' }]
			: [])
	]);

	/**
	 * Does this device have a pointer that can hover?
	 *
	 * Everything below is for the one that does. A touch screen has no hover
	 * state, and browsers synthesise `mouseenter` from a tap, so opening on
	 * hover there would fight the tap that is meant to navigate. On touch the
	 * nav item keeps its old behaviour exactly: the first tap opens the menu.
	 *
	 * Read on mount rather than at module scope (there is no `window` during
	 * SSR) and watched, because a tablet with a keyboard dock changes answer.
	 */
	let canHover = $state(false);
	onMount(() => {
		const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
		const sync = () => (canHover = mq.matches);
		sync();
		mq.addEventListener('change', sync);
		return () => mq.removeEventListener('change', sync);
	});

	let navEl: HTMLElement | undefined = $state();
	/** Whether the nav row has items hidden off either end (phones only — it
	 *  wraps rather than scrolls above 560px, so both stay false). */
	let navEdges = $state<ScrollEdges>({ start: false, end: false });
	/** Viewport y of the nav row's bottom edge, for the mobile popups. */
	let menuTop = $state(0);

	/**
	 * How the open menu was opened.
	 *
	 * Only a menu the reader clicked open gets the full-page scrim. A hovered
	 * one closes itself when the pointer leaves, and a scrim that appears
	 * merely because the pointer passed over "Wallet" would swallow the next
	 * click anywhere on the page below the header.
	 */
	let openedBy: 'click' | 'hover' | null = $state(null);
	let hoverCloseTimer: ReturnType<typeof setTimeout> | undefined;

	function openMenu(name: Exclude<MenuName, null>, by: 'click' | 'hover') {
		clearTimeout(hoverCloseTimer);
		menu = name;
		openedBy = by;
		// On a phone the nav is a horizontal scroller, and an `overflow-x` box
		// clips an absolutely-positioned popup inside it. The phone rule takes
		// the nav popups out of the scroller with `position: fixed`, which
		// needs a viewport coordinate rather than an offset — measured here,
		// on open, so it is right wherever the page happens to be scrolled.
		if (navEl) menuTop = Math.round(navEl.getBoundingClientRect().bottom + 6);
	}
	function toggle(name: Exclude<MenuName, null>) {
		if (menu === name) {
			closeMenus();
			return;
		}
		openMenu(name, 'click');
	}
	function closeMenus() {
		clearTimeout(hoverCloseTimer);
		menu = null;
		openedBy = null;
	}

	/** Pointer over a nav group: show its menu. Moving along the row from one
	 *  group to the next swaps them with no flicker — the pending close is
	 *  cancelled before the new one opens. */
	function hoverOpen(name: Exclude<MenuName, null>) {
		if (!canHover) return;
		openMenu(name, 'hover');
	}
	/**
	 * Pointer gone: close, but not in the same frame.
	 *
	 * The popup hangs 6px below its button and that gap belongs to the nav, so
	 * a straight line from the button to the first item leaves the wrapper for
	 * a moment — closing instantly makes the menu unreachable by the obvious
	 * movement. A menu the reader CLICKED open is left alone: they asked for
	 * it, and the scrim is what closes that one.
	 */
	function hoverClose() {
		if (!canHover || openedBy !== 'hover') return;
		clearTimeout(hoverCloseTimer);
		hoverCloseTimer = setTimeout(() => {
			if (openedBy === 'hover') closeMenus();
		}, 180);
	}
	/** Tab into a group: same as hovering it, so the menu is reachable without
	 *  a pointer. Hover-capable only — on a touch screen focus arrives WITH the
	 *  tap, and the tap is the toggle. */
	function focusOpen(name: Exclude<MenuName, null>) {
		if (!canHover) return;
		openMenu(name, 'hover');
	}
	/** ...and out of it again, unless focus merely moved into its own popup. */
	function focusClose(e: FocusEvent) {
		if (!canHover || openedBy !== 'hover') return;
		const wrap = e.currentTarget as HTMLElement;
		const next = e.relatedTarget;
		if (next instanceof Node && wrap.contains(next)) return;
		closeMenus();
	}

	/**
	 * Clicking the group itself goes to its first entry.
	 *
	 * The item was a `<button>` that only toggled, so "Wallet" — a word that
	 * names a place — led nowhere on its own and the reader had to pick from a
	 * list to get anywhere. It is a real link now (middle-click and
	 * open-in-new-tab work), pointing at the same destination its first menu
	 * entry does.
	 *
	 * Except on touch, where there is no hover to open the menu with: there the
	 * tap must still be the toggle, or the other four wallet pages would have
	 * no way in from the top bar at all.
	 */
	function onGroupClick(e: MouseEvent, name: Exclude<MenuName, null>) {
		if (canHover) return;
		e.preventDefault();
		toggle(name);
	}
	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') closeMenus();
	}

	/**
	 * Coins drifting behind the swap card. Decorative, but they sit directly
	 * behind a swap form, so they read as a list of what it can swap — so only
	 * assets the card actually offers belong here. DASH still does not, and is
	 * still out; ETH and USDC do now (the EVM bridge), and take back the two
	 * mid slots that were holding a repeated BTC and HBD in their place. Icons
	 * are the same files the picker uses, `Coin.eth.icon` / `Coin.usdc.icon`.
	 * Positions, sizes and motion unchanged.
	 */
	const coins = [
		{ src: '/hive/hive.svg', size: 76, left: '11%', top: '29%', blur: 0, op: 1, dur: 9, delay: -2 },
		{ src: '/btc/btc.svg', size: 88, left: '84%', top: '37%', blur: 0, op: 1, dur: 11, delay: -5 },
		{
			src: '/usdc/usdc.svg',
			size: 52,
			left: '78%',
			top: '12%',
			blur: 2,
			op: 0.8,
			dur: 8,
			delay: -1
		},
		{
			src: '/eth/eth.svg',
			size: 56,
			left: '7%',
			top: '70%',
			blur: 2,
			op: 0.8,
			dur: 10,
			delay: -6
		},
		{
			src: '/coins/hbd-coin.svg',
			size: 46,
			left: '21%',
			top: '58%',
			blur: 2,
			op: 0.8,
			dur: 12,
			delay: -3
		},
		{
			src: '/coins/hive-coin.svg',
			size: 34,
			left: '93%',
			top: '72%',
			blur: 5,
			op: 0.5,
			dur: 9,
			delay: -4
		},
		{
			src: '/btc/btc.svg',
			size: 30,
			left: '5%',
			top: '13%',
			blur: 6,
			op: 0.45,
			dur: 10,
			delay: -7
		},
		{
			src: '/hive/hbd.svg',
			size: 26,
			left: '66%',
			top: '82%',
			blur: 6,
			op: 0.45,
			dur: 11,
			delay: -2
		}
	];
</script>

<!-- A popup pinned to the viewport (the phone rule below) would otherwise
     hang in mid-air once the page moves under it. -->
<svelte:window onkeydown={onKeydown} onscroll={closeMenus} />

<div class={['alt-root', altThemeClass($altTheme)]}>
	<div class="alt-page">
		<div class="alt-mesh" aria-hidden="true"></div>

		{#if floatingCoins}
			<div class="coins" aria-hidden="true">
				{#each coins as c, i (i)}
					<img
						class="alt-float"
						src={c.src}
						alt=""
						style:--size="{c.size}px"
						style:--left={c.left}
						style:--top={c.top}
						style:--blur="{c.blur}px"
						style:--op={c.op}
						style:--dur="{c.dur}s"
						style:--delay="{c.delay}s"
					/>
				{/each}
			</div>
		{/if}

		<header>
			<a class="brand osa-logo" href="/">
				<OsaWasp />
				<span>osa<span class="osa-logo-accent">swap</span></span>
			</a>

			<nav bind:this={navEl} style:--menu-top="{menuTop}px" use:scrollEdges={(e) => (navEdges = e)}>
				<span class={['alt-rail-arrow', 'start', { on: navEdges.start }]} aria-hidden="true">
					<ChevronLeft size={12} />
				</span>
				<a class={['nav-item', { active: isActive('/') }]} href="/">Swap</a>
				<a class={['nav-item', { active: isActive('/pools') }]} href="/pools">Pools</a>

				{#if connected}
					{@render navGroup('wallet', 'Wallet', walletItems)}
					{@render navGroup('market', 'Magi Market', marketItems)}

					<a
						class={['nav-item', { active: isActive('/witness-assistant') }]}
						href="/witness-assistant"
					>
						Witnesses
					</a>
				{/if}
				<!-- For everybody, connected or not. The live site shows it once moving is open. -->
				{#if filesOpen() || isVscTestnet() || /(^|[.-])dev\./.test(page.url.hostname)}
					<a class={['nav-item', { active: isActive('/migrate') }]} href="/migrate">
						Migrate from Hive Engine to Magi
					</a>
				{/if}

				<span class={['alt-rail-arrow', 'end', { on: navEdges.end }]} aria-hidden="true">
					<ChevronRight size={12} />
				</span>
			</nav>

			<!-- Order, left to right: what the session IS, then what you can
			     change, then who you are. The read-outs (network, resource
			     credits) are pills; the three controls (theme, notifications,
			     preferences) are same-sized round icon buttons; the account
			     chip ends the row. Theme and preferences sit together because
			     both are settings, and the cog is last of the three so it
			     stays next to the account it belongs to. The network pill is
			     absent on mainnet, so most sessions open on the RC pill. -->
			<div class="right">
				<NetworkChip />
				{#if connected}
					<div class="rc-wrap">
						<button
							type="button"
							class="rc-badge"
							aria-describedby="rc-tip"
							aria-expanded={rcTip}
							onclick={() => (rcTip = !rcTip)}
							onblur={() => (rcTip = false)}
						>
							<span class="rc-text rc-full">{rcDisplay}</span>
							<span class="rc-text rc-short">{rcCompact}</span>
						</button>
						<div id="rc-tip" role="tooltip" class={['rc-tip', { open: rcTip }]}>
							<span class="rc-tip-head">Resource credits</span>
							{#if !rcLoading}
								<span class="rc-tip-now">
									{formatAmountGrouped(rc.now, 0)} of {formatAmountGrouped(rc.max, 0)} available
								</span>
							{/if}
							<p>
								What a transaction costs on Magi instead of a fee. Sending, swapping or calling a
								contract holds some of your credits; they come back in full over the next 5 days.
							</p>
							<p>
								Your allowance is 1,000 credits for every HBD you hold on Magi{#if isHiveSession},
									plus {formatAmountGrouped(FREE_RC_ALLOWANCE, 0)} free for a Hive account{/if}.
								Deposit HBD to raise it.
							</p>
						</div>
					</div>
				{/if}
				<ThemeToggle />
				{#if connected}
					<div class="bell"><Notifications /></div>
				{/if}
				<a class="cog" href="/preferences" title="Preferences" aria-label="Preferences">
					<Settings size={18} />
				</a>
				{#if connected}
					<div class="menu-wrap">
						<button
							class={['account', { open: menu === 'account' }]}
							type="button"
							aria-expanded={menu === 'account'}
							aria-haspopup="menu"
							onclick={() => toggle('account')}
						>
							{@render avatarChip()}
							<span class="account-name">{account}</span>
							<ChevronDown size={14} />
						</button>
						{#if menu === 'account'}
							{@render accountPopup()}
						{/if}
					</div>
				{:else}
					<button class="connect" type="button" onclick={openConnect}>Connect</button>
				{/if}
			</div>
			<span class="osa-header-line" aria-hidden="true"></span>
		</header>

		<!-- Clicking anywhere outside a popup closes it. The element only exists
		     while one is open, so it never swallows an ordinary click. -->
		{#if menu && openedBy === 'click'}
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div class="menu-scrim" onclick={closeMenus}></div>
		{/if}

		<main class={width}>
			{@render children()}
		</main>

		<footer>
			<a class="powered" href="https://magiprotocol.com" target="_blank" rel="noopener noreferrer">
				Powered by <img src="/magi-with-name.svg" alt="Magi" />
			</a>
			<div class="links">
				<a href="https://docs.magiprotocol.com" target="_blank" rel="noopener noreferrer">Docs</a>
				<span>·</span>
				<a href="https://vsc.techcoderx.com" target="_blank" rel="noopener noreferrer">Explorer</a>
				<span>·</span>
				<span>© 2026 OsaSwap</span>
			</div>
		</footer>
	</div>
</div>

{#snippet avatarChip()}
	<span class="avatar">
		{#if avatarUrl}
			<!-- Decorative: the name is right beside it in both places. A picture
			     that 404s or is withdrawn falls back to the initial rather than
			     leaving a broken-image chip. -->
			<img src={avatarUrl} alt="" onerror={() => (avatarUrl = null)} />
		{:else}
			{(account ?? '?').charAt(0).toUpperCase()}
		{/if}
	</span>
{/snippet}

{#snippet accountPopup()}
	<!-- Right-aligned: this one hangs off the last element in the header, and
	     `left: 0` would run it off the side of the page. -->
	<div class="popup popup-right">
		<!-- The chip hides the name below 760px and truncates it at 12ch above,
		     so the popup is the one place the whole account is readable. -->
		<div class="popup-head">
			{@render avatarChip()}
			<span class="popup-account">{account}</span>
		</div>
		{#if isHiveSession}
			<button class="popup-item" type="button" onclick={openSwitchUser}>
				<span class="popup-title"><Users size={14} /> Switch user</span>
				<span class="popup-hint">Add, switch or remove a Hive account</span>
			</button>
		{/if}
		<button class="popup-item" type="button" onclick={handleLogout}>
			<span class="popup-title"><LogOut size={14} /> Log out</span>
			<span class="popup-hint">
				{isHiveSession ? 'Sign out of this account' : 'Disconnect your wallet'}
			</span>
		</button>
	</div>
{/snippet}

<!--
	A nav item that is both a link and a menu: hovering (or tabbing to) it opens
	the list, clicking it goes to the first entry. The two groups were written
	out twice with the same six attributes, which is how they came to differ —
	one of them is enough now that there is behaviour attached.

	`mouseenter`/`mouseleave` rather than `mouseover`/`mouseout`: they do not
	fire again for every child the pointer crosses, so moving down the list of
	entries cannot re-trigger the open.
-->
{#snippet navGroup(
	name: Exclude<MenuName, null>,
	label: string,
	items: { href: string; title: string; hint: string }[]
)}
	<div
		class="menu-wrap"
		onmouseenter={() => hoverOpen(name)}
		onmouseleave={hoverClose}
		onfocusin={() => focusOpen(name)}
		onfocusout={focusClose}
	>
		<a
			class={['nav-item', { open: menu === name, active: groupActive(items) }]}
			href={items[0].href}
			aria-expanded={menu === name}
			aria-haspopup="menu"
			onclick={(e) => onGroupClick(e, name)}
		>
			{label}
			<ChevronDown size={14} />
		</a>
		{#if menu === name}
			{@render popup(items)}
		{/if}
	</div>
{/snippet}

{#snippet popup(items: { href: string; title: string; hint: string }[])}
	<div class="popup">
		{#each items as item (item.href)}
			<a class="popup-item" href={item.href} onclick={closeMenus}>
				<span class="popup-title">{item.title}</span>
				<span class="popup-hint">{item.hint}</span>
			</a>
		{/each}
	</div>
{/snippet}

<style lang="scss">
	.coins {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		/**
		 * A viewport-tall box, NOT `inset: 0`.
		 *
		 * Every coin is placed at a `top` percentage, so with `inset: 0` the
		 * layer was as tall as the whole document and each position was a
		 * percentage of however much content happened to be below the fold.
		 * On a logged-in reload that changes under you: the auth store starts
		 * `pending` with no value, so `/` renders the logged-out landing
		 * sections (~2000px) for the second it takes the session to restore,
		 * then drops them — and the coins jumped up by as much as 1400px as
		 * the page collapsed. The same thing happens, smaller, whenever
		 * anything below the card changes height.
		 *
		 * Bound to the viewport the layer cannot hear about any of it, and
		 * the coins stay where the design put them: behind the swap card.
		 * `svh` rather than `dvh` so a phone hiding its URL bar mid-scroll
		 * does not start the drift all over again.
		 */
		height: 100vh;
		height: 100svh;
		pointer-events: none;
		z-index: 0;
		overflow: hidden;
	}
	.coins img {
		position: absolute;
		left: var(--left);
		top: var(--top);
		width: var(--size);
		height: var(--size);
		opacity: var(--op);
		filter: blur(var(--blur)) drop-shadow(0 12px 28px rgba(0, 0, 0, 0.35));
		animation: alt-float var(--dur) ease-in-out infinite;
		animation-delay: var(--delay);
	}

	header {
		position: relative;
		z-index: 5;
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 14px clamp(16px, 4vw, 32px);
		flex-wrap: wrap;
	}
	.brand {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-right: 16px;
		color: var(--alt-tx);
		text-decoration: none;
	}
	/* The 22px wordmark, centred on the row like the 14px tabs, sat with its
	   baseline 3px below theirs, so the name read as lower than the tabs
	   (owner 18.12). Lift the whole lockup, wasp and name together, onto the
	   tabs' baseline, wherever the tabs share its row. */
	@media (min-width: 561px) {
		.brand {
			position: relative;
			top: -3px;
		}
	}

	nav {
		display: flex;
		align-items: center;
		gap: 2px;
		flex: 1;
		flex-wrap: wrap;
	}
	.nav-item {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font: inherit;
		font-size: 14px;
		font-weight: 600;
		color: var(--alt-tx-2);
		background: none;
		border: 0;
		padding: 8px 14px;
		border-radius: 999px;
		text-decoration: none;
		cursor: pointer;
		white-space: nowrap;
	}
	/* So that the last, long one still fits the row on a laptop. */
	@media (min-width: 561px) and (max-width: 1535px) {
		.nav-item {
			padding: 8px 11px;
		}
	}
	@media (min-width: 561px) and (max-width: 1400px) {
		.nav-item {
			padding: 8px 7px;
		}
	}
	.nav-item:hover {
		background: var(--alt-chip);
		color: var(--alt-tx);
	}
	.nav-item.active {
		color: var(--alt-tx);
		font-weight: 700;
	}
	.nav-item.open {
		background: var(--alt-chip);
		color: var(--alt-tx);
	}

	.menu-wrap {
		position: relative;
	}
	.popup {
		position: absolute;
		top: calc(100% + 6px);
		left: 0;
		z-index: 20;
		min-width: 240px;
		padding: 6px;
		border-radius: 18px;
		background: var(--alt-modal);
		border: 1px solid var(--alt-card-border);
		box-shadow: 0 16px 48px rgba(0, 0, 0, 0.35);
	}
	/* Right-aligned variant, for a popup hanging off the end of the header. */
	.popup-right {
		left: auto;
		right: 0;
	}
	.popup-head {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 12px 10px;
		margin-bottom: 4px;
		border-bottom: 1px solid var(--alt-card-border);
	}
	.popup-account {
		font-size: 14px;
		font-weight: 700;
		color: var(--alt-tx);
		overflow-wrap: anywhere;
	}
	.popup-item {
		display: flex;
		flex-direction: column;
		gap: 1px;
		padding: 10px 12px;
		border-radius: 12px;
		text-decoration: none;
		/* The account popup's items are <button>s, the nav popups' are <a>s;
		   these four lines are what make a button look like the link. */
		width: 100%;
		/* There is no global border-box in this project, so `width: 100%` was
		   the popup's CONTENT width and the 12px side padding was ADDED to it:
		   every item ended up 24px wider than the panel, and hovering one drew
		   a highlight that hung 18px off the panel's right edge, past its
		   rounded corner — the stray overlay in the nav dropdowns. */
		box-sizing: border-box;
		text-align: left;
		background: none;
		border: 0;
		font: inherit;
		cursor: pointer;
	}
	.popup-item:hover {
		background: var(--alt-chip);
	}
	.popup-title {
		display: flex;
		align-items: center;
		gap: 7px;
		font-size: 14px;
		font-weight: 700;
		color: var(--alt-tx);
	}
	.popup-hint {
		font-size: 12px;
		font-weight: 500;
		color: var(--alt-mut);
	}
	/* Below the header, not above it. `header` sets `z-index: 5`, which makes it
	   a stacking context, so the popup's own `z-index: 20` only orders it
	   *within* the header — against this scrim the whole header counts as 5. A
	   scrim above that still shows the popup (it is transparent) while eating
	   every click aimed at it. Sitting at 4 it covers the page content
	   (`main` and `footer` are at 1) and nothing else. */
	.menu-scrim {
		position: fixed;
		inset: 0;
		z-index: 4;
	}

	.right {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	/* Resource credits and the notification bell, carried over from the old
	   top bar. Both are account state, so neither exists logged out. */
	.rc-wrap {
		position: relative;
		display: flex;
		align-items: center;
	}
	.rc-badge {
		display: flex;
		align-items: center;
		height: 34px;
		padding: 0 14px;
		border-radius: 999px;
		background: var(--alt-field);
		border: 1px solid var(--alt-field-border);
		white-space: nowrap;
		/* It is a button now, for the explainer — but it is still a read-out,
		   so it keeps the pill's look and gains only the cursor. */
		font: inherit;
		cursor: help;
	}
	/* Same panel as the header's dropdowns: `--alt-modal` and not `--alt-card`,
	   which is a translucent glass in the default theme and would have let the
	   page's text read through the explainer. */
	.rc-tip {
		position: absolute;
		top: calc(100% + 8px);
		right: 0;
		z-index: 20;
		width: 290px;
		padding: 10px 12px 11px;
		border-radius: 14px;
		background: var(--alt-modal);
		border: 1px solid var(--alt-card-border);
		box-shadow: 0 16px 48px rgba(0, 0, 0, 0.35);
		text-align: left;
		white-space: normal;
		/* Never in the way of the controls it sits over: it is told, not
		   operated. */
		pointer-events: none;
		opacity: 0;
		visibility: hidden;
		transition:
			opacity 0.12s ease,
			visibility 0.12s ease;
	}
	.rc-wrap:hover .rc-tip,
	.rc-wrap:focus-within .rc-tip,
	.rc-tip.open {
		opacity: 1;
		visibility: visible;
	}
	.rc-tip-head {
		display: block;
		font-size: 13px;
		font-weight: 700;
		color: var(--alt-tx);
	}
	.rc-tip-now {
		display: block;
		margin-top: 1px;
		font-size: 12px;
		font-weight: 600;
		color: var(--alt-tx-2);
	}
	.rc-tip p {
		margin: 7px 0 0;
		font-size: 12px;
		font-weight: 500;
		line-height: 1.45;
		color: var(--alt-mut);
	}
	.rc-text {
		font-size: 12.5px;
		font-weight: 600;
		color: var(--alt-tx-2);
	}
	/* Both forms are rendered; the phone rule swaps which one shows. */
	.rc-short {
		display: none;
	}
	.bell {
		display: flex;
		align-items: center;
	}
	/* The bell is the old design system's `PillButton styleType="icon"`, which
	   is a FILLED circle with no border (`rgba(255,255,255,.1)`), while the cog
	   next to it is bordered and transparent — two different buttons sitting
	   side by side in the same corner. PillButton is shared with the old shell,
	   so the match is made here: same 40px round, same border, same hover as
	   `.cog` below. The `:hover` override also has to beat PillButton's own
	   `.icon:hover`, which recolours the icon and border to #6f6af8. */
	.bell :global(button.icon) {
		margin: 0;
		border-radius: 999px;
		background: transparent;
		border: 1px solid var(--alt-card-border);
		color: var(--alt-tx-2);
		width: var(--alt-icon-btn, 42px);
		height: var(--alt-icon-btn, 42px);
	}
	.bell :global(button.icon:hover),
	.bell :global(button.icon:active) {
		background: var(--alt-chip);
		border-color: var(--alt-card-border);
		color: var(--alt-tx);
	}

	.cog {
		/* `border-box` and 42 rather than `content-box` and 40 — they render
		   identically, but the bell beside it is a `PillButton`, which is
		   border-box, and the two have to agree on one number to stay the same
		   size. `--alt-icon-btn` is that number; the phone rule shrinks it. */
		box-sizing: border-box;
		width: var(--alt-icon-btn, 42px);
		height: var(--alt-icon-btn, 42px);
		border-radius: 999px;
		border: 1px solid var(--alt-card-border);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		color: var(--alt-tx-2);
		text-decoration: none;
	}
	.cog:hover {
		background: var(--alt-chip);
		color: var(--alt-tx);
	}
	.connect {
		font: inherit;
		cursor: pointer;
		border-radius: 999px;
		background: var(--alt-acc-soft);
		color: var(--alt-acc-tx);
		font-size: 14px;
		font-weight: 700;
		padding: 10px 18px;
		text-decoration: none;
	}
	.connect:hover {
		background: var(--alt-acc-soft-hover);
	}
	.account {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		padding: 5px 10px 5px 5px;
		border-radius: 999px;
		background: var(--alt-chip);
		border: 1px solid var(--alt-card-border);
		color: var(--alt-tx);
		text-decoration: none;
		font: inherit;
		cursor: pointer;
	}
	.account:hover,
	.account.open {
		background: var(--alt-chip-hover);
	}
	.avatar {
		width: 28px;
		height: 28px;
		border-radius: 999px;
		background: linear-gradient(135deg, #7b74ff, #5b54e0);
		color: #fff;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		font-size: 13px;
		font-weight: 800;
		/* The picture is round like the disc it replaces, and cropped to the
		   square the disc is rather than squashed into it. */
		overflow: hidden;
		flex: none;
		img {
			width: 100%;
			height: 100%;
			border-radius: inherit;
			object-fit: cover;
			display: block;
		}
	}
	.account-name {
		font-size: 14px;
		font-weight: 700;
		max-width: 12ch;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	main {
		position: relative;
		z-index: 1;
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 100%;
		/* Named so a full-bleed child can cancel exactly this much. */
		--alt-main-pad-x: clamp(16px, 4vw, 32px);
		/* 2vh, not the 8vh this started at: 8vh of a tall desktop window is 88px
			 of nothing between the nav and the page's own heading, which reads as a
			 hole rather than as breathing room. Small enough now that the phone
			 breakpoint no longer needs its own, smaller value. */
		padding: clamp(12px, 2vh, 24px) var(--alt-main-pad-x) 48px;
		box-sizing: border-box;
	}
	/* A task page's CARD is 470px, but its heading is not — the hero has to
	   breathe, so the column is wider and the page narrows the card itself. */
	/* A page child opts out of the column with `data-fullbleed`, for content
	   drawn to span the window — the marketing sections under the logged-out
	   swap card. Without the opt-out the cap below wins over any width the
	   child sets, and a full-bleed section silently renders at column width. */
	main.task > :global(*:not([data-fullbleed])) {
		width: 100%;
		max-width: 760px;
	}
	main.wide > :global(*:not([data-fullbleed])) {
		width: 100%;
		max-width: 1120px;
	}
	/*
	 * `main` is a centred flex column, so the usual `width: 100vw` +
	 * `margin-inline: calc(50% - 50vw)` trick does NOT reach the window edges
	 * here — flex centring recomputes around the negative margins and the
	 * child lands at the column width instead. `align-self: stretch` fills the
	 * container's cross size, and cancelling `main`'s own padding takes it the
	 * rest of the way out.
	 */
	main > :global([data-fullbleed]) {
		align-self: stretch;
		width: auto;
		max-width: none;
		margin-inline: calc(-1 * var(--alt-main-pad-x));
	}

	footer {
		position: relative;
		z-index: 1;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		padding: 18px clamp(16px, 4vw, 32px);
		font-size: 12px;
		color: var(--alt-mut);
	}
	.powered {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: var(--alt-mut);
		text-decoration: none;
	}
	.powered img {
		height: 16px;
		opacity: 0.6;
		filter: var(--alt-magi-filter);
	}
	.links {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}
	.links a {
		color: var(--alt-mut);
		text-decoration: none;
	}
	.links a:hover {
		color: var(--alt-tx-2);
	}

	/* The coins are drawn behind a *translucent* card. On a wide screen they
	   are placed in the margins either side of it; once the column narrows to
	   the card's own width they end up behind it instead, and glass being
	   glass, they read as blobs sitting ON the task. The reference prototype
	   is desktop-only and has no answer for this — drop them. */
	@media (max-width: 760px) {
		.coins {
			display: none;
		}
		.account-name {
			display: none;
		}
	}

	/* Narrower still, brand + nav + account no longer share a line. Left to
	   itself `nav` wraps *inside* its own flex child and stacks Swap over
	   Pools next to the logo; give it a row of its own instead. */
	@media (max-width: 560px) {
		/* The top row has to fit: RC chip + bell + cog + account chip. At the
		   full 42px each, plus the untruncated RC figure, the account chip was
		   being cut off by the edge of the screen. */
		.alt-page {
			--alt-icon-btn: 34px;
		}
		.brand {
			margin-right: auto;
		}
		/* Brand + buttons do not fit one phone row, so the buttons wrap onto
		   their own line — where, left to themselves, they start at the left
		   margin under the logo and read as a second unrelated toolbar.
		   `margin-left: auto` keeps them on the right edge they occupy on a
		   desktop. (`.brand`'s `margin-right: auto` only pushes within a line,
		   and once these two are on separate lines it does nothing for this
		   one.) */
		.right {
			margin-left: auto;
			gap: 8px;
		}
		.rc-badge {
			height: 30px;
			padding: 0 10px;
		}
		/* Anchored to the badge's right edge, a 290px panel ran off the left
		   of a 390px screen: the compact chip sits in the middle of the
		   header's second row, not at its end. Dropping `relative` from the
		   wrapper hands the panel to the HEADER as its containing block, so it
		   hangs under the whole bar and inside both margins — and still scrolls
		   with the chip it belongs to, which a fixed panel would not. */
		.rc-wrap {
			position: static;
		}
		.rc-tip {
			left: 12px;
			right: 12px;
			width: auto;
		}
		.rc-full {
			display: none;
		}
		.rc-short {
			display: inline;
			font-size: 11.5px;
		}
		.bell :global(button.icon svg) {
			width: 18px;
			height: 18px;
		}
		.account {
			padding: 3px 7px 3px 3px;
			gap: 5px;
		}
		.avatar {
			width: 26px;
			height: 26px;
			font-size: 12px;
		}

		/* Five nav items do not fit one phone row and wrapping them cost a
		   whole second row of header before the page even started. A scroller
		   keeps them on one line; `justify-content` has to go with it, because
		   centring an overflowing flex row makes the first item unreachable
		   (it overflows past scroll position 0). Full-bleed so the row runs to
		   the screen edges and the last item is not half-hidden in the gutter. */
		nav {
			order: 3;
			flex-basis: 100%;
			flex-wrap: nowrap;
			justify-content: flex-start;
			overflow-x: auto;
			overscroll-behavior-x: contain;
			scrollbar-width: none;
			margin: 0 calc(-1 * clamp(16px, 4vw, 32px));
			padding: 0 clamp(16px, 4vw, 32px);
		}
		nav::-webkit-scrollbar {
			display: none;
		}
		.menu-wrap,
		.nav-item {
			flex: none;
		}
		/* Tighter than the desktop's 14px: the padding is what the eye reads
		   as the gap between items, and at this width it was spacing five
		   items out over more than a screen's width for no reason. */
		.nav-item {
			padding: 8px 9px;
		}
		/* Out of the scroller: an `overflow-x` box clips its absolutely
		   positioned children, so the dropdowns would be trapped inside a 40px
		   tall strip. `--menu-top` is set in `toggle()`. */
		nav .popup {
			position: fixed;
			top: var(--menu-top, 64px);
			left: 12px;
			right: 12px;
			min-width: 0;
		}

		main {
			padding-top: 12px;
		}
	}
</style>
