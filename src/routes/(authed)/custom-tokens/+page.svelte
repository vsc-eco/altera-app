<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import OsaGlow from '$lib/osa/OsaGlow.svelte';
	import { KeyTypes } from '@aioha/aioha';
	import { openConnect } from '$lib/auth/connectModal';
	import { getAuth } from '$lib/auth/store';
	import { vscNetworkId } from '../../../client';
	import { gqlEndpoints, configuredGqlEndpoints, currentNetwork } from '$lib/nodeSelection/select';
	import { deployerUrlFor } from '$lib/nodeSelection/env';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { vscExplorerBase } from '$lib/constants';
	import { carefulWallet, whatCameOf } from '$lib/magiTransactions/carefulWallet';
	import HelpDialog from '$lib/magiTransactions/HelpDialog.svelte';
	import { filesOpen } from '$lib/migrate/files';
	import NewTokenPage from '$lib/newToken/NewTokenPage.svelte';
	import { fetchTokenRegistry, knownTokenIcon } from '$lib/tokens/customTokens';
	import { heldTokens, refreshHeldTokens } from '$lib/tokens/heldTokens';
	import { rereads } from '$lib/tokens/rereads';
	import LogoDialog, { type LogoToken } from '$lib/tokens/LogoDialog.svelte';
	import StakeDialog, { type StakeToken } from '$lib/staking/StakeDialog.svelte';
	import { stakingOf } from '$lib/staking/lookup.svelte';
	import Button from '$lib/ui/Button.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import '@vsc.eco/token-widget/styles.css';
	import '@styles/widgetsLight.css';

	let auth = $derived(getAuth()());
	let username = $derived(auth.value?.username);
	let aioha = $derived(auth.value?.aioha);

	// The widget defaults to MAINNET_CONFIG when no `config` is passed, so
	// without this the token page queried the MAINNET indexer and nodes even on
	// a testnet build — it looked "not connected to the testnet indexer"
	// because it genuinely was not talking to it.
	//
	// Ordering matters and is the same trap the market page documents: failover
	// fires on ERROR, never on an empty result. An indexer that does not track
	// these contracts answers "no tokens" perfectly successfully, so the one
	// that DOES track them has to come first or the fallback never runs.
	const isTestnet = vscNetworkId === 'vsc-testnet';
	const tokenConfig = {
		network: (isTestnet ? 'vsc-testnet' : 'vsc-mainnet') as 'vsc-testnet' | 'vsc-mainnet',
		// Declared order (see the note above), not the latency ranking.
		indexerHasuraUrls: configuredGqlEndpoints('indexer'),
		// VSC nodes all serve the same chain state, so these take the
		// auto-selected order with the latency-ranked pick leading.
		gqlUrls: gqlEndpoints('vsc'),
		deployerUrl: deployerUrlFor(currentNetwork())
	};

	// Which of the account's tokens have staking, for the button beside Send and Burn.
	const did = $derived(auth.value?.did ?? '');
	let open = $state<StakeToken | null>(null);
	/** Whose logo is being changed. */
	let logoOf = $state<LogoToken | null>(null);
	/** Bumped to make the widget read its balances again. */
	let refreshSeq = $state(0);
	const ids = $derived($heldTokens.tokens.map((t) => t.contractId).join());
	$effect(() => {
		if (did) refreshHeldTokens(did);
	});
	const staking = stakingOf(() => ids);
	const reread = rereads(() => {
		refreshSeq++;
		refreshHeldTokens(did);
		staking.look();
	});
	onMount(() => {
		const timer = setInterval(
			() => ($heldTokens.failed || $heldTokens.noStakes) && refreshHeldTokens(did),
			15_000
		);
		return () => clearInterval(timer);
	});

	/** The form for a new token stands in place of the lists: `?new`, so Back works. */
	const making = $derived(page.url.searchParams.has('new') && filesOpen());

	let host: HTMLDivElement | undefined = $state();
	let dialog = $state<HelpDialog>();
	/** One and the same while the account is: the widget reads everything again for a new one. */
	const wallet = $derived(
		aioha && username
			? carefulWallet(aioha, username, async (p) => (await dialog?.help(p)) ?? false)
			: undefined
	);
	let ready = $state(false);
	// React root + MagiAssets are loaded dynamically so the SSR bundle stays
	// react-free and the import only runs once we're in the browser.
	type ReactRoot = { render: (node: unknown) => void; unmount: () => void };
	let root: ReactRoot | undefined;
	let createElement:
		| ((type: unknown, props: Record<string, unknown>, ...children: unknown[]) => unknown)
		| undefined;
	let MagiAssets: unknown;
	let staked: typeof import('$lib/staking/StakedTab') | undefined;

	onMount(async () => {
		const [react, reactDom, widget, tab] = await Promise.all([
			import('react'),
			import('react-dom/client'),
			import('@vsc.eco/token-widget'),
			import('$lib/staking/StakedTab'),
			fetchTokenRegistry() // knows the logos; never throws
		]);
		if (!host) return;
		createElement = react.createElement as unknown as typeof createElement;
		MagiAssets = widget.MagiAssets;
		staked = tab;
		root = reactDom.createRoot(host) as unknown as ReactRoot;
		ready = true;
	});

	onDestroy(() => {
		root?.unmount();
		root = undefined;
	});

	type TokenInfo = { contractId: string; symbol: string };
	function tokenActions(info: TokenInfo) {
		const held = $heldTokens.tokens.find((t) => t.contractId === info.contractId);
		if (!held || !staked) return [];
		const buttons = [];
		// On every token once staking is open: the window says who can switch it on.
		if (staking.found?.[held.contractId] || (staking.found && filesOpen()))
			buttons.push({
				title: `Stake or unstake ${held.label}`,
				icon: staked.stakeIcon(),
				onClick: () => (open = held)
			});
		if (held.owner === did && filesOpen())
			buttons.push({
				title: `Change the logo of ${held.label}`,
				icon: staked.logoIcon(),
				onClick: () => (logoOf = held)
			});
		return buttons;
	}

	$effect(() => {
		if (!ready || !root || !createElement || !MagiAssets || !username) return;
		// React asks for the buttons later, where nothing is tracked: without this they only
		// come up once something else is clicked.
		void [staking.found, $heldTokens.tokens];
		root.render(
			createElement(MagiAssets, {
				aioha: wallet,
				keyType: KeyTypes.Active,
				username,
				config: tokenConfig,
				enableDeploy: true,
				// patches/vsc-eco-token-widget.patch: on the Tokens tab the Deploy button opens
				// our form. The widget's own makes a token its owner can pause, and OsaSwap
				// takes none of those.
				onDeployToken: filesOpen() ? () => goto('?new') : undefined,
				enableRefresh: true,
				enableUserSearch: true,
				// patches/vsc-eco-token-widget.patch. Without a logo: the widget's own initials.
				tokenIcon: (info: TokenInfo) => knownTokenIcon(info.symbol, info.contractId),
				tokenActions,
				// patches/vsc-eco-token-widget.patch: a third list beside NFTs and Tokens.
				extraTab: {
					title: 'Staked',
					view: (of: { account: string | null; readOnly: boolean; refreshSeq: number }) =>
						createElement!(staked!.StakedTab, {
							...of,
							iconOf: (t: TokenInfo) => knownTokenIcon(t.symbol, t.contractId),
							onOpen: (t: StakeToken) => (open = t)
						})
				},
				refreshSeq,
				firstTab: 'tokens',
				explorerBase: vscExplorerBase(),
				whatCameOf: async (tx: string) => {
					const came = await whatCameOf(tx);
					reread();
					return came;
				},
				loadError:
					'This list cannot be read right now. What you hold is safe on Magi, only the list does not answer. If it stays like this, pick another indexer under Preferences.'
			})
		);
	});
