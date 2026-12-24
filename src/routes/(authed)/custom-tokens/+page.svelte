<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import OsaGlow from '$lib/osa/OsaGlow.svelte';
	import { KeyTypes } from '@aioha/aioha';
	import { getAuth } from '$lib/auth/store';
	import { vscNetworkId } from '../../../client';
	import { gqlEndpoints, configuredGqlEndpoints, currentNetwork } from '$lib/nodeSelection/select';
	import { deployerUrlFor } from '$lib/nodeSelection/env';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { filesOpen } from '$lib/migrate/files';
	import TokenStart from '$lib/migrate/TokenStart.svelte';
	import NewTokenPage from '$lib/newToken/NewTokenPage.svelte';
	import { fetchTokenRegistry, knownTokenIcon } from '$lib/tokens/customTokens';
	import { heldTokens, refreshHeldTokens } from '$lib/tokens/heldTokens';
	import StakeDialog, { type StakeToken } from '$lib/staking/StakeDialog.svelte';
	import { fetchStaking, stakeLabel, type Staking } from '$lib/staking/staking';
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
	let staking = $state.raw<Record<string, Staking> | null>(null);
	let open = $state<StakeToken | null>(null);
	/** Bumped to make the widget read its balances again. */
	let refreshSeq = $state(0);
	const ids = $derived($heldTokens.tokens.map((t) => t.contractId).join());
	$effect(() => {
		if (did) refreshHeldTokens(did);
	});
	async function look(list: string) {
		try {
			const found = await fetchStaking(list ? list.split(',') : []);
			if (list === ids) staking = found;
		} catch (err) {
			console.error('Failed to look for staking', err);
		}
	}
	$effect(() => {
		look(ids);
	});

	/** The form for a new token stands in place of the lists: `?new`, so Back works. */
	const making = $derived(page.url.searchParams.has('new') && filesOpen());

	let host: HTMLDivElement | undefined = $state();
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
		const title = held && stakeLabel(staking, held, did);
		if (!held || !title || !createElement) return [];
		// In words: nobody reads staking out of a lock, and a phone shows no title.
		const icon = createElement('span', { className: 'words' }, title);
		return [{ title, icon, onClick: () => (open = held) }];
	}

	$effect(() => {
		if (!ready || !root || !createElement || !MagiAssets || !username) return;
		root.render(
			createElement(MagiAssets, {
				aioha,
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
				refreshSeq
			})
		);
	});
</script>

<svelte:head>
	<title>Magi Tokens / NFTs</title>
</svelte:head>

<h1>Magi Tokens / NFTs</h1>

{#if making}
	<p><a href="/custom-tokens">Back to your tokens</a></p>
	<NewTokenPage />
{:else}
	<TokenStart />
{/if}

{#if !username}
	<p class="error">Connect a Hive wallet to manage Magi tokens and NFTs.</p>
{:else if !ready && !making}
	<p class="muted">Loading widget…</p>
{/if}

<!-- Hidden and not removed: React keeps the lists. -->
<div class:hidden={making}>
	<OsaGlow><div bind:this={host} class="widget-host"></div></OsaGlow>
</div>

<!-- The layout stretches its direct children. -->
<div class="dialog">
	<StakeDialog
		bind:token={open}
		onchange={() => {
			refreshSeq++;
			refreshHeldTokens(did);
			look(ids);
		}}
	/>
</div>

<style>
	:global(h1) {
		color: var(--dash-text-primary);
		font-family: 'Nunito Sans', sans-serif;
	}
	.error {
		color: var(--dash-text-secondary, #b66);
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
