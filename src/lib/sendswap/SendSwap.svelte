<script lang="ts">
	import { getFromOption, getToOption, Coin, Network } from '$lib/sendswap/utils/sendOptions';
	import { scanForBalance } from '$lib/sendswap/utils/sendUtils';
	import {
		SWAP_PAGE_PREF_KEY,
		loadSwapSelection,
		saveSwapSelection,
		findFromOpt,
		findToOpt,
		findNetwork
	} from '$lib/sendswap/utils/swapPersistence';
	import {
		mainnetSwapDest,
		mainnetSwapSource,
		resolveSourceNetwork
	} from '$lib/sendswap/utils/sendOptions';
	import SwapOptions from './stages/SwapOptions.svelte';
	import Complete from '$lib/sendswap/stages/Complete.svelte';
	import TransferOptions from './stages/TransferOptions.svelte';
	import ReviewTransfer from './stages/ReviewTransfer.svelte';
	import ReviewSwap from './stages/ReviewSwap.svelte';
	import StepsMachine, { type MixedStepsArray } from './StepsMachine.svelte';
	import { SwapTxState, TransferTxState, provideTxState } from './utils/txState.svelte';
	import { onMount, untrack } from 'svelte';
	import { fetchCustomTokens, customTokenCoin } from '$lib/tokens/customTokens';
	import { page } from '$app/state';
	import { coinParamFor } from '$lib/redesign/assetActions';
	import { RECIPIENT_PARAM, recipientParam } from './utils/receiveLink';
	import TransferSidebar from './stages/TransferSidebar.svelte';

	const { txType }: { txType: 'transfer' | 'swap' } = $props();

	// txType is a fixed string set by the parent route and never changes for the
	// lifetime of this component; use untrack to suppress the "captures initial
	// value" warning while still choosing the right state class at mount time.
	const txState = untrack(() => (txType === 'swap' ? new SwapTxState() : new TransferTxState()));
	provideTxState(txState);

	function applyStartDetails() {
		if (txType === 'swap') {
			const stored = loadSwapSelection(SWAP_PAGE_PREF_KEY);
			const fromOpt = findFromOpt(stored?.fromCoin) ?? getFromOption(Coin.btc.value);
			const toOpt = findToOpt(stored?.toCoin) ?? getToOption(Coin.hive.value);
			/**
			 * A stored pair is not re-checked anywhere else, so the impossible
			 * source H1 could create came back on every reload (M7). Resolve it
			 * against what the coin can actually be on.
			 *
			 * With nothing stored the card opens mainnet-to-mainnet (M9) — for a
			 * first-time visitor, BTC on Bitcoin to HIVE on Hive. Both halves of
			 * that default are decidable here, without waiting for the login:
			 * every login can fund a swap from either chain (`canPayFrom`), BTC
			 * because the mapping bot issues an address anyone can pay and Hive
			 * because a Hive account can be connected to sign the deposit. So
			 * nothing has to catch up once the login lands, and nothing moves the
			 * source to Magi behind the user's back — `mustMoveSourceToMagi`
			 * agrees with `canPayFrom` by construction.
			 *
			 * The destination is NOT defaulted here: `SwapOptions` owns it, and
			 * resolves the same mainnet preference against the asset and the
			 * login every time either changes, so it needs no such catch-up.
			 */
			const storedFromNet = findNetwork(stored?.fromNetwork);
			const fromNet = storedFromNet
				? resolveSourceNetwork(fromOpt?.coin.value, storedFromNet.value)
				: mainnetSwapSource(fromOpt?.coin.value);
			const toNet = findNetwork(stored?.toNetwork) ?? mainnetSwapDest(toOpt?.coin.value);
			// /swap page bridges external assets via Lightning even when
			// neither from nor to is on the Lightning network — override the
			// from/to-based derivation. See QuickSwap for the parallel case.
			txState.railOverride = Network.lightning;
			txState.from = fromOpt ? { coin: fromOpt.coin, network: fromNet } : undefined;
			txState.to = toOpt ? { coin: toOpt.coin, network: toNet } : undefined;
		} else {
			// The wallet's Assets rows link here as `/transfer?coin=…`, so the
			// asset the reader clicked is the one that opens. Anything else
			// (no param, an asset transfer cannot send, a hand-edited URL)
			// falls back to the first asset they actually hold.
			const requested = coinParamFor('transfer', page.url.searchParams.get('coin'));
			const balOpt = scanForBalance(
				[Coin.hive, Coin.hbd, Coin.shbd].map((c) => ({ coin: c, network: Network.magi }))
			);
			const coinOpt = getFromOption(requested) ?? getFromOption(balOpt?.coin.value);
			txState.from = coinOpt ? { coin: coinOpt.coin, network: Network.magi } : undefined;
			txState.to = coinOpt ? { coin: coinOpt.coin, network: Network.magi } : undefined;
			/**
			 * And `?to=` names the recipient, which is what the Receive tab's
			 * QR and payment link carry (`receiveLink.ts`). Set here rather
			 * than in a later effect so `ContactSearchBox` has it on its first
			 * run: it copies an externally-set `value` into its own input only
			 * while that input is still empty, and it resolves the value
			 * against the saved contacts, so a payee you have paid before
			 * arrives named rather than as a bare address.
			 *
			 * Validated, not trusted: the link was made by someone else, and a
			 * recipient the field would then refuse reads as our own bug.
			 */
			const recipient = recipientParam(page.url.searchParams.get(RECIPIENT_PARAM));
			if (recipient) txState.toUsername = recipient;
		}
	}

	applyStartDetails();

	/**
	 * Restore a persisted CUSTOM-token selection.
	 *
	 * Only coin values are persisted, and resolving one to a Coin needs token
	 * discovery, which is async — while `applyStartDetails` has to run
	 * synchronously at mount. So a stored custom token resolved to undefined
	 * above and silently fell back to the BTC→HIVE default: pick LASSECASH,
	 * reload, and the page forgot it.
	 *
	 * Natives are restored synchronously as before; this upgrades the
	 * selection afterwards, and only if:
	 *   - the stored coin is a currently swappable custom token (a token that
	 *     has since been de-listed must NOT come back), and
	 *   - that side still holds exactly what mount put there, so a user who
	 *     picked something during the round-trip isn't overridden.
	 */
	onMount(async () => {
		if (txType !== 'swap') return;
		const stored = loadSwapSelection(SWAP_PAGE_PREF_KEY);
		if (!stored?.fromCoin && !stored?.toCoin) return;

		const needsFrom = !!stored.fromCoin && !findFromOpt(stored.fromCoin);
		const needsTo = !!stored.toCoin && !findToOpt(stored.toCoin);
		if (!needsFrom && !needsTo) return;

		const mountedFrom = txState.from?.coin.value;
		const mountedTo = txState.to?.coin.value;

		const tokens = await fetchCustomTokens();
		const find = (v: string | undefined) => tokens.find((t) => t.symbol === v);

		if (needsFrom && txState.from?.coin.value === mountedFrom) {
			const token = find(stored.fromCoin);
			// Custom tokens live on Magi only, so the stored network is moot.
			if (token) txState.from = { coin: customTokenCoin(token), network: Network.magi };
		}
		if (needsTo && txState.to?.coin.value === mountedTo) {
			const token = find(stored.toCoin);
			if (token) txState.to = { coin: customTokenCoin(token), network: Network.magi };
		}
	});

	// Who a swap pays is SwapOptions' to set (`toUsername`: the typed address,
	// else the signed-in account). The page used to write the Hive username here
	// on every change of the login state, over the card's choice: a Hive login
	// paying ETH on Ethereum to a typed 0x address starts the wallet module for
	// the gas estimate, the login state changed, and the swap went out to
	// "recipient": "<hive name>" with destination_chain ETH (12-16).

	// Persist the user's source/target selection while on the swap page.
	// Uses its own localStorage key so the dashboard QuickSwap selection
	// stays independent.
	$effect(() => {
		if (txType !== 'swap') return;
		const fromCoin = txState.from?.coin.value;
		const fromNetwork = txState.from?.network.value;
		const toCoin = txState.to?.coin.value;
		const toNetwork = txState.to?.network.value;
		// Only save once both sides are populated; partial state isn't useful.
		if (fromCoin && toCoin) {
			saveSwapSelection(SWAP_PAGE_PREF_KEY, { fromCoin, fromNetwork, toCoin, toNetwork });
		}
	});

	const stepsData: MixedStepsArray = $derived(
		txType === 'swap'
			? [
					{ value: 'options', component: SwapOptions },
					{ value: 'review', component: ReviewSwap, popup: true },
					{ value: 'complete', component: Complete, popup: true }
				]
			: [
					{ value: 'options', component: TransferOptions },
					{ value: 'review', component: ReviewTransfer },
					{ value: 'complete', component: Complete }
				]
	);
