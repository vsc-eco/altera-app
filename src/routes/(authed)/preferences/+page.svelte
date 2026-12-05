<!--
	App Preferences, in three questions.

	It used to be one long form: a URL, a URL, a URL, a checkbox, and behind
	"Show Advanced Settings" four free-text boxes — one of which (Magi Custom
	Network ID) silently moved you to the testnet while the Hive chain ID, the
	asset names and the Hive RPC stayed on mainnet. That half-switched state
	does not announce itself; it fails as "missing active authority" on the
	first broadcast, several screens later.

	So the page now asks, in order: how should it look, which network am I on,
	and which servers should it talk to. The network is applied as a whole set
	(`lib/network/presets.ts`), with the hand-editable fields kept for Custom.
	Appearance applies as you click it; the other two change what the GraphQL
	and dhive clients were built with at module load, so they need the reload
	that Save does.
-->
<script lang="ts">
	import { browser } from '$app/environment';
	import { invalidateAll } from '$app/navigation';
	import { Card, LabelHint, Notice, PageHeader, Segmented, type SegmentedItem } from '$lib/ui';
	import PillButton from '$lib/PillButton.svelte';
	import { Laptop, Moon, Sun } from '@lucide/svelte';
	import {
		DARK_STYLES,
		THEME_MODES,
		appearance,
		darkStyle,
		themeMode,
		type DarkStyle,
		type ThemeMode
	} from '$lib/theme';
	import { keyHiveApiAllowBackups, keyHiveApiList } from '$lib/magiTransactions/dhive';
	import {
		DEFAULT_GQL_URL,
		DEFAULT_MAGI_INDEXER_URL,
		keyMagiIndexer,
		keyVscGql
	} from '../../../client';
	import {
		NETWORK_IDS,
		PRESETS,
		applyCustomNetwork,
		applyNetworkPreset,
		currentNetworkChoice,
		readNetworkSettings,
		type NetworkChoice,
		type NetworkSettings
	} from '$lib/network/presets';
	import { MODE_KEY, autoSelectedNodeUrl, isManualMode } from '$lib/nodeSelection/select';
	import { nodesFor, type Category } from '$lib/nodeSelection/env';

	// ─── Appearance ─────────────────────────────────────────────────────────
	// Applies on click: nothing downstream was built from it, so there is
	// nothing to reload and a theme you have to Save is a theme you cannot try.
	const MODE_ICON = { system: Laptop, light: Sun, dark: Moon };
	const themeItems: SegmentedItem[] = THEME_MODES.map((m) => ({
		value: m.value,
		label: m.label,
		hint: m.hint,
		icon: MODE_ICON[m.value]
	}));
	const styleItems: SegmentedItem[] = DARK_STYLES.map((s) => ({
		value: s.value,
		label: s.label,
		hint: s.hint
	}));

	// ─── Network ────────────────────────────────────────────────────────────
	const stored: NetworkSettings = browser
		? readNetworkSettings(localStorage)
		: { networkId: 'vsc-mainnet', hiveChainId: '', hiveAsset: 'HIVE', hbdAsset: 'HBD' };

	/** The network in STORAGE, which is the one the page was loaded against. */
	const currentStoredNetwork = stored.networkId === 'vsc-testnet' ? 'vsc-testnet' : 'vsc-mainnet';

	let choice = $state<NetworkChoice>(browser ? currentNetworkChoice(stored) : 'vsc-mainnet');
	/** The hand-edited fields, shown only for Custom. Seeded from what is
	 *  stored so switching to Custom starts from where you are. */
	let custom = $state<NetworkSettings>({ ...stored });

	const networkItems: SegmentedItem[] = [
		...NETWORK_IDS.map((id) => ({
			value: id,
			label: PRESETS[id].label,
			hint: PRESETS[id].blurb
		})),
		{ value: 'custom', label: 'Custom', hint: 'Set the chain ID and tickers by hand' }
	];

	/** What the save below will leave in place, whichever branch runs. */
	const effective = $derived<NetworkSettings>(
		choice === 'custom'
			? custom
			: {
					networkId: PRESETS[choice].id,
					hiveChainId: PRESETS[choice].hiveChainId,
					hiveAsset: PRESETS[choice].hiveAsset,
					hbdAsset: PRESETS[choice].hbdAsset
				}
	);
	const leavingMainnet = $derived(effective.networkId !== 'vsc-mainnet');
	/**
	 * Is this save MOVING networks? If so the overrides below are off limits:
	 * they are URLs on the network being left, and re-applying one after
	 * `applyNetworkPreset` has cleared it would point the new network straight
	 * back at the old one's servers — the half-switched state again, this time
	 * built by the save itself.
	 */
	const networkChanging = $derived(effective.networkId !== currentStoredNetwork);

	// ─── Connections ────────────────────────────────────────────────────────
	type Conn = {
		cat: Category;
		id: string;
		label: string;
		hint: string;
		fallback: string;
	};
	const CONNECTIONS: Conn[] = [
		{
			cat: 'vsc',
			id: 'pref-vsc-node',
			label: 'Magi node',
			hint: 'The Magi node every query and broadcast goes to. Leave it on automatic unless you are running your own.',
			fallback: DEFAULT_GQL_URL
		},
		{
			cat: 'indexer',
			id: 'pref-indexer',
			label: 'Magi indexer',
			hint: 'Where history and pool figures come from — a Hasura endpoint over indexed Magi data.',
			fallback: DEFAULT_MAGI_INDEXER_URL
		},
		{
			cat: 'hive',
			id: 'pref-hive-api',
			label: 'Hive API',
			hint: 'The Hive node used for L1 reads and broadcasts. On testnet this is a Hive testnet node, not api.hive.blog.',
			fallback: ''
		}
	];
	const MANUAL_KEY: Record<Category, string> = {
		vsc: keyVscGql,
		indexer: keyMagiIndexer,
		hive: keyHiveApiList
	};

	/** Per-category: is the override on, and what URL is in the box. */
	let manual = $state<Record<Category, boolean>>({
		vsc: browser && isManualMode('vsc'),
		indexer: browser && isManualMode('indexer'),
		hive: browser && isManualMode('hive')
	});
	let urls = $state<Record<Category, string>>({
		vsc: (browser && localStorage.getItem(keyVscGql)) || DEFAULT_GQL_URL,
		indexer: (browser && localStorage.getItem(keyMagiIndexer)) || DEFAULT_MAGI_INDEXER_URL,
		hive: (browser && localStorage.getItem(keyHiveApiList)) || ''
	});
	let allowBackups = $state(
		browser ? localStorage.getItem(keyHiveApiAllowBackups) !== 'false' : true
	);

	/**
	 * The automatic pick, for the network the page currently SHOWS — not the
	 * one in storage. Picking Testnet above and still reading "api.okinoko.io"
	 * here is the half-switched state this page exists to make impossible to
	 * reach by accident.
	 */
	function autoNote(cat: Category): string {
		if (!browser) return '';
		const net = effective.networkId === 'vsc-testnet' ? 'vsc-testnet' : 'vsc-mainnet';
		return net === currentStoredNetwork ? autoSelectedNodeUrl(cat) : nodesFor(cat, net)[0];
	}

	let error = $state('');
	let saving = $state(false);

	function save(e: SubmitEvent) {
		e.preventDefault();
		error = '';
		// Validate before writing anything: a half-applied save is the bug
		// this page is being rebuilt to remove.
		for (const conn of CONNECTIONS) {
			if (networkChanging || !manual[conn.cat]) continue;
			const raw = urls[conn.cat].trim();
			if (!raw || !URL.parse(raw)) {
				error = `The ${conn.label} URL is not a valid address.`;
				return;
			}
		}
		if (choice === 'custom' && !custom.networkId.trim()) {
			error = 'A custom network needs a Magi network ID.';
			return;
		}
		saving = true;

		// Network first: a preset resets the node overrides, so the per-service
		// choices below are written afterwards and win.
		if (choice === 'custom') {
			applyCustomNetwork(localStorage, custom);
		} else {
			applyNetworkPreset(localStorage, PRESETS[choice]);
		}

		// Skipped entirely on a network change: the preset above has already
		// put all three back to automatic, which is the only correct answer
		// for a network whose servers this page has never been shown.
		for (const conn of networkChanging ? [] : CONNECTIONS) {
			const key = MANUAL_KEY[conn.cat];
			if (manual[conn.cat]) {
				const url = URL.parse(urls[conn.cat].trim())!;
				// The indexer is stored as a base: strip a pasted /v1/graphql,
				// which the proxy appends itself.
				const value =
					conn.cat === 'indexer'
						? url
								.toString()
								.replace(/\/+v1\/graphql\/?$/, '')
								.replace(/\/+$/, '')
						: url.origin;
				localStorage.setItem(key, value);
				localStorage.setItem(MODE_KEY[conn.cat], 'manual');
			} else {
				localStorage.removeItem(key);
				localStorage.setItem(MODE_KEY[conn.cat], 'auto');
			}
		}
		localStorage.setItem(keyHiveApiAllowBackups, String(allowBackups));

		// Everything above is read at module load by the Houdini client and by
		// dhive, so the page has to come back for any of it to take effect.
		void invalidateAll().then(() => location.reload());
	}
