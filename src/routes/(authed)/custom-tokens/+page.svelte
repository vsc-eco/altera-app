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
	import TokenStart from '$lib/migrate/TokenStart.svelte';
	import NewTokenPage from '$lib/newToken/NewTokenPage.svelte';
	import { fetchTokenRegistry, knownTokenIcon } from '$lib/tokens/customTokens';
	import { heldTokens, refreshHeldTokens } from '$lib/tokens/heldTokens';
	import { rereads } from '$lib/tokens/rereads';
	import StakeDialog, { type StakeToken } from '$lib/staking/StakeDialog.svelte';
	import { stakingOf } from '$lib/staking/lookup.svelte';
	import { stakeLabel } from '$lib/staking/staking';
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

	onMount(async () => {
		const [react, reactDom, widget] = await Promise.all([
			import('react'),
			import('react-dom/client'),
			import('@vsc.eco/token-widget'),
			fetchTokenRegistry() // knows the logos; never throws
		]);
		if (!host) return;
		createElement = react.createElement as unknown as typeof createElement;
		MagiAssets = widget.MagiAssets;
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
		const title = held && stakeLabel(staking.found, held, did);
		if (!held || !title || !createElement) return [];
		// In words: nobody reads staking out of a lock, and a phone shows no title.
		const icon = createElement('span', { className: 'words' }, title);
		return [{ title, icon, onClick: () => (open = held) }];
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

<h1>Magi Tokens / NFTs</h1>

{#if making}
	<p class="back"><a href="/custom-tokens">Back to your tokens</a></p>
	<NewTokenPage />
{:else}
	<TokenStart />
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
</div>

<style>
	:global(h1) {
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
	}
	.dialog {
		display: contents;
	}
	.hidden {
		display: none;
	}
	/* The widget's row buttons are squares for one icon. */
	.widget-host :global(.magi-token-icon-btn:has(.words)) {
		width: auto;
		padding: 0 10px;
		font: inherit;
		font-size: 12px;
		font-weight: 700;
		white-space: nowrap;
	}
	/* What the widget does itself on the narrowest phones: with a word among them the
	   buttons no longer fit beside the amount on the others either. */
	@media (max-width: 560px) {
		.widget-host:has(:global(.words)) :global(.magi-token-token-row) {
			flex-wrap: wrap;
		}
		.widget-host:has(:global(.words)) :global(.magi-token-token-info) {
			flex: 1 1 0;
		}
		.widget-host:has(:global(.words)) :global(.magi-token-token-actions) {
			flex: 1 1 100%;
			justify-content: flex-end;
			margin-left: 0;
		}
	}
	/* Override the widget's internal 720px cap so it fills the main area. */
	.widget-host :global(.magi-token) {
		max-width: none;
		width: 100%;
	}
</style>
