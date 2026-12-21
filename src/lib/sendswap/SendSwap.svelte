<script lang="ts">
	import { getFromOption, getToOption, Coin, Network } from '$lib/sendswap/utils/sendOptions';
	import { scanForBalance } from '$lib/sendswap/utils/sendUtils';
	import {
		SWAP_PAGE_PREF_KEY,
		loadSwapSelection,
		saveSwapSelection,
		findFromOpt,
		findToOpt,
		findNetwork,
		loadSwapAdvanced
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
	import { untrack } from 'svelte';
	import { getAuth } from '$lib/auth/store';
	import { walletNeededToPay, walletOwnSource } from './utils/sourceNetworks';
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
			 * With nothing stored the card opens mainnet-to-mainnet (M9): BTC on
			 * Bitcoin to HIVE on Hive, which is what a logged-out visitor sees.
			 * Once a login lands, `openOnWalletAsset` below moves the source to
			 * that wallet's own asset.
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
	 * The card opens on what the connected wallet pays from itself (owner
	 * 17.12): HIVE for a Hive wallet, ETH for an EVM wallet, BTC for a Bitcoin
	 * wallet (`walletOwnSource`). Mount cannot do it: the login is still
	 * pending then, and the front page is open logged out. So it runs when a
	 * login lands, and again when it changes to another wallet.
	 *
	 * A source the wallet already pays from is kept (a Hive wallet's HBD, an
	 * EVM wallet's USDC). Anything else is replaced: a source it would have to
	 * connect another wallet for, and — while Advanced is off — a Magi source,
	 * which only Advanced shows. Advanced is remembered now (owner 21.12), so a
	 * Magi source is left alone when the reader last left Advanced on: moving it
	 * would undo the pair they came back for, and the card can show it.
	 *
	 * Custom tokens are not restored from storage: they are not in the static
	 * catalog `findFromOpt` resolves against, so a stored one falls back to the
	 * card's opening pair.
	 */
	const auth = $derived(getAuth()());
	let walletSeen: string | undefined;
	$effect(() => {
		if (txType !== 'swap') return;
		const did = auth?.status === 'authenticated' ? auth.value?.did : undefined;
		if (!did || did === walletSeen) return;
		walletSeen = did;
		untrack(openOnWalletAsset);
	});

	function openOnWalletAsset() {
		const from = txState.from;
		if (
			from &&
			from.network.value !== Network.magi.value &&
			walletNeededToPay(from.network.value, auth) === undefined
		)
			return;
		// A Magi source goes to the same coin's own chain when this wallet pays
		// from there (a Hive wallet's HBD on Magi becomes HBD on Hive) — unless
		// Advanced is remembered on, which is what shows a Magi source in the
		// first place, so the one stored is the one the reader chose.
		if (from && from.network.value === Network.magi.value) {
			if (loadSwapAdvanced()) return;
			const coin = from.coin.value;
			// A custom token is not in the static catalog and exists only on
			// Magi, so there is no own chain to move it to — and since it is
			// pickable with Advanced off (SwapOptions `isCustomToken`), a
			// logged-out pick must survive the login that follows it instead of
			// being replaced by whatever the wallet happens to hold.
			if (!getFromOption(coin)) return;
			const net =
				coin === Coin.eth.value || coin === Coin.usdc.value
					? Network.ethMainnet
					: mainnetSwapSource(coin);
			if (net.value !== Network.magi.value && walletNeededToPay(net.value, auth) === undefined) {
				txState.from = { coin: from.coin, network: net };
				return;
			}
		}
		const own = walletOwnSource(auth);
		const opt = own ? getFromOption(own.coin) : undefined;
		if (!own || !opt) return;
		txState.from = { coin: opt.coin, network: own.network };
		// Never the same coin on both sides: HIVE pays into BTC, anything else
		// into HIVE, the pairs the card opens on for each wallet.
		if (!txState.to || txState.to.coin.value === opt.coin.value) {
			const toOpt = getToOption(
				opt.coin.value === Coin.hive.value ? Coin.btc.value : Coin.hive.value
			);
			if (toOpt) txState.to = { coin: toOpt.coin, network: mainnetSwapDest(toOpt.coin.value) };
		}
	}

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