</script>

<svelte:head>
	<title>App Preferences</title>
</svelte:head>

<div class="prefs">
	<PageHeader
		titleAs="h1"
		spacing="page"
		title="App Preferences"
		subtitle="How Altera looks, which network it is on, and which servers it talks to."
	/>

	<Card title="Appearance">
		<p class="card-lede">Applies straight away.</p>
		<Segmented
			items={themeItems}
			bind:value={() => $themeMode, (v) => themeMode.set(v as ThemeMode)}
			ariaLabel="Theme"
		/>
		<!-- Only while dark is what you actually get: offering a dark style
		     under a light theme is a control with nothing to change. -->
		{#if $appearance === 'dark'}
			<div class="sub">
				<LabelHint
					text="Dark style"
					hint="Glass is the frosted look over the background mesh. Flat is opaque, with no blur — lighter on an older machine."
				/>
				<Segmented
					items={styleItems}
					bind:value={() => $darkStyle, (v) => darkStyle.set(v as DarkStyle)}
					ariaLabel="Dark style"
				/>
			</div>
		{/if}
	</Card>

	<form onsubmit={save}>
		<Card title="Network">
			<p class="card-lede">Which chain Altera reads, signs and broadcasts on.</p>
			<Segmented items={networkItems} bind:value={choice} ariaLabel="Network" />

			{#if leavingMainnet}
				<div class="stack">
					<Notice
						tone="warn"
						title="Not the real network"
						hint="Testnet accounts, balances and contracts are separate from mainnet. Your mainnet funds are untouched and invisible here, and a Hive testnet account is needed to sign — a mainnet key will not work."
					>
						Balances and transactions here are not real money.
					</Notice>
				</div>
			{/if}

			{#if choice === 'custom'}
				<div class="fields">
					<div class="field">
						<LabelHint
							forId="pref-network-id"
							text="Magi network ID"
							hint="⚠ Which Magi network your transactions are posted to. vsc-mainnet or vsc-testnet unless you run your own."
						/>
						<input id="pref-network-id" type="text" bind:value={custom.networkId} />
					</div>
					<div class="field">
						<LabelHint
							forId="pref-hive-chain"
							text="Hive chain ID"
							hint="⚠ The Hive L1 chain signatures are made for. Leave empty for Hive mainnet; a wrong value here is rejected as a missing authority."
						/>
						<input id="pref-hive-chain" type="text" bind:value={custom.hiveChainId} />
					</div>
					<div class="field">
						<LabelHint
							forId="pref-hive-asset"
							text="HIVE ticker"
							hint="What HIVE is called on the chain you are on — TESTS on the Hive testnet. Used on the transactions list and in the Hive transfer a deposit signs, which the chain rejects under the wrong name."
						/>
						<input id="pref-hive-asset" type="text" bind:value={custom.hiveAsset} />
					</div>
					<div class="field">
						<LabelHint
							forId="pref-hbd-asset"
							text="HBD ticker"
							hint="What HBD is called on the chain you are on — TBD on the Hive testnet. Used on the transactions list and in the Hive transfer a deposit signs, which the chain rejects under the wrong name."
						/>
						<input id="pref-hbd-asset" type="text" bind:value={custom.hbdAsset} />
					</div>
				</div>
			{/if}

			<!-- The whole set, always, whichever branch is active: these four
			     values only make sense together, and seeing them is how you
			     catch a mismatch before it becomes a failed broadcast. -->
			<dl class="summary">
				<div>
					<dt>Magi network</dt>
					<dd>{effective.networkId}</dd>
				</div>
				<div>
					<dt>Hive chain</dt>
					<dd>{effective.hiveChainId || 'mainnet (default)'}</dd>
				</div>
				<div>
					<dt>Tickers</dt>
					<dd>{effective.hiveAsset} · {effective.hbdAsset}</dd>
				</div>
			</dl>
		</Card>

		<Card title="Connections">
			<p class="card-lede">
				Automatic picks the fastest server Altera knows for the network above. Override one only if
				you are running your own.
			</p>
			{#if networkChanging}
				<Notice tone="info">
					Saving moves you to {effective.networkId}, so all three go back to automatic — the servers
					below are that network's.
				</Notice>
			{/if}

			{#each CONNECTIONS as conn (conn.cat)}
				<div class="conn">
					<LabelHint forId={conn.id} text={conn.label} hint={conn.hint} />
					<label class="row">
						<input type="checkbox" bind:checked={manual[conn.cat]} disabled={networkChanging} />
						<span>Use my own server</span>
					</label>
					{#if manual[conn.cat] && !networkChanging}
						<div class="url-row">
							<input id={conn.id} type="url" bind:value={urls[conn.cat]} />
							{#if conn.fallback}
								<PillButton
									styleType="outline"
									type="button"
									onclick={() => (urls[conn.cat] = conn.fallback)}>Reset</PillButton
								>
							{/if}
						</div>
					{:else}
						<span class="auto-note">Automatic: {autoNote(conn.cat)}</span>
					{/if}
					{#if conn.cat === 'hive'}
						<label class="row">
							<input type="checkbox" bind:checked={allowBackups} />
							<span>Fall back to the other Hive nodes if this one fails</span>
						</label>
					{/if}
				</div>
			{/each}
		</Card>

		{#if error}
			<Notice tone="error">{error}</Notice>
		{/if}

		<div class="save">
			<PillButton styleType="invert" theme="primary" type="submit" onclick={() => {}}>
				{saving ? 'Reloading…' : 'Save and reload'}
			</PillButton>
			<span class="save-note">Network and connection changes need a reload to take effect.</span>
		</div>
	</form>
</div>

<style lang="scss">
	.prefs {
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.card-lede {
		margin: 0 0 12px;
		color: var(--dash-text-secondary);
		font-size: 0.88rem;
	}
	.sub {
		margin-top: 16px;
	}
	.stack {
		margin-top: 12px;
	}
	.fields {
		display: flex;
		flex-direction: column;
		gap: 12px;
		margin-top: 16px;
	}
	.field input,
	.url-row input {
		box-sizing: border-box;
		width: 100%;
	}
	.summary {
		margin: 16px 0 0;
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 12px;
		border-radius: 10px;
		background: var(--alt-field-2, rgba(0, 0, 0, 0.18));
		font-size: 0.85rem;
	}
	.summary div {
		display: flex;
		gap: 10px;
		align-items: baseline;
	}
	.summary dt {
		flex: 0 0 8.5rem;
		color: var(--dash-text-secondary);
	}
	.summary dd {
		margin: 0;
		min-width: 0;
		font-family: 'Noto Sans Mono Variable', monospace;
		word-break: break-all;
	}
	.conn {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 14px 0;
		border-top: 1px solid var(--alt-field-border, rgba(255, 255, 255, 0.06));
	}
	.conn:first-of-type {
		border-top: none;
		padding-top: 0;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		color: var(--dash-text-secondary);
		font-size: 0.88rem;
		cursor: pointer;
	}
	.url-row {
		display: flex;
		gap: 8px;
		align-items: center;
	}
	.auto-note {
		font-size: 0.78rem;
		color: var(--dash-text-secondary);
		opacity: 0.8;
		word-break: break-all;
	}
	.save {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
	}
	.save-note {
		font-size: 0.78rem;
		color: var(--dash-text-secondary);
	}
	input[type='checkbox'] {
		width: 1rem;
		height: 1rem;
		accent-color: var(--alt-accent, #6f6af8);
		cursor: pointer;
	}
	/* `ui/LabelHint` brings its own layout; this only restores the face the
	   rest of the page uses. */
	.prefs :global(label.alt-label) {
		margin-bottom: 0;
		color: var(--alt-tx, var(--dash-text-primary));
		font-family: 'Nunito Sans', sans-serif;
		font-size: 1rem;
	}
</style>
