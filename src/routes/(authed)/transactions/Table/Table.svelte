<script lang="ts">
	import { evmBridgeOpAsTransfer } from '../evmBridgeOp';
	import { customTokenOpAsTransfer } from '../customTokenOp';
	import { loadTokenContracts } from '$lib/tokens/assetCoin.svelte';
	import { BTC_MAPPING_CONTRACT_ID } from '$lib/constants';
	import Tr from './tr/Tr.svelte';
	import { onMount, type Snippet } from 'svelte';
	import {
		allTransactionsStore,
		magiTxsStore,
		fetchTxs,
		waitForExtend,
		fetchBtcDeposits,
		fetchEvmDeposits,
		fetchTokenTransfers,
		fetchLedgerTxs,
		txItemKey,
		useStoresFor,
		type TxListItem,
		type TransactionOpType
	} from '$lib/stores/txStores';
	import { refreshCrosschainRows, scanForDeposits } from '$lib/stores/crosschainStore';
	import { refreshEthPayouts } from '$lib/stores/ethPayoutStore';
	import { outboundTargetsFrom } from '../outboundPayouts';
	import { _reownAuthStore as reownAuthStore, authStore } from '$lib/auth/store';
	import { goto } from '$app/navigation';
	import SidePopup from '$lib/components/SidePopup.svelte';
	import ContractTr from './tr/ContractTr.svelte';
	import BtcMappingTr from './tr/BtcMappingTr.svelte';
	import BtcDepositTr from './tr/BtcDepositTr.svelte';
	import EvmDepositTr from './tr/EvmDepositTr.svelte';
	import CrosschainTr from './tr/CrosschainTr.svelte';
	import {
		EMPTY_FILTERS,
		applyClientFilters,
		isFiltering,
		sortTxItems,
		toServerFilterVars,
		type TxFilters,
		type TxSortColumn,
		type TxSortDirection
	} from '../filters';
	import { getCryptoPrices } from '$lib/sendswap/v4v/api-types/cryptoprices';
	import { ChevronDown, ChevronUp } from '@lucide/svelte';

	let {
		did,
		allowPopup = true,
		initialOpen,
		limit: limitProp,
		size = 'full',
		filters = EMPTY_FILTERS
	}: {
		did: string;
		allowPopup?: boolean;
		initialOpen?: [string, number];
		limit?: number;
		size?: 'small' | 'full';
		/** Optional filter state from the transactions page's FilterBar.
		 *  Client-side filters apply to the displayed list; the byType /
		 *  byLedgerToFrom subset also goes into the GraphQL fetches so
		 *  pagination returns mostly-matching rows. */
		filters?: TxFilters;
	} = $props();
	let loading = $state(true);
	let lastLength = $state(0);
	let currStoreLen = $derived($allTransactionsStore.length);
	let hitBottom = $derived(lastLength === currStoreLen);

	// Server-expressible subset of the active filters, threaded into every
	// fetchTxs call so paginated pages stay relevant under filtering.
	const serverVars = $derived(toServerFilterVars(filters));

	// ── Sorting (full page only — the dashboard embed keeps feed order) ──
	// Client-side over the loaded rows, mirroring the pools table's
	// header-click pattern. Date desc is the feed's natural order, so that
	// default applies zero re-ordering.
	let sortCol = $state<TxSortColumn>('date');
	let sortDir = $state<TxSortDirection>('desc');
	let usdPrices = $state({ hive: 0, hbd: 0, btc: 0 });
	$effect(() => {
		// One-shot price fetch for amount sorting (same source the rows use).
		getCryptoPrices()
			.then((p) => {
				usdPrices = {
					hive: p.hive?.usd ?? 0,
					hbd: p.hive_dollar?.usd ?? 0,
					btc: p.bitcoin?.usd ?? 0
				};
			})
			.catch(() => {
				/* amount sort degrades to 0s; date sort unaffected */
			});
	});
	function toggleSort(col: TxSortColumn) {
		if (sortCol === col) {
			sortDir = sortDir === 'desc' ? 'asc' : 'desc';
		} else {
			sortCol = col;
			sortDir = 'desc';
		}
	}

	const displayTxs = $derived.by(() => {
		const filtered = applyClientFilters($allTransactionsStore ?? [], filters);
		// Skip the sort pass entirely in the default feed order.
		const sorted =
			sortCol === 'date' && sortDir === 'desc'
				? filtered
				: sortTxItems(filtered, sortCol, sortDir, usdPrices);
		return (limitProp != null ? sorted.slice(0, limitProp) : sorted) as TxListItem[];
	});

	// When the server-side filter subset changes, the loaded store contains
	// rows fetched under DIFFERENT query filters — reset and refetch so
	// offset-based pagination math stays coherent. Client-only filter
	// changes (token/amount/time) don't need this; they just re-filter the
	// already-loaded rows. Initialized lazily on the first effect run (no
	// fetch) so mount-time loading stays owned by onMount.
	let lastServerVarsKey: string | null = null;
	$effect(() => {
		const key = JSON.stringify(serverVars);
		if (lastServerVarsKey === null) {
			lastServerVarsKey = key;
			return;
		}
		if (key === lastServerVarsKey) return;
		lastServerVarsKey = key;
		lastLength = 0;
		fetchTxs(did, 'set', (val) => (loading = val), limitProp ?? 20, serverVars);
		fetchLedgerTxs(did, 'set', limitProp ?? 20);
	});

	// Thin-results top-up: when client-side filters hide most of the loaded
	// rows, auto-extend until the visible list has enough to fill the
	// screen or the server runs out (hitBottom). The `loading` guard keeps
	// fetches sequential; hitBottom stops the loop when a fetch adds
	// nothing new.
	const FILTER_TOPUP_TARGET = 8;
	$effect(() => {
		if (limitProp != null) return; // only the full page auto-extends
		if (!isFiltering(filters)) return;
		if (loading || hitBottom) return;
		if (displayTxs.length >= FILTER_TOPUP_TARGET) return;
		if (($allTransactionsStore ?? []).length === 0) return; // initial load owns this
		lastLength = currStoreLen;
		fetchTxs(did, 'extend', (val) => (loading = val), 12, serverVars);
		fetchLedgerTxs(did, 'extend', 12);
	});

	// Routing: determine which TR component to render for a VSC op.
	type OpTrType = 'regular' | 'btc-vsc' | 'contract';
	function getOpTrType(op: TransactionOpType): OpTrType | null {
		const { data } = op;
		if (new Set(['from', 'to', 'asset', 'amount']).isSubsetOf(new Set(Object.keys(data)))) {
			return 'regular';
		}
		if (op.type === 'call_contract' || op.type === 'call') {
			const action: string = op.data?.action || '';
			if (action === 'increaseAllowance') return null;
			// `transfer` / `transferFrom` / `unmap` are named by EVERY contract
			// that moves an asset, so the action alone cannot say which one ran.
			// Routing on the name sent a STARPRO transfer to the BTC row, which
			// read its amount as satoshis and priced it as Bitcoin. Only the BTC
			// mapping contract's own calls belong there; a token contract's are
			// turned into transfers above, and anything else is a contract call.
			if (
				op.data?.contract_id === BTC_MAPPING_CONTRACT_ID &&
				(action === 'unmap' || action === 'transfer' || action === 'transferFrom')
			) {
				return 'btc-vsc';
			}
			return 'contract';
		}
		return null;
	}

	/**
	 * The Ethereum address signed in, or connected beside a Hive login — the
	 * one whose own deposits can be found by scanning the bridge's logs.
	 */
	const evmWallet = $derived.by(() => {
		for (const auth of [$authStore, $reownAuthStore]) {
			const value = auth?.value;
			if (value?.did?.startsWith('did:pkh:eip155:') && value.address) return value.address;
		}
		return null;
	});

	function updateAll() {
		fetchTxs(did, 'update', (val) => (loading = val), 12, serverVars);
		fetchBtcDeposits(did, 'update');
		fetchEvmDeposits(did, 'update');
		fetchTokenTransfers(did, 'update');
		fetchLedgerTxs(did, 'update');
		// Deposits paid from Ethereum. Deliberately NOT one more request a tick:
		// a row that is final is never fetched again, a row that is not is
		// refreshed at most every 20s, and the Ethereum log SCAN throttles itself
		// to one run every 5 minutes (crosschainStore.ts). With nothing in
		// flight this costs nothing at all.
		refreshCrosschainRows(did, evmWallet);
		scanForDeposits(did, evmWallet);
		// And the other direction: a swap or withdrawal that has left Magi but
		// not yet been paid out of the bridge's Ethereum vault. Costs nothing
		// when the account has none waiting (ethPayoutStore.ts).
		refreshEthPayouts(outboundTargetsFrom($allTransactionsStore));
	}

	let skeletonRowCount = $state(8);
	onMount(() => {
		// Which contracts are tokens, so a token transfer can be read as one
		// rather than as a call. Shared, cached, and never throws.
		loadTokenContracts();
		const fetchLimit = limitProp ?? 20;
		// The shared stores may hold another account's rows (the transactions
		// page can show any account); empty them first so the length check
		// below doesn't mistake those for this account's.
		useStoresFor(did);
		// A deposit in flight should be on screen before the first poll: the
		// local store knows about it already, and the scan fills in what this
		// browser did not send.
		refreshCrosschainRows(did, evmWallet);
		scanForDeposits(did, evmWallet, { force: true });
		refreshEthPayouts(outboundTargetsFrom($allTransactionsStore), { force: true });
		if (!initialOpen && $allTransactionsStore.length < fetchLimit) {
			fetchTxs(did, 'set', (val) => (loading = val), fetchLimit, serverVars);
			fetchBtcDeposits(did, 'set', fetchLimit);
			fetchEvmDeposits(did, 'set', fetchLimit);
			fetchTokenTransfers(did, 'set', fetchLimit);
			fetchLedgerTxs(did, 'set', fetchLimit);
		}
		const rootStyle = getComputedStyle(document.documentElement);
		const remValue = parseFloat(rootStyle.fontSize);

		const calculateRows = () => {
			const tableElement = document.getElementById('transactions-tbody');
			if (tableElement) {
				const rowHeight = remValue * 4.5;
				const viewportHeight = window.innerHeight;
				const tableTop = tableElement.getBoundingClientRect().top;
				const remainingHeight = viewportHeight - tableTop;
				skeletonRowCount = Math.max(5, Math.floor(remainingHeight / rowHeight));
			}
		};

		calculateRows();
		window.addEventListener('resize', calculateRows);

		return () => window.removeEventListener('resize', calculateRows);
	});

	// Deep-link auto-open (?tx=&index=), used by the notification bell and by
	// openTxsPage below. Assumes `did` doesn't change, and is not reactive to it.
	//
	// `hasFoundAutoOpenTx` terminates the paging loop; it is reset per request
	// rather than latched for the component's lifetime. Navigating from one
	// deep link to another does NOT remount this component, so a one-shot flag
	// left every link after the first doing nothing at all.
	let hasFoundAutoOpenTx = false;
	/** True while a request is paging, so a second one can't stack a second
	 *  loop on top of it. */
	let autoOpenInFlight = false;
	async function loadUntilTxFound(targetTxId: string) {
		if (!targetTxId || autoOpenInFlight) return;
		autoOpenInFlight = true;
		hasFoundAutoOpenTx = false;
		try {
			await pageUntilTxFound(targetTxId);
		} finally {
			autoOpenInFlight = false;
		}
	}

	async function pageUntilTxFound(targetTxId: string) {
		while (!hasFoundAutoOpenTx) {
			// Check if the transaction is already in the current store
			const currentTxs = $magiTxsStore;
			const foundTx = currentTxs.find((tx) => tx.id === targetTxId);

			let lastOffset = currStoreLen;

			if (foundTx) {
				hasFoundAutoOpenTx = true;
				// Scroll to the transaction after a brief delay to ensure DOM is updated
				setTimeout(() => {
					const txElement = document.querySelector(`[data-tx-id="${targetTxId}"]`);
					if (txElement) {
						txElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
						// The row handler toggles, so clicking a row whose detail is
						// already showing would close it. Only click to open.
						if (txElement instanceof HTMLElement && openOp?.[0] !== targetTxId) {
							txElement.click();
						}
					}
				}, 100);
				break;
			}

			loading = true;
			try {
				const success = await waitForExtend(did);
				if (!success) break;
			} catch (error) {
				if (error instanceof Error && error.name !== 'AbortError') {
					console.error(error);
				}
				break;
			}
			if (currStoreLen === lastOffset) {
				break;
			}
		}
	}
	$effect(() => {
		if (initialOpen) {
			loadUntilTxFound(initialOpen[0]);
		}
	});
	/**
	 * One tick is FIVE requests — the node, the ledger (two round trips), and
	 * the BTC, EVM and token indexers — so this interval is the whole page's
	 * request budget. Poll fast only while something can still change on its
	 * own, which means an unconfirmed transaction; otherwise a wallet whose
	 * history is settled asked the node 150 times a minute to be told nothing.
	 * A hidden tab asks for nothing at all, and catches up when it comes back.
	 */
	const POLL_PENDING_MS = 2000;
	const POLL_IDLE_MS = 15000;
	const anyPending = $derived(
		$allTransactionsStore.some(
			(item) => item.kind === 'vsc' && item.tx.status !== 'CONFIRMED' && item.tx.status !== 'FAILED'
		)
	);
	$effect(() => {
		const intervalId = setInterval(
			() => {
				if (!document.hidden) updateAll();
			},
			anyPending ? POLL_PENDING_MS : POLL_IDLE_MS
		);
		const onVisible = () => {
			if (!document.hidden) updateAll();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			clearInterval(intervalId);
			document.removeEventListener('visibilitychange', onVisible);
		};
	});
	let openOp: [string, number] | null = $state(null);
	let openSnippet: (() => ReturnType<Snippet>) | undefined = $state();
	let popopOpen = $state(false);
	function toggleDetails(op: [string, number], content: () => ReturnType<Snippet>) {
		if (!allowPopup) {
			openTxsPage(op);
			return;
		}
		if (openOp && openOp[0] === op[0] && openOp[1] === op[1]) {
			openOp = null;
			openSnippet = undefined;
			popopOpen = false;
		} else {
			openOp = op;
			openSnippet = content;
			popopOpen = true;
		}
	}
	function openTxsPage(op: [string, number]) {
		const openTxParams = new URLSearchParams();
		openTxParams.set('tx', op[0]);
		openTxParams.set('index', op[1].toString());
		goto(`/transactions?${openTxParams.toString()}`);
	}
