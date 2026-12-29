<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import OsaGlow from '$lib/osa/OsaGlow.svelte';
	import { KeyTypes } from '@aioha/aioha';
	import { getAuth } from '$lib/auth/store';
	import HiveLogin from '$lib/auth/HiveLogin.svelte';
	import { vscNetworkId } from '../../../client';
	import { gqlEndpoints, configuredGqlEndpoints } from '$lib/nodeSelection/select';
	import { fetchTokenRegistry, knownTokenIcon } from '$lib/tokens/customTokens';
	import '@vsc.eco/market-widget/styles.css';
	import '@styles/widgetsLight.css';

	let auth = $derived(getAuth()());
	let username = $derived(auth.value?.username);
	let aioha = $derived(auth.value?.aioha);

	// The deployed magi-market contract, per network. Mainnet is the contract
	// milo deployed 2026-07-22; testnet is the long-standing instance. The
	// SDK's own MAINNET_CONFIG still ships the testnet id as a placeholder, so
	// we must set marketContractId explicitly — this is what "connects the page
	// to the new contract".
	const isTestnet = vscNetworkId === 'vsc-testnet';
	const marketContractId = isTestnet
		? 'vsc1BnMAaeUzhzVcfKMDG5vphthhymk6irjLNq'
		: 'vsc1BdZFXb8HdLptKUamNG4nL74hSb6UUBEiQA';

	// Read side (listings/auctions/mint-spots) is served by an indexer that
	// projects the magi_market_* fold views. Declared order, NOT the latency
	// ranking: failover fires only on error, never on an empty result, so the
	// indexer that actually tracks this contract has to come first or a
	// generic one answers "no listings" and is believed.
	const indexerHasuraUrls = configuredGqlEndpoints('indexer');

	// VSC node GraphQL — used by the SDK for getStateByKeys / findContractOutput
	// (write verification). Every VSC node serves the same chain state, so this
	// takes the auto-selected order: the latency-ranked pick leads, the rest
	// stay as failover. Both lists are network-switched in lib/nodeSelection.
	const gqlUrls = gqlEndpoints('vsc');

	const marketConfig = {
		network: (isTestnet ? 'vsc-testnet' : 'vsc-mainnet') as 'vsc-testnet' | 'vsc-mainnet',
		marketContractId,
		indexerHasuraUrls,
		gqlUrls,
		// patches/vsc-eco-market-widget.patch. Without a logo: the widget's own initials.
		tokenIcon: (t: { id: string; symbol: string }) =>
			t.id === 'hive' || t.id === 'hbd' ? undefined : knownTokenIcon(t.symbol, t.id)
	};

	let host: HTMLDivElement | undefined = $state();
	let ready = $state(false);
	// React root + MagiMarketPanel are loaded dynamically so the SSR bundle
	// stays react-free and the import only runs once we're in the browser.
	type ReactRoot = { render: (node: unknown) => void; unmount: () => void };
	let root: ReactRoot | undefined;
	let createElement: ((type: unknown, props: Record<string, unknown>) => unknown) | undefined;
	let MagiMarketPanel: unknown;

	onMount(async () => {
		const [react, reactDom, widget] = await Promise.all([
			import('react'),
			import('react-dom/client'),
			import('@vsc.eco/market-widget'),
			// Knows the logos; never throws. The market never waits long for them.
			Promise.race([fetchTokenRegistry(), new Promise((done) => setTimeout(done, 3_000))])
		]);
		if (!host) return;
		createElement = react.createElement as unknown as typeof createElement;
		MagiMarketPanel = widget.MagiMarketPanel;
		root = reactDom.createRoot(host) as unknown as ReactRoot;
		ready = true;
	});

	onDestroy(() => {
		root?.unmount();
		root = undefined;
	});

	$effect(() => {
		if (!ready || !root || !createElement || !MagiMarketPanel || !username) return;
		root.render(
			createElement(MagiMarketPanel, {
				aioha,
				keyType: KeyTypes.Active,
				username,
				config: marketConfig,
				enableRefresh: true
			})
		);
	});
</script>

<svelte:head>
	<title>NFT Market</title>
</svelte:head>

<h1>NFT Market</h1>

{#if !username}
	<p class="error">Connect a Hive wallet to use the NFT market.</p>
	<HiveLogin label="Connect Hive wallet" />
{:else if !ready}
	<p class="muted">Loading widget…</p>
{/if}

<OsaGlow><div bind:this={host} class="widget-host"></div></OsaGlow>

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
	/* Override the widget's internal max-width cap so it fills the main area. */
	.widget-host :global(.magi-token),
	.widget-host :global(.magi-market) {
		max-width: none;
		width: 100%;
	}
</style>