</script>

<div class="send-internal-wrapper">
	{#if txType === 'transfer'}
		<!-- Same two-column shape as DepositPage / WithdrawPage: the flow on the
		     left at a readable width, recent activity and FAQ on the right.
		     Without the rail the form stretched the full 1120px column and the
		     fields read as a wall. -->
		<div class="transfer-layout">
			<div class="transfer-flow-col">
				<StepsMachine size="page" {txType} resetState={applyStartDetails} {stepsData} />
			</div>
			<aside class="transfer-rail-col">
				<TransferSidebar />
			</aside>
		</div>
	{:else}
		<StepsMachine size="page" {txType} resetState={applyStartDetails} {stepsData} />
	{/if}
</div>

<style lang="scss">
	.send-internal-wrapper {
		display: flex;
		flex-direction: column;
		height: 100%;
	}
	.transfer-layout {
		display: grid;
		/* The padding below sits INSIDE the 100% width — this project has no
		   global border-box, and without this the layout runs past its column
		   by exactly the padding on a phone. */
		box-sizing: border-box;
		grid-template-columns: minmax(0, 1fr) 18rem;
		gap: 4rem;
		max-width: 66rem;
		width: 100%;
		margin: 0 auto;
		padding: 0 0 3rem;
	}
	.transfer-flow-col {
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.transfer-rail-col {
		min-width: 0;
	}
	/* Matches the deposit and withdraw pages: the rail drops under the flow
	   before the two columns get too narrow to read. */
	@media (max-width: 1440px) {
		.transfer-layout {
			grid-template-columns: 1fr;
			gap: 2.5rem;
		}
	}
	@media (max-width: 720px) {
		.transfer-layout {
			gap: 2rem;
		}
	}
</style>