</script>

<div class={['card', { small: size === 'small' }]}>
	<div class="table-scroll">
		<div class="header-row">
			<button
				class="h h-date sortable"
				class:sorted={sortCol === 'date'}
				onclick={() => toggleSort('date')}
			>
				Date
				{#if sortCol === 'date'}
					{#if sortDir === 'desc'}<ChevronDown size={13} />{:else}<ChevronUp size={13} />{/if}
				{/if}
			</button>
			<div class="h h-party">From</div>
			<div class="h h-party">To</div>
			<div class="h h-status">Status</div>
			<button
				class="h h-amount sortable"
				class:sorted={sortCol === 'amount'}
				onclick={() => toggleSort('amount')}
			>
				Amount
				{#if sortCol === 'amount'}
					{#if sortDir === 'desc'}<ChevronDown size={13} />{:else}<ChevronUp size={13} />{/if}
				{/if}
			</button>
			<div class="h h-type">Type</div>
		</div>
		<div
			class="body-scroll"
			class:no-scroll={!displayTxs?.length && !loading}
			onscroll={(e) => {
				if (limitProp != null) return;
				const me = e.currentTarget;
				if (me.scrollHeight - me.scrollTop - me.clientHeight <= 1 && !hitBottom && !loading) {
					lastLength = currStoreLen;
					fetchTxs(did, 'extend', (val) => (loading = val), 12, serverVars);
					fetchBtcDeposits(did, 'extend', 12);
					fetchEvmDeposits(did, 'extend', 12);
					fetchTokenTransfers(did, 'extend', 12);
					fetchLedgerTxs(did, 'extend', 12);
				}
			}}
		>
			<table>
				<tbody
					id="transactions-tbody"
					class={!displayTxs?.length && !loading ? 'no-transactions-container' : ''}
				>
					{#if displayTxs && displayTxs.length > 0}
						<!-- {#each $allTransactionsStore as tx (tx.id)}
					{@const { ops, id } = tx}
					{#each ops!.sort((a, b) => {
						// put deposits below other ops in their transaction
						return (a?.type === 'deposit' ? 1 : 0) - (b?.type === 'deposit' ? 1 : 0);
					}) as op}
						{#if op}
							{@const { data } = op}
							{#if new Set( ['from', 'to', 'asset', 'amount'] ).isSubsetOf(new Set(Object.keys(data)))}
								<Tr {tx} {op} onRowClick={allowPopup ? toggleDetails : openTxsPage} />
							{/if}
						{/if}
					{/each}
				{/each} -->
						{#each displayTxs as item (txItemKey(item))}
							{#if item.kind === 'btc-deposit'}
								<BtcDepositTr event={item.event} onRowClick={toggleDetails} />
							{:else if item.kind === 'evm-deposit'}
								<EvmDepositTr event={item.event} onRowClick={toggleDetails} />
							{:else if item.kind === 'crosschain'}
								<CrosschainTr row={item.row} onRowClick={toggleDetails} />
							{:else}
								{@const tx = item.tx}
								{@const { ops } = tx}
								<!--
								Always iterate the full `ops` array so every
								operation in a transaction renders as its own
								row. Previously contract transactions collapsed
								to a single ledger-derived row, which hid
								companion ops like `increaseAllowance` that
								happen alongside `execute`.

								Sort order: op index descending (higher op
								numbers on top, so op 1 renders above op 0),
								with a deposit-last override retained inside
								each op-index group.
							-->
								{#each [...(ops ?? [])].sort((a, b) => {
									const depDiff = (a?.type === 'deposit' ? 1 : 0) - (b?.type === 'deposit' ? 1 : 0);
									if (depDiff !== 0) return depDiff;
									return (b?.index ?? 0) - (a?.index ?? 0);
								}) as op, i (`${tx.id}-${op?.index ?? i}`)}
									{#if op}
										<!-- A contract that moves an asset — the EVM bridge, a
										     magi_token — calls its op `transfer`, so it reads as the
										     transfer it is rather than as a call. -->
										{@const asTransfer =
											evmBridgeOpAsTransfer(op, tx.required_auths?.[0]) ??
											customTokenOpAsTransfer(op, tx.required_auths?.[0])}
										{@const trType = asTransfer ? 'regular' : getOpTrType(op)}
										{#if trType === 'regular'}
											<Tr {tx} op={asTransfer ?? op} viewDid={did} onRowClick={toggleDetails} />
										{:else if trType === 'btc-vsc'}
											<BtcMappingTr {tx} {op} viewDid={did} onRowClick={toggleDetails} />
										{:else if trType === 'contract'}
											<ContractTr {tx} {op} viewDid={did} onRowClick={toggleDetails} />
										{/if}
									{/if}
								{/each}
							{/if}
						{/each}
					{:else if !loading}
						{#each Array(skeletonRowCount - 1) as _, i}
							<tr class="skeleton-row blurred-skeleton">
								<td><div class="skeleton-cell date"></div></td>
								<td><div class="skeleton-cell to-from"></div></td>
								<td><div class="skeleton-cell to-from"></div></td>
								<td><div class="skeleton-cell status"></div></td>
								<td><div class="skeleton-cell amount"></div></td>
								<td><div class="skeleton-cell type"></div></td>
							</tr>
						{/each}
					{/if}
					{#if loading}
						{#each Array(skeletonRowCount) as _, i}
							<tr class="skeleton-row">
								<td><div class="skeleton-cell date"></div></td>
								<td><div class="skeleton-cell to-from"></div></td>
								<td><div class="skeleton-cell to-from"></div></td>
								<td><div class="skeleton-cell status"></div></td>
								<td><div class="skeleton-cell amount"></div></td>
								<td><div class="skeleton-cell type"></div></td>
							</tr>
						{/each}
					{/if}
				</tbody>
			</table>
			{#if !displayTxs?.length && !loading}
				<div class={['no-transactions-overlay', { short: skeletonRowCount <= 5 }]}>
					<div class="no-transactions-message">No transactions found</div>
				</div>
			{/if}
		</div>
	</div>
</div>

<SidePopup
	toggle={() => {
		openOp = null;
		openSnippet = undefined;
		popopOpen = false;
	}}
	content={openSnippet}
	open={popopOpen}
	defaultOpen={false}
/>

<style lang="scss">
	.card {
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		width: 100%;
		flex-grow: 1;
		min-height: 0;
		/* Never grow past the viewport: with zero (or few) transactions the
		   blurred skeleton rows used to stretch the card well beyond the
		   screen. 12rem ≈ topbar + page title + filter chips row; rows
		   beyond the cap scroll inside .body-scroll as before. The small
		   dashboard variant opts out below. */
		max-height: calc(100vh - 12rem);
		position: relative;
		background: var(--dash-card-bg);
		border: 1px solid var(--dash-card-border);
		border-radius: 27px;
		box-shadow: var(--dash-card-shadow);
		padding: 1rem;
		font-family: 'Nunito Sans', sans-serif;
		/* overflow: clip preserves the border-radius visual clipping without
		   blocking the child .table-scroll from showing its horizontal scrollbar. */
		overflow: hidden; /* fallback for older browsers */
		overflow: clip;
	}
	.table-scroll {
		display: grid;
		grid-template-columns:
			minmax(5rem, 1fr)
			minmax(7rem, 1fr)
			minmax(7rem, 1fr)
			minmax(8rem, 1fr)
			minmax(min-content, 1fr)
			minmax(min-content, 1fr);
		grid-template-rows: auto minmax(0, 1fr);
		flex: 1;
		min-height: 0;
		overflow-x: auto;
	}
	.header-row {
		display: contents;
	}
	.h {
		grid-row: 1;
		padding: 0.75rem 1rem;
		color: var(--dash-text-muted);
		font-weight: 600;
		font-size: 0.8rem;
		text-align: left;
		border-bottom: 1px solid var(--dash-divider);
	}
	/* Sortable headers are <button>s — reset native styles so they render
	   identically to the plain div headers, plus a light hover + the
	   chevron when active. */
	button.h.sortable {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		background: none;
		border: none;
		border-bottom: 1px solid var(--dash-divider);
		font-family: inherit;
		cursor: pointer;
		transition: color 130ms ease;
	}
	button.h.sortable:hover {
		color: var(--dash-text-primary);
	}
	/* The plain .h-amount header was text-align: center; the button is
	   inline-flex so text-align no longer applies — center via
	   justify-content instead. Date stays left-aligned like before. */
	button.h-amount.sortable {
		justify-content: center;
	}
	button.h.sortable.sorted {
		color: var(--dash-text-primary);
	}
	button.h.sortable :global(svg) {
		flex-shrink: 0;
	}
	.h-party {
		text-align: left;
	}
	.h-status,
	.h-amount,
	.h-type {
		text-align: center;
	}
	.body-scroll {
		grid-row: 2;
		grid-column: 1 / -1;
		display: grid;
		grid-template-columns: subgrid;
		grid-auto-rows: min-content;
		overflow-y: auto;
		overflow-x: hidden;
		min-height: 0;
		position: relative;
	}
	.body-scroll > table,
	.body-scroll > table > :global(tbody) {
		display: contents;
	}
	.body-scroll :global(tr) {
		display: grid;
		grid-column: 1 / -1;
		grid-template-columns: subgrid;
	}
	.skeleton-cell {
		background-color: var(--dash-surface-alt);
		border-radius: 12px;
		height: 3rem;
		margin: 0.75rem 1rem;
		animation: pulse 2s ease-in-out infinite;
	}
	.body-scroll :global(td) {
		display: flex;
		align-items: center;
		padding: 0.75rem 1rem;
		font-size: 0.85rem;
		border-bottom: 1px solid var(--dash-divider);
		color: var(--dash-text-primary);
	}
	.body-scroll :global(tr:last-child td) {
		border-bottom: none;
	}
	.body-scroll :global(.to-from) {
		padding: 0.75rem 0;
	}

	.blurred-skeleton {
		filter: blur(2px);
		opacity: 0.3;
	}

	tbody.no-transactions-container {
		position: relative;
	}

	/* Empty state: the blurred skeleton rows are decoration, not content —
	   scrolling them makes no sense (you'd be scrolling "no transactions").
	   The class is toggled off again as soon as real rows or the loading
	   skeleton render. */
	.body-scroll.no-scroll {
		overflow: hidden;
	}

	.no-transactions-overlay {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		background: linear-gradient(to bottom, transparent 10%, var(--dash-bg) 60%);
		pointer-events: none;
		z-index: 1;
	}

	.no-transactions-overlay.short {
		background: linear-gradient(to bottom, transparent 10%, var(--dash-bg) 80%);
		align-items: end;
	}

	.no-transactions-message {
		font-weight: 500;
		padding: 1.5rem;
		color: var(--dash-text-secondary);
	}

	/* Small variant for dashboard embed */
	.card.small {
		padding: 0;
		max-height: none; /* embeds size to their container, not the viewport */
		border: none;
		border-radius: 0;
		box-shadow: none;
		background: transparent;
		font-size: 0.8rem;
		overflow: visible;
	}
	.card.small .h {
		padding: 0.5rem 1rem 0.5rem 1.35rem;
		font-size: 0.75rem;
	}
	.card.small .body-scroll :global(td) {
		padding-top: 0.5rem;
		padding-bottom: 0.5rem;
	}
	.card.small .skeleton-cell {
		height: 2rem;
		margin: 0.5rem 0.75rem;
	}

	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.5;
		}
	}

	@media (max-width: 600px) {
		.table-scroll {
			grid-template-columns:
				minmax(7rem, 1fr)
				minmax(7rem, 1fr)
				minmax(8rem, 1fr)
				minmax(min-content, 1fr)
				minmax(min-content, 1fr);
		}
		.h-date {
			display: none;
		}
		.body-scroll :global(td:first-child) {
			display: none;
		}
	}
</style>