</script>

<svelte:head>
	<title>Magi Tokens / NFTs</title>
</svelte:head>

{#if making}
	<p class="back"><a href="/custom-tokens">Back to your tokens</a></p>
	<NewTokenPage />
{:else}
	<h1>Magi Tokens / NFTs</h1>
{/if}

{#if !username && !making}
	{#if auth.status === 'pending'}
		<p class="muted">Looking for your wallet…</p>
	{:else if auth.value}
		<Notice title="This page works with a Hive account.">
			You are connected with another kind of wallet. Its tokens are in the Portfolio, under Custom.
			{#snippet actions()}
				<Button variant="soft" href="/portfolio">Open the Portfolio</Button>
			{/snippet}
		</Notice>
	{:else}
		<Notice title="Connect a Hive account to see your tokens and NFTs.">
			{#snippet actions()}
				<Button variant="primary" onclick={() => openConnect()}>Connect</Button>
			{/snippet}
		</Notice>
	{/if}
{:else if !ready && !making}
	<p class="muted">Loading widget…</p>
{/if}

{#if username && !making && ($heldTokens.failed || $heldTokens.noStakes || staking.failed)}
	<Notice tone="warn" title="Staking cannot be read right now.">
		Your tokens and stakes are safe on Magi, only the list does not answer. It is asked again by
		itself, and then the Stake buttons are back.
	</Notice>
{/if}

<!-- Hidden and not removed: React keeps the lists. -->
<div class:hidden={making || !username}>
	<OsaGlow><div bind:this={host} class="widget-host"></div></OsaGlow>
</div>

<!-- The layout stretches its direct children. -->
<div class="dialog">
	<HelpDialog bind:this={dialog} />
	<StakeDialog bind:token={open} onchange={reread} />
	<LogoDialog bind:token={logoOf} onchange={() => refreshSeq++} />
</div>

<style>
	:global(h1) {
		margin-bottom: 12px;
		color: var(--dash-text-primary);
		font-family: 'Nunito Sans', sans-serif;
	}
	.back {
		margin: 4px 0 20px;
	}
	.muted {
		color: var(--dash-text-secondary);
	}
	.widget-host {
		width: 100%;
		/* A row with four icons must not push the card over the edge of a phone. */
		min-width: 0;
	}
	.dialog {
		display: contents;
	}
	.hidden {
		display: none;
	}
	/* Override the widget's internal 720px cap so it fills the main area. */
	.widget-host :global(.magi-token) {
		max-width: none;
		width: 100%;
	}
	/* An owner's token has five buttons. On a phone they leave its name no room. */
	@media (max-width: 560px) {
		.widget-host :global(.magi-token-token-row:has(.magi-token-icon-btn:nth-child(5))) {
			flex-wrap: wrap;
		}
		.widget-host :global(.magi-token-token-actions:has(.magi-token-icon-btn:nth-child(5))) {
			flex-basis: 100%;
			justify-content: flex-end;
		}
	}
</style>
