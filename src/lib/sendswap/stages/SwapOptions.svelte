<script lang="ts">
	import SwapFees from './SwapFees.svelte';
	import SwapAmountField from './SwapAmountField.svelte';
	import { getAuth } from '$lib/auth/store';
	import { isOwnHiveAccount } from '$lib/magiTransactions/bitcoin/swapDeposit';
	import OsaGlow from '$lib/osa/OsaGlow.svelte';
	import {
		getFee,
		getTxSessionId,
		optionsEqual,
		solveNetworkConstraints
	} from '$lib/sendswap/utils/sendUtils';
	import { useSwapState } from '$lib/sendswap/utils/txState.svelte';
	import { assetCard, type AssetObject } from '$lib/sendswap/components/info/SendSnippets.svelte';
	import { onMount, untrack, type ComponentProps } from 'svelte';
	import NavButtons from '$lib/sendswap/components/NavButtons.svelte';
	import swapOptions, {
		getFromOption,
		getToOption,
		Coin,
		Network,
		type CoinOnNetwork,
		type AssetOption,
		isOfferableSwapSource,
		mainnetSwapDest,
		mainnetSwapSource,
		resolveSourceNetwork
	} from '$lib/sendswap/utils/sendOptions';
	import AmountInput from '$lib/currency/AmountInput.svelte';
	import PillButton from '$lib/PillButton.svelte';
	import { ArrowDown, ArrowUpDown, Search, SlidersHorizontal, X } from '@lucide/svelte';
	import SlippageControl from './SlippageControl.svelte';
	import { Hint } from '$lib/ui';
	import { bpsToPct } from '$lib/calc';
	import { swapSettlementLabel } from '$lib/sendswap/utils/getNetwork';
	import { CoinAmount, formatUsd } from '$lib/currency/CoinAmount';
	import { usdPerUnit } from '$lib/currency/convert';
	import Dialog from '$lib/zag/Dialog.svelte';
	import {
		accountBalance,
		evmMinDeposit,
		evmMinWithdrawal,
		evmProofFee,
		getBalanceSmallestUnits
	} from '$lib/stores/currentBalance';
	import { bridgeMinimum, isBelowMinimum, minimumText } from '$lib/sendswap/utils/bridgeMinimums';
	import {
		poolFeesInOutput,
		swapFeeRows,
		type PayoutNetworkFee
	} from '$lib/sendswap/utils/swapFeeRows';
	import { isEvmBridgeCoin } from '$lib/magiTransactions/evmBridge';
	import {
		depositProofFee,
		depositSwapInput,
		paysDepositProofFee
	} from '$lib/magiTransactions/eth/depositProofFee';
	import HiveSourceConnectNotice from '$lib/sendswap/components/HiveSourceConnectNotice.svelte';
	import WalletSourceConnectNotice from '$lib/sendswap/components/WalletSourceConnectNotice.svelte';
	import {
		isSourceOffered,
		mustMoveSourceToMagi,
		needsHiveConnection,
		walletNeededToPay,
		walletOwnSource
	} from '$lib/sendswap/utils/sourceNetworks';
	import { checkReceiverFormat } from '$lib/sendswap/utils/receiverFormat';
	import { isAddress } from 'viem';
	import {
		isEthAddress,
		magiRecipient,
		magiSettlementMismatch
	} from '$lib/sendswap/utils/magiRecipient';
	import { btcSendFeeReserve, maxSendableSats } from '$lib/stores/btcSpendable';
	import {
		maxHbdForSwap,
		SWAP_HBD_MIN_RC,
		SWAP_HBD_CUSTOM_MIN_RC
	} from '$lib/magiTransactions/hive/vscOperations/rcSizing';
	import type { AccountBalance } from '$lib/stores/currentBalance';
	import { EVM_BRIDGE_ENABLED, numberFormatLanguage } from '$lib/constants';
	import { getHiveAssetName, getHbdAssetName, vscNetworkId } from '$lib/../client';
	import {
		fetchTypedPoolDepths,
		buildSwapRoute,
		calculateRouteSwap,
		exceedsPoolDepthForRoute,
		priceImpactForRoute,
		DEX_BASE_ASSET,
		type TypedPoolDepths,
		type SwapHop,
		type SwapCalcResult
	} from '$lib/pools/swapCalc';
	import { fetchCustomTokens, customTokenCoin, type CustomToken } from '$lib/tokens/customTokens';
	import { customTokenBalances, refreshCustomTokenBalances } from '$lib/tokens/customTokenBalances';
	import WaveLoading from '$lib/components/WaveLoading.svelte';
	import {
		recipientHint,
		resolveDestNetwork,
		validateRecipient,
		type RecipientTarget
	} from '$lib/sendswap/utils/recipientValidation';
	import { isVscTestnet } from '../../../client';
	import {
		ALTERA_FEE_BPS,
		applyAlteraFeeBig,
		swapPaysAlteraFee
	} from '$lib/magiTransactions/hive/vscOperations/swap';
	import { ETH_NETWORK } from '$lib/sendswap/utils/ethNetworkCopy';
	import { isNativeAsset } from '$lib/pools/assets';
	import {
		estimateBtcUnmapFee,
		type BtcFeeEstimate
	} from '$lib/magiTransactions/bitcoin/btcFeeEstimate';
	import {
		ethPayoutGasLimit,
		fetchEvmPayoutGas,
		gasForLimit,
		payoutArrival,
		type EvmPayoutGas
	} from '$lib/magiTransactions/eth/payoutFee';
	import { payoutFeeLimit } from '$lib/sendswap/utils/payoutFeeLimit';
	import { buildEvmSwapInstruction } from '$lib/magiTransactions/eth/evmSwapDeposit';
	import { loadSwapAdvanced, saveSwapAdvanced } from '$lib/sendswap/utils/swapPersistence';

	let {
		editStage,
		isActive = true,
		status = { message: '', isError: false },
		waiting = false,
		abort = () => {},
		customButtons = $bindable()
	}: {
		editStage: (complete: boolean) => void;
		isActive?: boolean;
		status?: { message: string; isError: boolean };
		waiting?: boolean;
		abort?: () => void;
		/** Replaces the machine's own nav button while the only thing missing
		 *  is the recipient — see `advancedInputNeeded`. */
		customButtons?: ComponentProps<typeof NavButtons>['buttons'] | undefined;
	} = $props();

	const txState = useSwapState();

	// Pool depths and swap calculation state
	let hiveHbdPool = $state.raw<TypedPoolDepths | null>(null);
	let btcHbdPool = $state.raw<TypedPoolDepths | null>(null);
	/** ETH/HBD and HBD/USDC when the EVM bridge is live: built-in assets routed
	 *  exactly like BTC/HBD (a pool that won't load just leaves its asset out). */
	let evmPools = $state.raw<TypedPoolDepths[]>([]);
	/** Pool-backed custom tokens, and the pools that back them. Each is paired
	 *  against HBD, so they slot straight into the same routing as the natives. */
	let customTokens = $state.raw<CustomToken[]>([]);
	let customPools = $state.raw<TypedPoolDepths[]>([]);
	/** False until the EVM pool reads have stopped being retried. ETH and USDC
	 *  are listed in the picker while it is false: hiding them until their
	 *  reserves land made them appear several seconds into the page, which
	 *  reads as "ETH is not swappable" and then as a glitch when it shows up.
	 *  A pair whose pools are still arriving already shows the pending
	 *  spinner, so listing them early costs nothing. */
	let evmPoolsSettled = $state(!EVM_BRIDGE_ENABLED);
	/** True until the first full pool load settles. Lets the swap-calc effect
	 *  tell "pools still arriving" (show a spinner) apart from "this pair has
	 *  no route" (show nothing) — previously inferred from the two native
	 *  pools being null, which no longer covers custom pools. */
	let poolsLoading = $state(true);
	/** True when all pool-fetch retries have been exhausted without success. */
	let poolLoadFailed = $state(false);
	/** True while a retry round is in progress (disables the retry button). */
	let poolLoadingRetry = $state(false);

	// Resolve each swap-eligible pool dynamically so calls are
	// network-aware (mainnet vs testnet). Both are loaded in
	// parallel — the swap-calc effect picks whichever it needs
	// based on the user's selected pair.
	// Retries up to 3 times with exponential backoff if the
	// indexer/chain-state is momentarily unreachable.
	async function loadPoolsWithRetry(maxAttempts = 3) {
		if (poolLoadingRetry) return; // prevent concurrent retry cycles
		poolLoadFailed = false;
		poolLoadingRetry = true;
		for (let attempt = 0; attempt < maxAttempts; attempt++) {
			const [hiveHbd, btcHbd, tokens, evm] = await Promise.all([
				hiveHbdPool ? null : fetchTypedPoolDepths('HIVE', 'HBD'),
				btcHbdPool ? null : fetchTypedPoolDepths('BTC', 'HBD'),
				customTokens.length ? customTokens : fetchCustomTokens(),
				EVM_BRIDGE_ENABLED && evmPools.length < 2
					? Promise.all([fetchTypedPoolDepths('ETH', 'HBD'), fetchTypedPoolDepths('HBD', 'USDC')])
					: null
			]);
			if (hiveHbd) hiveHbdPool = hiveHbd;
			if (btcHbd) btcHbdPool = btcHbd;
			// An empty pool has no reserves and no route: its asset stays off both lists.
			// MERGED, not assigned: each round refetches both EVM pools while
			// fewer than two are in hand, so assigning would let a round where
			// the node hiccupped drop a pool that had already loaded — ETH
			// appearing and then vanishing again mid-session.
			if (evm) {
				const fresh = evm.filter(
					(d): d is TypedPoolDepths => d != null && d.reserve0 > 0n && d.reserve1 > 0n
				);
				const byPair = new Map(evmPools.map((p) => [`${p.asset0}/${p.asset1}`, p]));
				for (const d of fresh) byPair.set(`${d.asset0}/${d.asset1}`, d);
				evmPools = [...byPair.values()];
			}
			customTokens = tokens;

			// Each custom token pairs against HBD. Load them alongside the
			// natives so routing has every pool it might need in hand; a token
			// whose pool won't load is dropped rather than offered as a dead
			// entry in the picker.
			if (tokens.length > 0) {
				const depths = await Promise.all(
					tokens.map((t) => fetchTypedPoolDepths(t.symbol, DEX_BASE_ASSET))
				);
				const loaded = depths.filter((d): d is TypedPoolDepths => d != null);
				customPools = loaded;
				const routable = new Set(loaded.flatMap((d) => [d.asset0, d.asset1]));
				customTokens = tokens.filter((t) => routable.has(t.symbol));
			}

			// The natives alone used to end the loop, so a round that missed the
			// EVM pools was never retried and ETH/USDC stayed off the picker for
			// the rest of the session with no retry affordance (the retry button
			// keys off poolLoadFailed, which only the natives set).
			const evmReady = !EVM_BRIDGE_ENABLED || evmPools.length >= 2;
			// The spinner still keys off the natives: a HIVE/HBD swap should not
			// wait behind a pool it never routes through.
			if (hiveHbdPool && btcHbdPool) poolsLoading = false;
			if (hiveHbdPool && btcHbdPool && evmReady) {
				evmPoolsSettled = true;
				poolLoadingRetry = false;
				return;
			}
			// Wait before retrying (1s, 2s, 4s)
			if (attempt < maxAttempts - 1) {
				await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
			}
		}
		// Attempts exhausted. The banner this raises says the pools could not be
		// loaded at all, so raise it only when a NATIVE pool is still missing:
		// now that the loop also waits for the EVM pools, reaching here with the
		// natives in hand means only ETH/USDC are absent, which the picker
		// expresses by dropping them rather than by failing the whole card.
		if (!hiveHbdPool || !btcHbdPool) poolLoadFailed = true;
		poolLoadingRetry = false;
		poolsLoading = false;
		evmPoolsSettled = true;
	}

	// SWAP-STALE-QUOTE-1: the reserves used to be read once, when the page
	// opened, so the quote and the min_amount_out the review signs kept the price
	// of that moment however long the page stayed open. They are now re-read
	// every 30 s, as QuickSwap does (POOL_REFRESH_MS). The review popup keeps this
	// stage mounted behind it, so a swap that sits in review also signs a
	// current minimum. A pool that does not answer keeps its last reserves.
	const POOL_REFRESH_MS = 30_000;
	let poolsRefreshing = false;
	async function refreshPools() {
		if (poolsRefreshing || poolLoadingRetry || poolsLoading) return;
		poolsRefreshing = true;
		try {
			const read = (a: string, b: string) => fetchTypedPoolDepths(a, b).catch(() => null);
			const [hiveHbd, btcHbd, evm, custom] = await Promise.all([
				read('HIVE', 'HBD'),
				read('BTC', 'HBD'),
				EVM_BRIDGE_ENABLED ? Promise.all([read('ETH', 'HBD'), read('HBD', 'USDC')]) : null,
				Promise.all(customTokens.map((t) => read(t.symbol, DEX_BASE_ASSET)))
			]);
			if (hiveHbd) hiveHbdPool = hiveHbd;
			if (btcHbd) btcHbdPool = btcHbd;
			// Each pool takes its fresh reserves where it answered and keeps its
			// last ones where it did not.
			const merge = (old: TypedPoolDepths[], fresh: (TypedPoolDepths | null)[]) => {
				const got = fresh.filter((d): d is TypedPoolDepths => d != null);
				return old.map((p) => got.find((d) => d.contractId === p.contractId) ?? p);
			};
			if (evm) {
				// An EVM pool that has since been funded joins, as at load; an
				// empty one has no route and stays out.
				const got = evm.filter((d): d is TypedPoolDepths => d != null);
				const added = got.filter((d) => !evmPools.some((p) => p.contractId === d.contractId));
				evmPools = [...merge(evmPools, got), ...added].filter(
					(d) => d.reserve0 > 0n && d.reserve1 > 0n
				);
			}
			if (custom.some((d) => d)) customPools = merge(customPools, custom);
		} finally {
			poolsRefreshing = false;
		}
	}

	onMount(() => {
		loadPoolsWithRetry();
		const timer = setInterval(refreshPools, POOL_REFRESH_MS);
		return () => clearInterval(timer);
	});

	let swapResult: SwapCalcResult | null = $state(null);
	const DEFAULT_SLIPPAGE_BPS = 100; // 1%
	let slippageBps = $state(DEFAULT_SLIPPAGE_BPS);
	/** The slippage chips under the card header, opened by its button. */
	let slippageOpen = $state(false);
	const slippageText = $derived(`${parseFloat(bpsToPct(slippageBps).toFixed(2))}%`);
	// Mirror slippage into the shared store regardless of pair. The
	// calculate-swap effect below only runs for HIVE↔HBD pairs, so for
	// BTC pairs (or any other route that doesn't have live pool math
	// in the frontend yet) this ensures the router still gets the
	// user's chosen tolerance when the tx is built.
	$effect(() => {
		if (txState.slippageBps !== slippageBps) {
			txState.slippageBps = slippageBps;
		}
	});

	/** Custom tokens exist only on Magi — there's no Hive-L1 or BTC-chain form
	 *  of one — so they carry a Magi-only network list. */
	const customAssetOptions = $derived<AssetOption[]>(
		customTokens.map((t) => ({ coin: customTokenCoin(t), networks: [Network.magi] }))
	);
	/**
	 * A coin from the custom-token registry.
	 *
	 * These are exempt from the Advanced gate (owner 21.12). FX-6 puts Magi
	 * behind Advanced because for an asset with a mainnet form, Magi is the
	 * expert choice and mainnet is the ordinary one — but a custom token has no
	 * mainnet form at all, so the gate was not making it mainnet-first, it was
	 * making it unswappable until the reader found an expert switch. Picking
	 * one does not turn Advanced on either: the switch stays the reader's.
	 *
	 * sHBD is Magi-only too and stays gated — it is a native asset the switch
	 * has always covered, not a token the registry added.
	 */
	const isCustomToken = (coinValue: string | undefined) =>
		!!coinValue && customTokens.some((t) => t.symbol === coinValue);
	/** The static swap catalog extended with whatever tokens are live. Every
	 *  lookup in the picker goes through these, not `swapOptions` directly:
	 *  a custom token isn't in the static catalog, so a bare
	 *  `swapOptions.from.find(...)` returns undefined and the click does
	 *  nothing at all. */
	// ETH and USDC can also be PAID FROM Ethereum. ETH rides in the calldata of
	// a transfer to the bridge vault; USDC cannot (an ERC-20 Transfer carries no
	// depositor-signed intent) and goes through MagiDeposit.depositToken with
	// the instructions in its `recipient` argument, which the depositor signs as
	// part of their own call (EXPLICIT-1), never "deposit first, swap on Magi".
	// Live on mainnet since 2026-12-06 (account-mapping PR #35). Kept local,
	// like toOptions: the shared catalog drives the deposit, withdraw and
	// transfer pages too.
	const fromOptions = $derived<AssetOption[]>([
		...swapOptions.from.map((o) =>
			isEvmBridgeCoin(o.coin) ? { ...o, networks: [Network.magi, Network.ethMainnet] } : o
		),
		...customAssetOptions
	]);
	// ETH and USDC can also be paid out on Ethereum: the router withdraws the
	// output through the EVM bridge (destination_chain ETH, settleToEVM). Kept
	// local: the shared catalog drives the withdraw and transfer pages too.
	const toOptions = $derived<AssetOption[]>([
		...swapOptions.to.map((o) =>
			isEvmBridgeCoin(o.coin) ? { ...o, networks: [Network.magi, Network.ethMainnet] } : o
		),
		...customAssetOptions
	]);
	const findFromOption = (value: string | undefined) =>
		fromOptions.find((o) => o.coin.value === value);
	const findToOption = (value: string | undefined) => toOptions.find((o) => o.coin.value === value);

	/** Every pool the picker can route through, native and custom alike. */
	const allPools = $derived(
		[hiveHbdPool, btcHbdPool, ...evmPools, ...customPools].filter(
			(p): p is TypedPoolDepths => p != null
		)
	);

	/** Symbols this control can swap: the natives plus any pool-backed token. */
	const swapAssets = $derived(
		new Set([
			Coin.hive.value,
			Coin.hbd.value,
			Coin.btc.value,
			...evmPools.flatMap((p) => [p.asset0, p.asset1]),
			...customTokens.map((t) => t.symbol)
		])
	);

	/**
	 * The pools this pair routes through — one hop when they share a pool, two
	 * via HBD otherwise. Replaces the hand-written HIVE/HBD/BTC branch tree,
	 * which had no shape for a custom token's pool.
	 */
	const swapRoute = $derived.by<SwapHop[] | null>(() => {
		const from = txState.from?.coin.value;
		const to = txState.to?.coin.value;
		if (!from || !to) return null;
		const pools = allPools;
		return buildSwapRoute(
			from,
			to,
			(a, b) =>
				pools.find(
					(p) => (p.asset0 === a && p.asset1 === b) || (p.asset0 === b && p.asset1 === a)
				) ?? null
		);
	});

	/**
	 * A swap PAID FROM Ethereum pays the bridge's proving fee out of the payment
	 * before anything is routed (DEPOSIT-PROOFFEE-1), so the pool is quoted on
	 * what is left. Zero fee for every other source, including the same coins
	 * already held on Magi, where no deposit happens.
	 */
	const depositSwapIn = $derived(
		depositSwapInput(
			new CoinAmount(txState.fromAmount || '0', txState.from?.coin ?? Coin.eth).amount,
			txState.from?.coin.value,
			txState.from?.network.value,
			$evmProofFee
		)
	);

	// Recalculate swap whenever input amount, coins, or slippage changes.
	$effect(() => {
		const fromCoin = txState.from;
		const toCoin = txState.to;
		const fromAmount = txState.fromAmount;
		// Clear the prior fee-guard reading before recomputing; the success path
		// re-sets it. Without this a stale high feeBps from a previous quote could
		// wrongly block a now-different (or now-invalid) swap.
		untrack(() => {
			if (txState.swapFeeBps !== undefined) txState.swapFeeBps = undefined;
		});
		if (!fromCoin || !toCoin || !fromAmount || fromAmount === '0') {
			swapResult = null;
			txState.swapCalcPending = false;
			return;
		}

		const isSwap =
			swapAssets.has(fromCoin.coin.value) &&
			swapAssets.has(toCoin.coin.value) &&
			fromCoin.coin.value !== toCoin.coin.value;
		if (!isSwap) {
			swapResult = null;
			txState.swapCalcPending = false;
			return;
		}

		const fromAmountInt = new CoinAmount(fromAmount, fromCoin.coin).amount;
		if (!Number.isFinite(fromAmountInt) || fromAmountInt <= 0) {
			swapResult = null;
			txState.swapCalcPending = false;
			return;
		}
		if (depositSwapIn.net <= 0) {
			// The whole payment would go on the proving fee. The amount field's
			// own bridge minimum refuses this long before it is sendable
			// (MaxProofFee is half that minimum), but a half-typed amount gets
			// here and the pool math must not be handed a zero.
			swapResult = null;
			txState.swapCalcPending = false;
			return;
		}

		// DEPOSIT-PROOFFEE-1: a swap paid FROM Ethereum is a deposit first, and the
		// bridge takes its proving fee out of the deposit before it routes
		// anything. The pool therefore gets `amount - pf`, and quoting the full
		// amount sets a `min_amount_out` the swap cannot reach: it misses its own
		// minimum and is sent back to Ethereum less fees. Deducted here, once, so
		// expectedOutput, minAmountOut and every figure drawn from them are the
		// swap that will actually run.
		const x = BigInt(depositSwapIn.net);
		const route = swapRoute;
		if (!route) {
			// No route yet. While pools are still arriving that's "not yet"
			// (keep the pending spinner); once loading has settled it means the
			// pair genuinely has no path through the DEX.
			swapResult = null;
			txState.swapCalcPending = poolsLoading;
			return;
		}

		// A resolved route always contains both of its hop assets, so this
		// always yields a quote — the old "no depths" early-return is
		// unreachable now that routing, not the caller, picks the pools.
		const result = calculateRouteSwap(x, route, slippageBps);
		swapResult = result;

		untrack(() => {
			txState.swapCalcPending = false;
			const expectedOutput = result.expectedOutput.toString();
			const minAmountOut = result.minAmountOut.toString();
			const swapBaseFee = result.baseFee.toString();
			const swapClpFee = result.clpFee.toString();
			const swapTotalFee = result.totalFee.toString();
			if (txState.expectedOutput !== expectedOutput) {
				txState.expectedOutput = expectedOutput;
			}
			if (txState.slippageBps !== slippageBps) {
				txState.slippageBps = slippageBps;
			}
			if (txState.minAmountOut !== minAmountOut) {
				txState.minAmountOut = minAmountOut;
			}
			if (txState.swapBaseFee !== swapBaseFee) {
				txState.swapBaseFee = swapBaseFee;
			}
			if (txState.swapClpFee !== swapClpFee) {
				txState.swapClpFee = swapClpFee;
			}
			if (txState.swapTotalFee !== swapTotalFee) {
				txState.swapTotalFee = swapTotalFee;
			}
			if (txState.swapFeeBps !== result.feeBps) {
				txState.swapFeeBps = result.feeBps;
			}
			const hop1 = result.hop1Fee
				? { asset: result.hop1Fee.asset, totalFee: result.hop1Fee.totalFee.toString() }
				: undefined;
			const prevHop1 = txState.swapHop1Fee;
			const hop1Changed = hop1
				? !prevHop1 || prevHop1.asset !== hop1.asset || prevHop1.totalFee !== hop1.totalFee
				: !!prevHop1;
			if (hop1Changed) {
				txState.swapHop1Fee = hop1;
			}

			// Display amount, so after the OsaSwap fee like the rows below: only
			// when the fee is charged (`shownExpectedOutput`). Taken off always,
			// the big number read 0.25% under "Expected output" with the switch
			// off (3.231526 over 3.239626 USDC).
			const outputAmt = new CoinAmount(
				Number(
					swapPaysAlteraFee() ? applyAlteraFeeBig(result.expectedOutput) : result.expectedOutput
				),
				toCoin.coin,
				true
			);
			const outputStr = outputAmt.toAmountString();
			if (txState.toAmount !== outputStr) {
				txState.toAmount = outputStr;
			}
		});
	});

	/** "≈ $1.23", or "< $0.01" for a value under a cent, as the fee rows say
	 *  it: "≈ $0.00" over 1.9 LASSECASH read as worthless (owner 17.12). */
	function usdApprox(v: number): string {
		return v > 0 && v < 0.01 ? '< $0.01' : `\u2248 ${formatUsd(v)}`;
	}

	/** Smallest units as a short amount (no trailing zeros, at most 8 places):
	 *  0.15 USDC, 0.00005 ETH. */
	function shortUnits(raw: number, decimalPlaces: number): string {
		return (raw / 10 ** decimalPlaces).toLocaleString(numberFormatLanguage, {
			maximumFractionDigits: Math.min(decimalPlaces, 8)
		});
	}

	/** At most 8 places, rounded down, as the fee rows: an ETH output printed
	 *  all 18 ("0.004305645912874075 ETH"), and a minimum never reads higher
	 *  than it is. */
	function formatSmallUnits(raw: bigint, decimalPlaces: number): string {
		const shown = Math.min(decimalPlaces, 8);
		const n = Number(raw / 10n ** BigInt(decimalPlaces - shown)) / 10 ** shown;
		return n.toLocaleString(numberFormatLanguage, {
			useGrouping: true,
			minimumFractionDigits: shown,
			maximumFractionDigits: shown
		});
	}

	/**
	 * What the card SHOWS, after the OsaSwap fee.
	 *
	 * The quote from `calculateRouteSwap` is pool math only. The transaction
	 * then scales `min_amount_out` down by the fee because the contract checks
	 * it AFTER the fee comes off — so the card used to promise 0.25% more
	 * output, and a higher floor, than the swap could actually pay (F1).
	 *
	 * `txState.minAmountOut` deliberately stays the PRE-fee number: the
	 * builders apply the reduction themselves, and doing it here as well would
	 * charge it twice.
	 */
	// `$derived.by` and not `$derived(...)`: at module level TS narrows
	// `swapResult` to the `null` it was initialised with — every reassignment
	// is inside a closure — so an inline ternary types the truthy branch as
	// `never`. A function body resets that narrowing, which is why the other
	// readers of `swapResult` here are all `.by` too.
	const shownExpectedOutput = $derived.by(() => {
		if (!swapResult) return 0n;
		return swapPaysAlteraFee()
			? applyAlteraFeeBig(swapResult.expectedOutput)
			: swapResult.expectedOutput;
	});
	const shownMinAmountOut = $derived.by(() => {
		if (!swapResult) return 0n;
		return swapPaysAlteraFee()
			? applyAlteraFeeBig(swapResult.minAmountOut)
			: swapResult.minAmountOut;
	});

	let expectedOutputUsd = $derived.by(() => {
		const toCoinDef = txState.to;
		if (!swapResult || swapResult.expectedOutput <= 0n || toPriceUsdRaw <= 0 || !toCoinDef)
			return null;
		return (Number(shownExpectedOutput) / 10 ** toCoinDef.coin.decimalPlaces) * toPriceUsdRaw;
	});

	let minAmountOutUsd = $derived.by(() => {
		const toCoinDef = txState.to;
		if (!swapResult || swapResult.minAmountOut <= 0n || toPriceUsdRaw <= 0 || !toCoinDef)
			return null;
		return (Number(shownMinAmountOut) / 10 ** toCoinDef.coin.decimalPlaces) * toPriceUsdRaw;
	});

	let inputAmountUsd = $derived.by(() => {
		const fromCoinDef = txState.from;
		const fromAmount = txState.fromAmount;
		if (!fromCoinDef || !fromAmount || fromAmount === '0' || fromPriceUsdRaw <= 0) return null;
		const amt = new CoinAmount(fromAmount, fromCoinDef.coin).toNumber();
		if (!Number.isFinite(amt) || amt <= 0) return null;
		return amt * fromPriceUsdRaw;
	});

	/**
	 * Both pools' fees in the output asset, for the fee rows here and on
	 * Review (txState.swapFees): Review has no route to value a two-pool
	 * route's first fees with, so the card hands them over already valued.
	 */
	const poolFees = $derived.by(() => (swapResult ? poolFeesInOutput(swapResult, swapRoute) : null));
	$effect(() => {
		const f = poolFees
			? { protocol: poolFees.protocol.toString(), slip: poolFees.slip.toString() }
			: undefined;
		untrack(() => {
			const prev = txState.swapFees;
			if (prev?.protocol !== f?.protocol || prev?.slip !== f?.slip) txState.swapFees = f;
		});
	});

	/**
	 * "1 HIVE ≈ 0.0000058 BTC": the rate the two panels show, the Buy amount
	 * over the Sell amount, for the line under them (owner's redesign). Read
	 * off the swap's own two amounts, the ones the panels show and the quote
	 * uses, so it cannot disagree with them; null until both are there.
	 */
	const rateLine = $derived.by(() => {
		const from = txState.from?.coin;
		const to = txState.to?.coin;
		const paid = txState.fromAmount;
		if (!from || !to || !swapResult || !paid) return null;
		const sold = new CoinAmount(paid, from).toNumber();
		const bought = outputAmount.toNumber();
		if (!(sold > 0) || !(bought > 0)) return null;
		const rate = Number((bought / sold).toPrecision(4)).toLocaleString('en-US', {
			maximumFractionDigits: 10
		});
		return `1 ${coinDisplayLabel(from)} ≈ ${rate} ${coinDisplayLabel(to)}`;
	});

	/** How long it takes, as Review says it (`swapSettlementLabel`). */
	const settlementTime = $derived(
		swapSettlementLabel({
			rail: txState.rail,
			from: txState.from?.network,
			to: txState.to?.network,
			btcInvolved:
				txState.from?.coin.value === Coin.btc.value || txState.to?.coin.value === Coin.btc.value
		})
	);

	/** The chain a panel is on, as a reader names it: "on Hive", "on Magi". */
	function chainName(net: Network | undefined): string | undefined {
		if (!net) return undefined;
		switch (net.value) {
			case Network.hiveMainnet.value:
				return 'Hive';
			case Network.btcMainnet.value:
				return 'Bitcoin';
			case Network.ethMainnet.value:
				return 'Ethereum';
			case Network.magi.value:
				return 'Magi';
			case Network.lightning.value:
				return 'Lightning';
			default:
				return net.label;
		}
	}

	const auth = $derived(getAuth()());

	/**
	 * Paying from Hive L1 with a login that cannot sign on Hive.
	 *
	 * The source is offered to every login (`canPayFrom`) because a Hive
	 * account can be connected to sign the gateway deposit — this is the card's
	 * half of that deal: while it is true the card shows the Hive-connect
	 * prompt, stops claiming a balance it cannot see, and holds Review back
	 * with the reason stated. `send()` refuses the same combination as a
	 * backstop, but by then the user has pressed a button for nothing.
	 */
	const hiveSourceNeedsConnect = $derived(
		!!txState.from && needsHiveConnection(txState.from.network.value, auth)
	);

	/**
	 * Paying from Ethereum or Bitcoin with a login that is not that wallet.
	 *
	 * The owner's rule (17.12): the asset paid must be in the connected wallet.
	 * The card says to connect it (WalletSourceConnectNotice), shows no balance
	 * it cannot read, and holds Review, the same way it does for Hive above.
	 */
	const sourceNeedsWallet = $derived.by<'evm' | 'btc' | undefined>(() => {
		if (!txState.from) return undefined;
		const w = walletNeededToPay(txState.from.network.value, auth);
		return w === 'evm' || w === 'btc' ? w : undefined;
	});

	/** Any wallet the source still needs connected: every Review gate reads this. */
	const sourceBlocked = $derived(hiveSourceNeedsConnect || !!sourceNeedsWallet);

	// Custom-token balances live outside the native balance poller, so refresh
	// them here — and on every account switch, or the picker would keep showing
	// the previous account's holdings.
	$effect(() => {
		const did = auth.value?.did;
		if (!did) return;
		refreshCustomTokenBalances(did);
	});

	// ── Destination state (from SwapDestination) ──
	const isMainnet = vscNetworkId === 'vsc-mainnet';
	const chainLabel = isMainnet ? 'Mainnet' : 'Testnet';

	/**
	 * The redesign's "Advanced" switch, remembered between visits (owner 21.12,
	 * replacing 17.12's "off whenever the card opens": switching it on again on
	 * every visit was the whole cost of swapping on Magi or in custom tokens).
	 * A browser that has never been told otherwise still opens with it off.
	 *
	 * It gates the expert controls: Magi as a source or a settlement chain, and
	 * sHBD (FX-6: mainnet to mainnet by default). Off, the pickers offer
	 * mainnet chains only — except for the custom tokens, which have no mainnet
	 * form and are offered either way (`isCustomToken`). The recipient field
	 * and the slippage button are not in it: both sit on the card either way.
	 *
	 * A gated selection that is already on Magi while it is off is still moved
	 * off Magi (`leaveMagi`) — the switch is never turned on by a selection,
	 * only by the reader, and now by what the reader last left it at.
	 */
	let advanced = $state(loadSwapAdvanced());

	/**
	 * Who is paid is always whatever stands in the recipient field. It opens
	 * empty — the owner's rule (17.12), after the card defaulted every payout to
	 * the login's own address — except where the login IS the recipient: a Hive
	 * login settling on Hive mainnet or Magi starts with its own Hive name
	 * (19.12), and a wallet login settling on Magi with its own address
	 * (31.12). See `selfRecipient` / `prefilledDest` below. Review still waits
	 * for a valid value (`reviewBlocker`, `destValid`), and a typed one is
	 * never written over.
	 */

	/** True when the selected TO asset exists only on Magi — i.e. a custom
	 *  token. There is no mainnet form of it to settle to, so it always settles
	 *  on Magi; "Send to address" then pays another Magi account, named by a
	 *  Hive account, an Ethereum address or a Bitcoin address (magiRecipient),
	 *  which the router accepts as any recipient on Magi (dex-router-v2
	 *  validateInstruction: sdk.VerifyAddress). It used to be disabled outright,
	 *  so a custom token could only ever be swapped to oneself (FX-5). */
	const toIsMagiOnly = $derived.by(() => {
		const opt = findToOption(txState.to?.coin.value);
		if (!opt) return false;
		return !opt.networks.some((n) => n.value !== Network.magi.value);
	});

	/** Leaving Advanced returns the controls it hides to their defaults, so
	 *  nothing it set keeps applying out of sight. */
	function setAdvanced(on: boolean) {
		advanced = on;
		// Remembered for the next visit (owner 21.12). Written on both edges, so
		// switching it off is remembered as deliberately off rather than reading
		// as "never set".
		saveSwapAdvanced(on);
		if (on) return;
		// The typed recipient stays: the field is on the card in both layouts.
		// So does the slippage: its button is on the card header in both
		// layouts now (owner 17.12), not an Advanced control.
		leaveMagi();
		// The opening default for this login, as the page load reaches it: a
		// mainnet the login cannot be paid on needs an address, else the payout
		// would resolve back to Magi with Advanced off (FX-6).
		setDestNetworkChoice('mainnet');
	}

	/**
	 * Turning Advanced off takes the pair off Magi (FX-6): the source moves to
	 * its coin's mainnet, or to the card's opening pair when the coin has none
	 * (sHBD); a Magi-only output goes back to the opening HIVE on Hive.
	 * Otherwise the switch would hide a selection still in force.
	 *
	 * A custom token is the exception on both halves: the switch does not gate
	 * it any more (`isCustomToken`), so turning Advanced off is not a reason to
	 * throw away a token the reader picked while it was off.
	 */
	function leaveMagi() {
		const from = txState.from;
		if (from && from.network.value === Network.magi.value && !isCustomToken(from.coin.value)) {
			// The coin's mainnet (`selectableNetworks`, with Magi now out). One
			// another wallet pays says to connect it, as when picked directly:
			// ETH on Ethereum for a Bitcoin wallet (owner 17.12).
			const opt = findFromOption(from.coin.value);
			const net = opt ? selectableNetworks(opt)[0] : undefined;
			if (net) {
				txState.from = { coin: from.coin, network: net };
			} else {
				// No mainnet form (sHBD): the wallet's own asset, else the
				// logged-out opening BTC.
				const own = ownWalletSource();
				const btc = getFromOption(Coin.btc.value);
				if (own) txState.from = own;
				else if (btc) txState.from = { coin: btc.coin, network: mainnetSwapSource(btc.coin.value) };
			}
		}
		const to = txState.to;
		if (
			to &&
			!isCustomToken(to.coin.value) &&
			mainnetSwapDest(to.coin.value).value === Network.magi.value
		) {
			const hive = getToOption(Coin.hive.value);
			if (hive) txState.to = { coin: hive.coin, network: mainnetSwapDest(hive.coin.value) };
		}
	}

	let destAddress = $state('');

	/**
	 * Mainnet whenever the card opens — Magi settlement is an Advanced choice —
	 * EXCEPT when the card is being reopened on a pair that settled on Magi and
	 * Advanced is remembered on (owner 31.12).
	 *
	 * `txState.to.network` is what `SendSwap` restored from the stored
	 * selection, and it is also how another page hands this card a pair to open
	 * on (`swapToHbd.ts`, the way out of "not enough RC"). Without this the
	 * chain in that pair was dropped on the way in: the card reopened the Magi
	 * pair settling on Hive mainnet, which is a different swap from the one the
	 * reader left or asked for, and for the RC case the wrong one entirely —
	 * HBD on Hive raises no RC on Magi.
	 *
	 * Gated on `loadSwapAdvanced()` so nothing changes for a reader who has
	 * never turned Advanced on: with the switch off, Magi is not a settlement
	 * the card offers, and the `magiInPlay` effect pulls it back to mainnet
	 * anyway.
	 */
	let destNetworkChoice: string = $state(
		loadSwapAdvanced() && txState.to?.network.value === Network.magi.value ? 'magi' : 'mainnet'
	);

	/**
	 * Where the output settles.
	 *
	 * The typed address decides WHO is paid and `destNetworkChoice` decides
	 * WHERE. The owner's rule (M9) is that the normal swap is mainnet-to-mainnet
	 * and the Magi options are expert controls.
	 *
	 * A Magi-only asset — a custom token, sHBD — has no mainnet form to settle
	 * to, so it resolves to Magi whatever is selected, and the mainnet button
	 * is disabled rather than silently ignored. `destNetworkChoice` itself is
	 * left alone in that case: overwriting it would persist "magi" and every
	 * later session would open on the wrong default.
	 */
	const destResolution = $derived(
		resolveDestNetwork({
			toCoin: txState.to?.coin.value,
			choice: destNetworkChoice === 'magi' ? 'magi' : 'mainnet',
			recipient: 'address',
			did: auth.value?.did,
			provider: auth.value?.provider
		})
	);
	const destNetwork = $derived(destResolution.network);

	/** The blocked reason as a sentence, or `undefined` when mainnet is open. */
	const mainnetDestBlocked = $derived.by(() => {
		switch (destResolution.blocked) {
			case 'magi-only-asset':
				return `${coinDisplayLabel(toCoin)} only exists on the Magi network.`;
			case 'wallet-cannot-receive':
				return `Your connected wallet cannot receive ${coinDisplayLabel(toCoin)} on ${chainLabel}. Choose "Pay someone else" and enter an address, or keep it on Magi.`;
			default:
				return undefined;
		}
	});

	$effect(() => {
		if (txState.to && txState.to.network.value !== destNetwork.value) {
			txState.to = { coin: txState.to.coin, network: destNetwork };
		}
	});

	/** The signed-in Hive account's own name, or '' for any other login. */
	const hiveSelfName = $derived(
		auth.value?.provider === 'aioha' ? (auth.value?.username ?? '') : ''
	);

	/**
	 * The chains a Hive account name can actually be paid on: Hive mainnet, and
	 * Magi, where the router takes a Hive username as a recipient
	 * (`magiRecipient`). Not Bitcoin or Ethereum, where it is not an address at
	 * all.
	 */
	const hiveNamePayableOn = [Network.hiveMainnet.value, Network.magi.value];

	/**
	 * A wallet login's own address, taken from the DID rather than
	 * `auth.value.address` so an EVM one carries its checksum.
	 *
	 * '' for a Hive login, which has `hiveSelfName` instead.
	 */
	const walletSelfAddress = $derived.by(() => {
		if (auth.value?.provider !== 'reown') return '';
		const did = auth.value?.did ?? '';
		if (!did.startsWith('did:pkh:bip122:') && !did.startsWith('did:pkh:eip155:')) return '';
		return did.split(':').at(-1) ?? '';
	});

	/**
	 * The signed-in account itself, in the form this settlement takes — what
	 * the recipient field opens with, or '' where the login is not a recipient
	 * there.
	 *
	 * A Hive login: its own account name, wherever that name can be paid
	 * (owner 19.12) — HIVE and HBD alike, since both settle on the one Hive
	 * chain; and it stays put when the Buy half is switched over to Magi
	 * (owner 19.12, second pass), rather than emptying the field under the
	 * user mid-swap.
	 *
	 * A wallet login: its own address, but ONLY when the payout stays on Magi
	 * (owner 31.12). That is the case where the login IS the recipient — a
	 * swap kept on Magi credits `did:pkh:bip122:…` / `did:pkh:eip155:…`, which
	 * `magiRecipient` builds from exactly this address — and it is what a
	 * Bitcoin wallet swapping BTC into HBD on Magi was being asked to paste in
	 * by hand. A payout LEAVING Magi still opens empty: "the receiver is never
	 * the wallet" on Bitcoin or Ethereum is the 17.12 rule, and a withdrawal
	 * nobody re-read is the mistake it was made to stop.
	 *
	 * This narrows the 17.12 rule rather than dropping it: nothing is filled
	 * in on a chain where the login is not a recipient. What lands is still
	 * just a value, which Review shows and the user can clear or replace.
	 *
	 * `prefilledDest` is what WE last wrote, so a typed recipient is never
	 * overwritten by a later chain switch, and settling on Bitcoin or Ethereum
	 * takes the prefill away again instead of paying it out there.
	 */
	const selfRecipient = $derived.by(() => {
		if (hiveSelfName) return hiveNamePayableOn.includes(destNetwork.value) ? hiveSelfName : '';
		if (destNetwork.value !== Network.magi.value) return '';
		return walletSelfAddress;
	});
	let prefilledDest = $state('');
	$effect(() => {
		const want = selfRecipient;
		untrack(() => {
			// Anything the user typed stays, including a cleared field they are
			// about to type into: only our own value is replaced.
			if (destAddress !== '' && destAddress !== prefilledDest) return;
			prefilledDest = want;
			if (destAddress !== want) destAddress = want;
		});
	});

	/**
	 * `toUsername` is the router's recipient, so it must always say who is
	 * actually being paid — the typed address, or the signed-in account.
	 *
	 * It used to be written only while "Send to address" held text, and never
	 * cleared. Switching back to "Keep on Magi", or turning Advanced off,
	 * emptied the BOX but left the address in state. Nothing on Magi read it,
	 * so it was invisible — until the bad flip state turned the swap into a
	 * plain transfer and sent the money there (H1), while the Review screen
	 * printed it as the receiver all along (M1).
	 *
	 * Now that M1 pays `toUsername` on Magi too, a stale value would be paid
	 * rather than ignored, so the reset is what makes that safe.
	 */
	$effect(() => {
		// Only ever the typed address, never the login as a fallback: an empty
		// field holds Review, so nothing is paid to an account nobody named.
		txState.toUsername = destAddress.trim();
	});

	// ── Combined editStage: swap fields valid AND destination valid ──
	let swapFieldsValid = $state(false);
	$effect(() => {
		const valid = !!(
			txState.to &&
			txState.toAmount &&
			txState.toAmount !== '0' &&
			txState.from &&
			txState.fromAmount &&
			txState.fromAmount !== '0'
		);
		swapFieldsValid = valid;
		untrack(() => {
			if (valid) {
				getFee(txState.toAmount, txState).then((fee) => {
					if (fee?.amount !== txState.fee?.amount || fee?.coin.value !== txState.fee?.coin.value)
						txState.fee = fee;
				});
			}
		});
	});

	// Destination valid check. When the target coin is BTC AND the
	// user picked "Send to address" on a mainnet settlement, the
	// entered address must parse as a Bitcoin address on the right
	// network. Non-BTC targets only require a non-empty string.
	/**
	 * Where the output actually lands, which is what decides the address
	 * format the recipient field must accept.
	 */
	const recipientTarget = $derived.by<RecipientTarget>(() => {
		if (destNetwork.value === Network.magi.value) return 'magi';
		if (destNetwork.value === Network.ethMainnet.value) return 'eth';
		return txState.to?.coin.value === Coin.btc.value ? 'btc' : 'hive';
	});

	/**
	 * Re-checked on every asset and network change, not just on submit: the
	 * target moves under an address typed for a different one (a BTC address
	 * left behind when the output switches to HIVE).
	 *
	 * Only BTC-on-mainnet used to be checked, and silently — the Review
	 * button just stayed disabled with nothing saying why. A Hive payout took
	 * any non-empty string, and a malformed name reverts the whole router
	 * transaction on chain and spends the RC for nothing.
	 */
	const destCheck = $derived(
		validateRecipient(destAddress, recipientTarget, { testnet: isVscTestnet() })
	);
	/**
	 * Does the typed Hive account actually exist?
	 *
	 * The regex only proves the NAME is well formed. Paying one that does not
	 * exist reverts the whole router call on chain — no funds lost, but the RC
	 * is spent and the card said nothing was wrong (M2). The BTC deposit-swap
	 * path has checked this since #168; the swap card never did, so it uses
	 * the same `hiveAccountExists`.
	 *
	 * Keyed by the name it describes, so a result from an earlier keystroke
	 * can never be read as a verdict on the current one.
	 */
	/** Tries before a Hive name check says it could not reach Hive, the gap,
	 *  and how fast a failure must be to be tried again. */
	const HIVE_NAME_CHECK_TRIES = 3;
	const HIVE_NAME_RETRY_MS = 2_000;
	const HIVE_NAME_QUICK_FAILURE_MS = 5_000;
	let hiveNameCheck = $state<
		{ name: string; state: 'checking' | 'missing' | 'present' | 'unreachable' } | undefined
	>();

	$effect(() => {
		const raw = destAddress.trim();
		// Kept on Magi, a payout to a Hive name does not revert: it credits
		// hive:<name>, which whoever registers the name then holds. So a Hive
		// name is checked there too (not an EVM address or a contract).
		const onMagi = recipientTarget === 'magi' ? magiRecipient(raw, isVscTestnet()) : null;
		const magiHive = !!onMagi?.ok && onMagi.did.startsWith('hive:');
		// The connected account itself is not asked about (it signed in).
		const needed =
			(recipientTarget === 'hive' || magiHive) &&
			destCheck.ok &&
			!!raw &&
			!raw.startsWith('@') &&
			!isOwnHiveAccount(raw, auth.value?.did);
		if (!needed) {
			hiveNameCheck = undefined;
			return;
		}
		const name = raw;
		hiveNameCheck = { name, state: 'checking' };
		// Debounced: this is a network call per keystroke otherwise.
		const timer = setTimeout(async () => {
			let next: 'missing' | 'present' | 'unreachable' = 'unreachable';
			// A check that failed quickly (nodes erroring, or not agreeing) is
			// tried again before the field says so: the error used to need the
			// name typed again. One that waited out the nodes' limit is not: they
			// will not answer in 2 s.
			for (let attempt = 0; attempt < HIVE_NAME_CHECK_TRIES; attempt++) {
				if (attempt > 0) {
					await new Promise((r) => setTimeout(r, HIVE_NAME_RETRY_MS));
					if (untrack(() => hiveNameCheck?.name) !== name) return;
				}
				const t0 = Date.now();
				try {
					const { hiveAccountExists } = await import('$lib/magiTransactions/bitcoin/swapDeposit');
					next = (await hiveAccountExists(name)) ? 'present' : 'missing';
					break;
				} catch {
					next = 'unreachable';
					if (Date.now() - t0 >= HIVE_NAME_QUICK_FAILURE_MS) break;
				}
			}
			// Still the name we were asked about?
			if (untrack(() => hiveNameCheck?.name) === name) hiveNameCheck = { name, state: next };
		}, 450);
		return () => clearTimeout(timer);
	});

	/**
	 * Why the typed receiver cannot be paid, for a swap kept on Magi or paid
	 * on Hive (null when it can). Strict (magiRecipient): a mistyped 0x
	 * checksum would re-checksum to an address nobody owns, "@bob" or an
	 * unknown string used to fail on chain or quietly pay the sender.
	 */
	const recipientError = $derived.by<string | null>(() => {
		const addr = destAddress.trim();
		if (!addr) return null;
		// A Hive name is typed bare. "@name" was quietly read as "name", so the
		// field accepted two spellings of one account (owner, 17.12).
		if (addr.startsWith('@')) {
			return `Type the name without the @: ${addr.replace(/^@+/, '')}`;
		}
		const to = txState.to;
		if (!to) return null;
		// The RESOLVED network, not `destNetworkChoice`: settlement also falls
		// back to Magi on its own (a Magi-only asset, a login that cannot be
		// paid on the chain), and those cases were reaching the chain checks
		// below for a payout that never leaves Magi.
		if (destNetwork.value === Network.magi.value) {
			const r = magiRecipient(addr, isVscTestnet());
			if (!r.ok) return r.error;
			// An Ethereum or Bitcoin address typed while the output settles on
			// Magi: refused rather than credited to that account on the Magi
			// ledger, where an ETH balance under the bridge minimum is stuck.
			return magiSettlementMismatch({
				toCoin: to.coin.value,
				recipient: addr,
				ownDid: auth.value?.did,
				btcTestnet: isVscTestnet()
			});
		}
		if (to.network.value === Network.hiveMainnet.value) {
			const r = magiRecipient(addr, isVscTestnet());
			return r.ok && r.did.startsWith('hive:') ? null : 'Enter a Hive account to receive on Hive.';
		}
		// A Bitcoin payout said nothing at all: `destValid` refused a malformed
		// address, so Review went quiet and disabled, and this returned null
		// because it only covered the Magi and Hive cases. The Ethereum branch had
		// its own message; Bitcoin had none.
		if (to.network.value === Network.btcMainnet.value) {
			const r = checkReceiverFormat({
				address: addr,
				toCoin: Coin.btc.value,
				isEvmPayout: false,
				ethNetworkLabel: ETH_NETWORK,
				testnet: isVscTestnet()
			});
			return r.ok ? null : r.reason;
		}
		// An Ethereum payout had only the shape test (`destCheck`): a pasted
		// mixed-case address with one wrong digit passed, while the field said
		// "a mixed-case address must match its checksum", and the bridge would
		// pay that address, which nobody owns. The checksum rule QuickSwap
		// already applies (isEthAddress) gates it here too.
		if (to.network.value === Network.ethMainnet.value) {
			const r = checkReceiverFormat({
				address: addr,
				toCoin: to.coin.value,
				isEvmPayout: true,
				ethNetworkLabel: ETH_NETWORK,
				testnet: isVscTestnet()
			});
			if (r.ok) return null;
			// The right shape with a failed checksum: say so, not "starts with 0x".
			return /^0x[0-9a-fA-F]{40}$/.test(addr)
				? 'Not a valid Ethereum address: its checksum does not match, so a character is wrong. Paste it again.'
				: r.reason;
		}
		return null;
	});

	/**
	 * `recipientError` as well as `destCheck`: the shape test accepts any
	 * 0x address with 40 hex digits, while `magiRecipient` also verifies an
	 * EIP-55 checksum — a mistyped mixed-case address re-checksums to one
	 * nobody owns, and the swap pays it on chain. The two rules were decided
	 * on separate branches and only one of them gated Review.
	 */
	const destValid = $derived(
		destCheck.ok && !recipientError && (!hiveNameCheck || hiveNameCheck.state === 'present')
	);
	/** Shown only once something has been typed, so an untouched field is not
	 *  scolded for being empty. */
	const destError = $derived.by(() => {
		if (!destCheck.ok) return destAddress.trim() ? destCheck.reason : undefined;
		if (recipientError) return recipientError;
		switch (hiveNameCheck?.state) {
			case 'missing':
				return `There is no Hive account ${hiveNameCheck.name.replace(/^hive:/, '').replace(/^@/, '')}.`;
			case 'unreachable':
				return 'Could not check that Hive account. Try again.';
			default:
				return undefined;
		}
	});

	/**
	 * The two input-side rows a swap paid from Ethereum shows: what the bridge
	 * takes for the proof, and what is left for the pool. Null when nothing is
	 * taken, which is every other source.
	 */
	const depositRows = $derived.by(() => {
		const coin = txState.from?.coin;
		if (!coin || depositSwapIn.fee <= 0) return null;
		const unit = coinDisplayLabel(coin);
		return {
			fee: `${shortUnits(depositSwapIn.fee, coin.decimalPlaces)} ${unit}`,
			swapped: `${shortUnits(depositSwapIn.net, coin.decimalPlaces)} ${unit}`
		};
	});

	/**
	 * A swap paid out on Ethereum: the router withdraws the output less the
	 * bridge's proof fee (dex-router settleToEVM), and the bridge takes the
	 * Ethereum gas out of what it sends. Below the bridge's minimum withdrawal
	 * the whole swap fails on chain, so it is stopped here.
	 */
	const evmPayout = $derived.by(() => {
		const to = txState.to;
		if (!to || !isEvmBridgeCoin(to.coin) || to.network.value !== Network.ethMainnet.value)
			return null;
		const isUsdc = to.coin.value === Coin.usdc.value;
		const proofFee = isUsdc ? $evmProofFee.usdc : $evmProofFee.eth;
		const min = isUsdc ? $evmMinWithdrawal.usdc : $evmMinWithdrawal.eth;
		// The floor after the OsaSwap fee: what the router is held to and sends.
		// The quote's own minimum, before the fee, let through a swap whose
		// payout falls under the bridge minimum once the fee is off.
		const minOut = swapResult ? Number(shownMinAmountOut) : null;
		return {
			coin: to.coin,
			proofFee,
			min,
			minOut,
			// Unknown minimum (registry not read yet) blocks rather than guesses.
			belowMin: min == null || (minOut != null && minOut - proofFee < min)
		};
	});
	/**
	 * The bridge floors for the two sides of the card, shown on the fields
	 * themselves rather than only at Review.
	 *
	 * Paying from an external chain is a DEPOSIT, so the pay side carries the
	 * deposit floor — 0.001 ETH, 1,000 sats — and being under it is the
	 * expensive mistake: the coin has already left the source chain and the
	 * bridge declines to credit it. The receive side carries the WITHDRAWAL
	 * floor, ten times higher, which merely fails.
	 *
	 * `evmPayout` above keeps its own view of the receive side because it has
	 * to subtract the proving fee before comparing; this is the figure a reader
	 * needs up front, which is not the same question.
	 */
	const paySideMinimum = $derived(
		bridgeMinimum(
			txState.from?.coin.value,
			txState.from?.network.value,
			'deposit',
			$evmMinDeposit,
			// A swap's Bitcoin floor is ten times a plain deposit's, because a
			// refund has to carry its own miner fee home. Saying the smaller
			// figure here is what let an amount through that the instruction
			// builder then refused, one dialog too late.
			{ swap: txState.kind === 'swap' }
		)
	);
	/** The floors as text, for the warnings under the two amounts (the card
	 *  shows no Minimum line: owner 17.12, the warning names the figure). */
	const paySideMinimumText = $derived(minimumText(paySideMinimum, txState.from?.coin));
	const btcPayoutMinimumText = $derived.by(() => {
		const min = bridgeMinimum(
			txState.to?.coin.value,
			txState.to?.network.value,
			'withdraw',
			$evmMinWithdrawal
		);
		// A BTC payout loses the miner fee before the contract's dust check, so
		// the floor that counts is the contract's minimum plus that fee: without
		// it the card said "Minimum 547 sats" over a 567-sat quote it refuses
		// (FX-4, `btcPayoutBelowDust`).
		if (!isBtcPayout || !btcPayoutFee || !min.applies || min.amount == null) return null;
		return minimumText({ ...min, amount: min.amount + btcPayoutFee.minSats }, txState.to?.coin);
	});
	/**
	 * The amount typed is under the floor for depositing it. Checked here, on
	 * the field, instead of only at Review: Review already refuses it
	 * (`meetsEthDepositMinimum`), but by then the user has filled in a
	 * destination and pressed through two stages to be told the first number
	 * was wrong.
	 */
	const paySideBelowMin = $derived.by(() => {
		const fromCoin = txState.from;
		const fromAmount = txState.fromAmount;
		if (!fromCoin || !fromAmount || fromAmount === '0') return false;
		const typed = new CoinAmount(fromAmount, fromCoin.coin).amount;
		if (!Number.isFinite(typed) || typed <= 0) return false;
		return isBelowMinimum(typed, paySideMinimum);
	});

	// Only the payout's coin drives the fee effects below (the quote object is
	// rebuilt on every price tick; reading it would re-run them each time).
	const payoutCoinValue = $derived(evmPayout?.coin.value ?? null);
	// The gas limit an ETH payout will carry (its recipient's estimate + 20%,
	// as sent at signing), so the gas shown is priced as the bridge charges it.
	let payoutGasLimitEst: number | null = $state(null);
	$effect(() => {
		const did = auth.value?.did;
		const to = destAddress?.trim() ?? '';
		const isEth = payoutCoinValue === Coin.eth.value;
		payoutGasLimitEst = null;
		// A refused address (a bad checksum passes the shape test) is not asked
		// about: the estimate only threw on it.
		if (!did || !isEth || !destValid || !/^0x[0-9a-fA-F]{40}$/.test(to)) return;
		let live = true;
		const t = setTimeout(() => {
			const value = BigInt(untrack(() => evmPayout?.minOut) || 1);
			ethPayoutGasLimit(did, to, value).then((g) => {
				if (live) payoutGasLimitEst = g;
			});
		}, 600);
		return () => {
			live = false;
			clearTimeout(t);
		};
	});
	// The Ethereum gas the bridge takes from the payout now (payoutFee.ts).
	let payoutGas: EvmPayoutGas = $state({ status: 'unknown' });
	$effect(() => {
		const coin = payoutCoinValue;
		const did = auth.value?.did;
		const gasLimit = coin === Coin.eth.value ? payoutGasLimitEst : null;
		if (!coin || !did) return;
		let live = true;
		const load = () =>
			fetchEvmPayoutGas(did, coin, gasLimit).then((g) => {
				if (live) payoutGas = g;
			});
		load();
		const timer = setInterval(load, 30_000);
		return () => {
			live = false;
			clearInterval(timer);
		};
	});
	const payoutLine = $derived(
		evmPayout?.minOut != null
			? payoutArrival(evmPayout.minOut, evmPayout.proofFee, payoutGas)
			: null
	);

	/**
	 * What reaches Ethereum, for the card's own rows and for Review (FX-1).
	 *
	 * `payoutLine` above answers it for the minimum, and only inside Advanced.
	 * The headline said the swap's output instead: on 12-16 a 6 HBD swap showed
	 * 3.507871 USDC and 2.87382 arrived, the 0.15 proving fee and 0.484051 gas
	 * having been stated nowhere a default-layout reader looks.
	 */
	const payoutView = $derived.by(() => {
		if (!evmPayout || !swapResult) return null;
		const expected = payoutArrival(Number(shownExpectedOutput), evmPayout.proofFee, payoutGas);
		const least = payoutArrival(Number(shownMinAmountOut), evmPayout.proofFee, payoutGas);
		return {
			proofFee: evmPayout.proofFee,
			gas: expected.gas,
			/** null while the gas is not priced: then only `sent` is known. */
			arrives: expected.arrives,
			sent: expected.sent,
			minArrives: least.arrives,
			minSent: least.sent
		};
	});
	/** The card's rows for `payoutView`, formatted (SwapFees `payout`). */
	const payoutRows = $derived.by(() => {
		const to = txState.to;
		if (!to || !swapResult) return null;
		const dec = to.coin.decimalPlaces;
		const unit = coinDisplayLabel(to.coin);
		const amt = (raw: number) => `${shortUnits(raw, dec)} ${unit}`;
		const usd = (raw: number | null) =>
			raw != null && toPriceUsdRaw > 0 ? usdApprox((raw / 10 ** dec) * toPriceUsdRaw) : null;
		if (payoutView) {
			const v = payoutView;
			return {
				chain: 'Ethereum',
				// No "less Ethereum gas" after the amount: the ETH network fee and
				// Total fee rows right below already say "+ gas" (owner 18.12).
				arrives: v.arrives != null ? `about ${amt(v.arrives)}` : amt(v.sent),
				arrivesUsd: usd(v.arrives),
				minArrives: v.minArrives != null ? amt(v.minArrives) : amt(v.minSent),
				minArrivesUsd: usd(v.minArrives)
			};
		}
		// A Bitcoin payout loses the miner fee on the way out, as Review says:
		// the card's output and minimum were the swap's, before it.
		if (isBtcPayout && btcPayoutFee) {
			const fee = btcPayoutFee;
			const range = (raw: number) => {
				const lo = Math.max(0, raw - fee.maxSats);
				const hi = Math.max(0, raw - fee.minSats);
				const text = `~${formatSmallUnits(BigInt(lo), dec)} - ${formatSmallUnits(BigInt(hi), dec)} ${unit}`;
				const ul = usd(lo);
				const uh = usd(hi);
				return { text, usd: ul && uh ? (ul === uh ? ul : `${ul} - ${uh.slice(2)}`) : null };
			};
			const exp = range(Number(shownExpectedOutput));
			const min = range(Number(shownMinAmountOut));
			return {
				chain: 'Bitcoin',
				arrives: exp.text,
				arrivesUsd: exp.usd,
				minArrives: min.text,
				minArrivesUsd: min.usd
			};
		}
		return null;
	});
	/**
	 * The fee rows under the expected output, as amounts in the payout asset
	 * and their total (owner 17.12; swapFeeRows). Review draws the same rows
	 * from the same figures.
	 */
	const feeRows = $derived.by(() => {
		const to = txState.to;
		if (!swapResult || !poolFees || !to) return null;
		let network: PayoutNetworkFee | null = null;
		const limit = feeLimit?.units;
		if (payoutView)
			network = { kind: 'eth', proof: payoutView.proofFee, gas: payoutView.gas, limit };
		else if (isBtcPayout)
			network = btcPayoutFee
				? { kind: 'btc', low: btcPayoutFee.minSats, high: btcPayoutFee.maxSats, limit }
				: { kind: 'btc-pending', limit };
		return swapFeeRows({
			protocol: poolFees.protocol,
			slip: poolFees.slip,
			poolOutput: swapResult.expectedOutput,
			alteraFeeBps: swapPaysAlteraFee() ? ALTERA_FEE_BPS : 0,
			network,
			decimals: to.coin.decimalPlaces,
			unit: coinDisplayLabel(to.coin),
			usdPerUnit: toPriceUsdRaw
		});
	});
	/**
	 * FX-4: a Bitcoin payout the bridge cannot send. The BTC mapping contract
	 * takes the miner fee out of the amount and refuses what is left at or under
	 * Bitcoin's dust line (utxo-mapping handlers.go planUnmap: "amount too small
	 * to cover fees"), so such a swap is signed and then fails on chain; one paid
	 * from another chain comes back only through a refund. The card's minimum
	 * (547 sats) was compared BEFORE the fee: 10 HIVE quoted 570 sats, Review was
	 * enabled and showed ~250-426 sats arriving.
	 *
	 * Refused only when even the cheapest build (one input, the estimate's
	 * `minSats`) leaves dust: then it fails for certain. The contract's fee
	 * rate is read as Review reads it (btcFeeEstimate.ts), every minute.
	 */
	const BTC_DUST_SATS = 546;
	const isBtcPayout = $derived(
		txState.to?.coin.value === Coin.btc.value &&
			txState.to?.network.value === Network.btcMainnet.value
	);
	let btcPayoutFee = $state<BtcFeeEstimate | null>(null);
	$effect(() => {
		if (!isBtcPayout) {
			btcPayoutFee = null;
			return;
		}
		let live = true;
		const load = () =>
			estimateBtcUnmapFee().then((est) => {
				if (live) btcPayoutFee = est;
			});
		load();
		const timer = setInterval(load, 60_000);
		return () => {
			live = false;
			clearInterval(timer);
		};
	});
	const btcPayoutBelowDust = $derived.by(() => {
		if (!isBtcPayout || !swapResult || !btcPayoutFee) return false;
		return Number(shownMinAmountOut) - btcPayoutFee.minSats <= BTC_DUST_SATS;
	});

	/** The most the payout may pay in fees: shown with the fee, signed as max_fee
	 *  (payoutFeeLimit). Set from the least the swap pays out. */
	const feeLimit = $derived.by(() => {
		const to = txState.to;
		if (!to || !swapResult) return null;
		const least = Number(shownMinAmountOut);
		if (evmPayout) {
			return payoutFeeLimit({
				coin: to.coin,
				amount: least - evmPayout.proofFee,
				...gasForLimit(payoutGas),
				usdPerUnit: toPriceUsdRaw
			});
		}
		if (!isBtcPayout) return null;
		return payoutFeeLimit({
			coin: to.coin,
			amount: least,
			fee: btcPayoutFee?.maxSats ?? null,
			usdPerUnit: toPriceUsdRaw
		});
	});
	$effect(() => {
		const l = feeLimit ?? undefined;
		if (txState.payoutFeeLimit?.maxFee !== l?.maxFee) txState.payoutFeeLimit = l;
	});

	// Review reads the same gas the card shows (it has no fetch of its own).
	$effect(() => {
		const g = evmPayout && payoutGas.status === 'priced' ? payoutGas.fee : undefined;
		if (txState.evmPayoutGas !== g) txState.evmPayoutGas = g;
	});

	/**
	 * True when the input amount exceeds 50% of the relevant pool's input-side
	 * reserve. The contract hard-caps swaps at this threshold; any transaction
	 * beyond it will be rejected on-chain, so we block submission here.
	 * For two-hop routes we check both pools: the direct input vs pool1, and
	 * the estimated intermediate amount vs pool2's input reserve.
	 */
	let exceedsPoolDepth = $derived.by(() => {
		const fromCoin = txState.from;
		const toCoin = txState.to;
		const fromAmount = txState.fromAmount;
		if (!fromCoin || !toCoin || !fromAmount || fromAmount === '0') return false;

		const fromAmountInt = new CoinAmount(fromAmount, fromCoin.coin).amount;
		if (!Number.isFinite(fromAmountInt) || fromAmountInt <= 0) return false;

		return exceedsPoolDepthForRoute(BigInt(fromAmountInt), swapRoute);
	});

	/** The amount buys nothing once the fees are off (10 3SP is worth about
	 *  0.001 HBD): Review is held by `swapFieldsValid`, and the card said
	 *  nothing about why (owner 17.12). */
	const quoteGivesNothing = $derived(
		!!swapResult &&
			!!txState.to &&
			!!txState.fromAmount &&
			txState.fromAmount !== '0' &&
			(!txState.toAmount || txState.toAmount === '0') &&
			!exceedsPoolDepth
	);
	/** The least Sell that gets something once every fee is off, through the
	 *  same pool math as the quote: 1 3SP into LASSECASH is 0.0001 HBD after
	 *  the first hop, so the card showed "Expected output 0.00000000
	 *  LASSECASH" and a row of zero fees (owner 17.12). Null when the pool
	 *  would run out first. */
	const smallestPayingInput = $derived.by(() => {
		const route = swapRoute;
		const from = txState.from;
		if (!quoteGivesNothing || !route || !from) return null;
		const paysFee = swapPaysAlteraFee();
		const out = (x: bigint) => {
			const r = calculateRouteSwap(x, route, slippageBps).expectedOutput;
			return paysFee ? applyAlteraFeeBig(r) : r;
		};
		const start = new CoinAmount(txState.fromAmount, from.coin).amount;
		let lo = BigInt(Number.isFinite(start) && start > 0 ? Math.floor(start) : 0);
		let hi = lo > 0n ? lo * 2n : 1n;
		for (let i = 0; out(hi) <= 0n; i++) {
			if (i > 64 || exceedsPoolDepthForRoute(hi, route)) return null;
			lo = hi;
			hi *= 2n;
		}
		while (hi - lo > 1n) {
			const mid = (lo + hi) / 2n;
			if (out(mid) > 0n) hi = mid;
			else lo = mid;
		}
		return new CoinAmount(Number(hi), from.coin, true);
	});

	// Combined: enable button when swap fields valid, destination valid, not same coin, has balance,
	// and pool-based swap calc has completed (swapResult non-null). Without swapResult the fee
	// details aren't available and the tx would be built with stale/missing min_amount_out.
	$effect(() => {
		if (!isActive) return;
		editStage(
			swapFieldsValid &&
				destValid &&
				!sameCoinError &&
				!insufficientBalance &&
				// The wallet the source is paid from is not the login yet (Hive,
				// EVM or Bitcoin). The card says to connect it; Review waits.
				!sourceBlocked &&
				!exceedsPoolDepth &&
				!evmPayout?.belowMin &&
				!btcPayoutBelowDust &&
				!paySideBelowMin &&
				// The bridge would refuse it; the Buy side says why.
				!evmDepositRefusal &&
				// A Buy amount the pools cannot give leaves Sell where it was:
				// Review would sign that older swap, not what Buy shows.
				!(drivenBy === 'buy' && buyUnreachable) &&
				!!swapResult
		);
	});

	let { assetOptions, networkOptions } = $state<ReturnType<typeof solveNetworkConstraints>>({
		assetOptions: [],
		networkOptions: []
	});
	$effect(() => {
		const { assetOptions: newAssetOptions, networkOptions: newNetworkOptions } =
			solveNetworkConstraints(
				txState.rail,
				getFromOption(txState.from?.coin.value),
				txState.to?.network,
				auth.value?.did,
				txState.from?.network,
				true
			);
		if (!optionsEqual(newAssetOptions, assetOptions)) {
			assetOptions = newAssetOptions;
		}
		if (!optionsEqual(newNetworkOptions, networkOptions)) {
			networkOptions = newNetworkOptions;
		}
	});

	$effect(() => {
		// FROM auto selection
		if (!txState.from && assetOptions.length > 0) {
			const btcOption = assetOptions.find(
				(opt) => opt.coin.value === Coin.btc.value && !opt.disabled
			);
			const firstAvailable = assetOptions.find((opt) => !opt.disabled);
			const fromOpt = btcOption ?? firstAvailable;
			if (fromOpt) {
				txState.from = { coin: fromOpt.coin, network: Network.magi };
			}
		}

		// TO auto selection, update only if value changes!
		const visibleToObjs = toAssetObjs.filter((obj) => {
			const coinDef = Object.values(Coin).find((c) => c.value === obj.value);
			if (!coinDef) return false;
			const bal = getBalanceSmallestUnits($accountBalance, coinDef, Network.magi);
			return bal > 0.001;
		});
		if (!txState.to) {
			let nextToCoin: (typeof swapOptions.to)[number] | undefined;
			let nextToNetwork: Network | undefined;
			if (visibleToObjs.length > 0) {
				const hiveTo = visibleToObjs.find((obj) => obj.value === Coin.hive.value);
				const firstAvailableTo = visibleToObjs[0];
				if (hiveTo) {
					const swapTo = getToOption(Coin.hive.value);
					if (swapTo) {
						nextToCoin = swapTo;
						nextToNetwork = Array.isArray(swapTo.networks) ? swapTo.networks[0] : undefined;
					}
				} else if (firstAvailableTo) {
					const swapTo = getToOption(firstAvailableTo.value);
					if (swapTo) {
						nextToCoin = swapTo;
						nextToNetwork = Array.isArray(swapTo.networks) ? swapTo.networks[0] : undefined;
					}
				}
			} else {
				nextToCoin = undefined;
				nextToNetwork = undefined;
			}
			// Block only entered when `to` is undefined, so the previous-value
			// comparison from the legacy code is no-op here — just set when we
			// have a complete next pair.
			if (nextToCoin && nextToNetwork) {
				txState.to = { coin: nextToCoin.coin, network: nextToNetwork };
			}
		}
	});

	// Same-coin error: show when from and to are the same asset
	let sameCoinError = $derived(
		txState.from && txState.to ? txState.from.coin.value === txState.to.coin.value : false
	);

	/**
	 * A swap paid from an Ethereum wallet that the bridge would refuse: where it
	 * can settle, and whether a USDC deposit's 128 bytes hold its instruction.
	 * The same builder Review signs with (`buildEvmSwapInstruction`), asked on
	 * the card. The 17.12 drive opened Review on ETH from Ethereum to BTC on
	 * Bitcoin, and on USDC to ETH on Magi for a 0x receiver, and only the Swap
	 * button there was shut.
	 */
	const evmDepositRefusal = $derived.by(() => {
		const from = txState.from;
		const to = txState.to;
		if (!from || !to || from.network.value !== Network.ethMainnet.value) return undefined;
		if (from.coin.value !== Coin.eth.value && from.coin.value !== Coin.usdc.value) {
			return undefined;
		}
		// Said already, on the field that caused it.
		if (sameCoinError || sourceBlocked) return undefined;
		const build = (recipient: string, minAmountOut: string) =>
			buildEvmSwapInstruction({
				recipient,
				fromCoin: from.coin.value,
				channel: from.coin.value === Coin.usdc.value ? 'deposit_recipient' : 'calldata',
				toCoin: to.coin.value,
				toNetwork: to.network.value,
				minAmountOut
			});
		// Where it can settle: the chain rules come before the receiver and the
		// floor are read, so a receiver and floor that pass ask only that.
		const onEth = to.network.value === Network.ethMainnet.value;
		const onBtc = to.network.value === Network.btcMainnet.value;
		const rule = build(
			onEth
				? '0x0000000000000000000000000000000000000001'
				: onBtc
					? isVscTestnet()
						? 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'
						: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'
					: 'abc',
			'1'
		);
		if (!rule.ok) return rule.error;
		// The rest needs the real receiver and floor. Until both are there the
		// field and the quote say what is missing.
		if (!destValid || !txState.minAmountOut) return undefined;
		const real = build(destAddress.trim(), txState.minAmountOut);
		return real.ok ? undefined : real.error;
	});

	// Insufficient balance: check if from amount exceeds available balance.
	// Custom tokens aren't in `accountBalance` (a fixed struct of native
	// assets), so read them from their own store — the same source as
	// `maxAmount` and the "Balance:" line. Reading `accountBalance` for them
	// always gave 0, which blocked every swap FROM a custom token.
	let insufficientBalance = $derived.by(() => {
		const from = txState.from;
		const fromAmount = txState.fromAmount;
		if (!from || !fromAmount || fromAmount === '0') return false;
		// BTC on Bitcoin, paid by an account that is not a Bitcoin wallet login:
		// there is no balance here to check. The swap is funded by sending BTC to
		// an address the mapping bot issues, from any wallet or exchange, so the
		// app cannot see — and must not gate on — what the sender holds. Gating on
		// it is what made this source a dead end for a Hive or EVM login: the
		// balance read 0 and Review stayed disabled with no explanation.
		const btcFromL1 =
			from.coin.value === Coin.btc.value && from.network.value === Network.btcMainnet.value;
		const btcWalletLogin =
			auth.value?.provider === 'reown' && !!auth.value.did?.startsWith('did:pkh:bip122:');
		if (btcFromL1 && !btcWalletLogin) return false;
		// ETH paid from Ethereum (an EVM wallet login, #196): what pays is the
		// wallet's ETH on Ethereum, which `accountBalance` does not hold (it is the
		// Magi balance, so a wallet with no ETH on Magi read 0 and could never
		// swap). The deposit itself checks the wallet's balance and gas before
		// anything is signed (sendBridgeDepositFromWallet), as for BTC above.
		if (
			from.network.value === Network.ethMainnet.value &&
			(from.coin.value === Coin.eth.value || from.coin.value === Coin.usdc.value)
		)
			return false;
		// HIVE/HBD on Hive L1 before a Hive account is connected: the balance
		// that pays is that account's, and nobody has named it yet. `connectedBal`
		// reports 0 for a wallet login (currentBalance only fills it from a Hive
		// account), so gating on it would print "insufficient balance" about an
		// account the user has not chosen — over the prompt asking them to choose
		// one. The Hive-connect blocker holds Review instead.
		if (sourceBlocked) return false;
		const isCustom = customTokens.some((t) => t.symbol === from.coin.value);
		// A wallet balance that has not loaded, or whose read failed, is not
		// known, and unknown is not 0: the card said "Not enough BTC for amount
		// + 2000 sats fee" over a Bitcoin wallet holding 0.0397 BTC whose
		// on-chain read had not come back (17.12 drive). The store keeps a
		// failed read absent for this (currentBalance); the wallet itself
		// refuses an amount it cannot pay, before anything is signed.
		if (!isCustom && from.network.value !== Network.magi.value) {
			const known = (
				$accountBalance.connectedBal as Record<string, number | undefined> | undefined
			)?.[from.coin.value];
			if (typeof known !== 'number') return false;
		}
		const bal = isCustom
			? ($customTokenBalances.bal[from.coin.value] ?? 0)
			: getBalanceSmallestUnits($accountBalance, from.coin, from.network);
		if (bal <= 0) return true;
		const sendable =
			from.coin.value === Coin.btc.value && from.network.value === Network.btcMainnet.value
				? maxSendableSats(bal, $btcSendFeeReserve)
				: bal;
		const inputNum = new CoinAmount(fromAmount, from.coin).toNumber();
		const balNum = new CoinAmount(sendable, from.coin, true).toNumber();
		return inputNum > balNum;
	});

	const fromAssetObjs: AssetObject[] = $derived([
		{
			...Coin.btc,
			snippet: assetCard,
			snippetData: {
				fromOpt: { coin: Coin.btc, networks: [Network.magi] },
				net: Network.magi,
				size: 'medium'
			}
		},
		{
			...Coin.hive,
			snippet: assetCard,
			snippetData: {
				fromOpt: { coin: Coin.hive, networks: [Network.magi] },
				net: Network.magi,
				size: 'medium'
			}
		},
		{
			...Coin.hbd,
			snippet: assetCard,
			snippetData: {
				fromOpt: { coin: Coin.hbd, networks: [Network.magi] },
				net: Network.magi,
				size: 'medium'
			}
		},
		// ETH and USDC held on Magi (as the To list already offers them). send()
		// approves the router on the EVM bridge first, the way it approves BTC
		// on the BTC contract. Listed until their pool read settles, then only
		// if it found a pool: see `evmPoolsSettled`.
		...[Coin.eth, Coin.usdc]
			.filter((coin) => !evmPoolsSettled || swapAssets.has(coin.value))
			.map((coin) => ({
				...coin,
				snippet: assetCard,
				snippetData: {
					fromOpt: { coin, networks: [Network.magi] },
					net: Network.magi,
					size: 'medium'
				}
			}))
	]);
	const toAssetObjs: AssetObject[] = $derived(
		swapOptions.to
			// ETH/USDC drop off only once their pool read has settled without
			// finding a pool, as on the From side: an empty pool has no route and
			// the swap could not be quoted. Until then they are listed, so they
			// do not appear a few seconds into the page.
			.filter(
				(opt) => !isEvmBridgeCoin(opt.coin) || !evmPoolsSettled || swapAssets.has(opt.coin.value)
			)
			.map((opt) => ({
				...opt.coin,
				snippet: assetCard,
				snippetData: { fromOpt: opt, net: txState.to?.network, size: 'medium' }
			}))
	);

	/** Custom tokens as picker entries. Listed with every other token (owner
	 *  21.12): they used to sit behind a "Custom" chip that drilled into a list
	 *  of its own, which kept the row short but left a token nobody went
	 *  looking for unswappable in practice. Offered with Advanced off as well —
	 *  Magi is the only chain they have, so the switch cannot make them
	 *  mainnet-first, only unreachable (`isCustomToken`). */
	const customAssetObjs: AssetObject[] = $derived(
		customAssetOptions.map((opt) => ({
			...opt.coin,
			snippet: assetCard,
			snippetData: { fromOpt: opt, net: Network.magi, size: 'medium' }
		}))
	);

	// Only the from coin for the amount input – no dropdown; from is changed only via the left card.
	let amountInputCoinOpts: CoinOnNetwork[] = $derived(txState.from ? [txState.from] : []);

	let inputAmount = $state(new CoinAmount(0, Coin.unk));
	$effect(() => {
		if (!txState.from) return;
		if (inputAmount.coin.value === txState.from.coin.value) {
			const amt = inputAmount.toAmountString();
			if (amt !== txState.fromAmount) txState.fromAmount = amt;
		} else {
			// A late answer must not overwrite a newer amount or a newer coin: it
			// would set the amount the swap takes, not the one in the box.
			const from = inputAmount;
			const target = txState.from.coin;
			from.convertTo(target, Network.lightning).then((amt) => {
				if (inputAmount !== from || txState.from?.coin.value !== target.value) return;
				if (txState.fromAmount !== amt.toAmountString()) {
					txState.fromAmount = amt.toAmountString();
				}
			});
		}
	});

	$effect(() => {
		if (!txState.to) return;
		// When pool-based swap calc is active, it sets toAmount directly
		// (even when expectedOutput is 0 — e.g. amount exceeds pool reserves)
		if (swapResult) return;
		if (inputAmount.coin.value === txState.to.coin.value) {
			const amt = inputAmount.toAmountString();
			if (amt !== txState.toAmount) txState.toAmount = amt;
		} else {
			inputAmount.convertTo(txState.to.coin, Network.lightning).then((amt) => {
				// Discard stale exchange-rate estimate if pool calc resolved while we waited
				if (swapResult) return;
				if (txState.toAmount !== amt.toAmountString()) {
					txState.toAmount = amt.toAmountString();
				}
			});
		}
	});

	// TO field: a CoinAmount from the calculated toAmount, for the AmountInput.
	const outputAmount = $derived.by(() => {
		const toCoin = txState.to?.coin ?? Coin.unk;
		const raw = txState.toAmount;
		const fromEmpty = !txState.fromAmount || txState.fromAmount === '0';
		if (raw && raw !== '0' && !fromEmpty) return new CoinAmount(raw, toCoin);
		return new CoinAmount(0, toCoin);
	});
	const toAmountCoinOpts: CoinOnNetwork[] = $derived(txState.to ? [txState.to] : []);

	/**
	 * The Buy amount can be typed too (owner 17.12): the Sell amount is then
	 * worked out from it. The swap itself stays exact-in, as the router and
	 * the bridges take it: Sell is set to the smallest amount whose quote,
	 * after the OsaSwap fee where it is charged, is at least what was typed, so
	 * the expected output is never under the typed figure. While Buy is the
	 * side typed, a pool refresh re-solves Sell and Buy stays as typed.
	 * Typing in Sell, or changing either token, hands control back to Sell.
	 */
	let drivenBy: 'sell' | 'buy' = $state('sell');
	let buyTyped: CoinAmount<Coin> | null = $state(null);
	/** What was typed in Buy needs more than the pools take in one swap. */
	let buyUnreachable = $state(false);
	/** The Sell amount last set from Buy, to tell it from one typed in Sell. */
	let inputFromBuy: CoinAmount<Coin> | null = null;

	/** Buy is typeable for a pool swap only: a move of the same asset, or a
	 *  pair with no route yet, has nothing to solve. */
	const buyEditable = $derived(
		!!txState.from &&
			!!txState.to &&
			!!swapRoute &&
			txState.from.coin.value !== txState.to.coin.value &&
			swapAssets.has(txState.from.coin.value) &&
			swapAssets.has(txState.to.coin.value)
	);

	/** At most this many decimals in the Buy box: ETH's 18 ran into the token
	 *  button (owner 17.12). Rounded down, so it never shows more than the
	 *  quote; the rows below and Review keep every digit. */
	const BUY_DISPLAY_DECIMALS = 8;
	const buyShown = $derived.by(() => {
		const to = txState.to?.coin;
		if (drivenBy === 'buy' && buyTyped && to && buyTyped.coin.value === to.value) return buyTyped;
		const dec = outputAmount.coin.decimalPlaces;
		if (dec <= BUY_DISPLAY_DECIMALS || outputAmount.amount === 0) return outputAmount;
		const step = 10 ** (dec - BUY_DISPLAY_DECIMALS);
		return new CoinAmount(Math.floor(outputAmount.amount / step) * step, outputAmount.coin, true);
	});

	/** The Buy box's own writes. AmountInput also writes on a token change, so
	 *  only an edit made while the box has focus counts as typed. */
	function onBuyEdit(v: CoinAmount<Coin>) {
		const to = txState.to?.coin;
		if (!to || v.coin.value !== to.value || !buyEditable) return;
		const active = typeof document !== 'undefined' ? document.activeElement : null;
		if (!active?.closest('.swap-section.buy')) return;
		if (drivenBy === 'buy' && buyTyped?.toAmountString() === v.toAmountString()) return;
		drivenBy = 'buy';
		buyTyped = v;
	}

	/** Anything that sets Sell other than the line below (typing, Max, a
	 *  token change, the flip) hands control back to Sell. */
	$effect(() => {
		const a = inputAmount;
		untrack(() => {
			if (a === inputFromBuy || drivenBy === 'sell') return;
			drivenBy = 'sell';
			buyTyped = null;
			buyUnreachable = false;
		});
	});
	$effect(() => {
		void txState.from?.coin.value;
		void txState.to?.coin.value;
		untrack(() => {
			if (drivenBy === 'sell') return;
			drivenBy = 'sell';
			buyTyped = null;
			buyUnreachable = false;
		});
	});

	/**
	 * The smallest input whose shown output reaches `target`, or null when the
	 * pools cannot give that much within the card's depth limit (half a pool
	 * per hop, `exceedsPoolDepthForRoute`). Below that limit the output only
	 * grows with the input, so halving the range finds it.
	 */
	function minInputFor(target: bigint, out: (x: bigint) => bigint, route: SwapHop[]) {
		if (target <= 0n) return 0n;
		let lo = 0n;
		let hi = 1n;
		for (let i = 0; out(hi) < target; i++) {
			if (i > 128 || exceedsPoolDepthForRoute(hi, route)) return null;
			lo = hi;
			hi *= 2n;
		}
		while (hi - lo > 1n) {
			const mid = (lo + hi) / 2n;
			if (out(mid) >= target) hi = mid;
			else lo = mid;
		}
		return hi;
	}

	$effect(() => {
		// Not behind an open review: more would be paid than was reviewed.
		if (drivenBy !== 'buy' || !buyTyped || !isActive) return;
		const from = txState.from;
		const to = txState.to;
		const route = swapRoute;
		const typed = buyTyped;
		if (!from || !to || !route || typed.coin.value !== to.coin.value) return;
		// Paid from Ethereum, the bridge keeps this much before it swaps the rest.
		const proofFee = paysDepositProofFee(from.coin.value, from.network.value)
			? depositProofFee(from.coin.value, $evmProofFee)
			: 0;
		untrack(() => {
			const feeOn = swapPaysAlteraFee();
			const out = (x: bigint) => {
				const r = calculateRouteSwap(x, route, slippageBps).expectedOutput;
				return feeOn ? applyAlteraFeeBig(r) : r;
			};
			const x = minInputFor(BigInt(Math.round(typed.amount)), out, route);
			buyUnreachable = x === null;
			if (x === null) return;
			const next = new CoinAmount(Number(x) + (x > 0n ? proofFee : 0), from.coin, true);
			if (
				inputAmount.coin.value === from.coin.value &&
				inputAmount.toAmountString() === next.toAmountString()
			)
				return;
			inputFromBuy = next;
			inputAmount = next;
		});
	});

	let fromPriceUsdRaw = $state(0);
	let toPriceUsdRaw = $state(0);
	let pricesFailed = $state(false);
	// Unrounded per-unit prices: a 1-unit CoinAmount converted to USD rounds to
	// whole cents, so a custom token (LASSECASH ≈ $0.0007) read $0 and its
	// "≈ $" line never showed.
	$effect(() => {
		if (txState.from) {
			usdPerUnit(txState.from.coin)
				.then((usd) => {
					fromPriceUsdRaw = usd;
					pricesFailed = false;
				})
				.catch(() => {
					pricesFailed = true;
				});
		}
		if (txState.to) {
			usdPerUnit(txState.to.coin)
				.then((usd) => {
					toPriceUsdRaw = usd;
					pricesFailed = false;
				})
				.catch(() => {
					pricesFailed = true;
				});
		}
	});

	let minAmount: CoinAmount<Coin> | undefined = $state();
	$effect(() => {
		const amt =
			txState.from?.coin.value === Coin.btc.value
				? new CoinAmount(0.00000001, Coin.btc)
				: undefined;
		untrack(() => {
			if (minAmount?.coin.value !== amt?.coin.value || minAmount?.toNumber() !== amt?.toNumber()) {
				minAmount = amt;
			}
		});
	});

	// Max balance for the selected from coin. Depends on the source
	// network: Magi reads from `$accountBalance.bal`, Hive Mainnet
	// reads from `$accountBalance.connectedBal` (the L1 account
	// snapshot populated by aioha).
	/**
	 * The balance of the source asset, or `undefined` when it is not KNOWN
	 * yet — the two were conflated, so a zero balance hid both the "Balance:"
	 * line and the Max button and the card showed no numbers at all (L5).
	 * Zero is an answer; only an unloaded balance is not.
	 *
	 * `maxSendable` below is what the Max button uses, and it still goes
	 * `undefined` when a BTC balance cannot cover its own miner fee.
	 */
	const maxAmount: CoinAmount<Coin> | undefined = $derived.by(() => {
		const from = txState.from;
		if (!from) return undefined;
		// Not known rather than zero: see `insufficientBalance`. A wallet login
		// has no Hive account yet, and `connectedBal.hive` is a hardcoded 0 for
		// one — showing "Balance: 0 HIVE" and a Max button that fills in nothing
		// states a fact about an account that has not been named.
		if (sourceBlocked) return undefined;
		const coinValue = from.coin.value;
		// BTC on Bitcoin is the wallet's on-chain balance (connectedBal), as for
		// Hive L1; reading the Magi-mapped balance here showed one balance and
		// checked another (insufficientBalance reads the wallet).
		//
		// Ethereum Mainnet is the same case and was missing from this list, so
		// ETH (and now USDC) paid FROM Ethereum fell through to `bal` -- the
		// MAGI-held balance -- and the card read "Balance: 0 ETH" over a picker
		// that had just shown the wallet's real 0.00874... on the same screen.
		// `getBalanceSmallestUnits` (currentBalance.ts) already had eth_mainnet;
		// this is a second copy of that rule and only the first one was fixed.
		if (
			from.network.value === Network.hiveMainnet.value ||
			from.network.value === Network.btcMainnet.value ||
			from.network.value === Network.ethMainnet.value
		) {
			const connected = $accountBalance.connectedBal;
			if (!connected) return undefined;
			const bal = connected[coinValue as keyof typeof connected];
			if (bal == null || typeof bal !== 'number') return undefined;
			return new CoinAmount(Math.max(0, bal), from.coin, true);
		}
		// Custom tokens aren't in `accountBalance` — it's a fixed struct of
		// native assets — so swapping FROM one would otherwise show no balance
		// and no Max.
		if (customTokens.some((t) => t.symbol === coinValue)) {
			const raw = $customTokenBalances.bal[coinValue] ?? 0;
			return new CoinAmount(Math.max(0, raw), from.coin, true);
		}
		const key = coinValue as keyof AccountBalance;
		const bal = $accountBalance.bal?.[key];
		if (bal == null || typeof bal !== 'number') return undefined;
		return new CoinAmount(Math.max(0, bal), from.coin, true);
	});

	// A BTC send from the wallet must leave room for its miner fee: asking the
	// wallet for the whole balance fails there (Leather: InsufficientFunds).
	const paysBitcoinFee = $derived(
		txState.from?.coin.value === Coin.btc.value &&
			txState.from?.network.value === Network.btcMainnet.value
	);
	/**
	 * HBD drawn from the Magi balance cannot be swapped to the last milli.
	 *
	 * The input rides in on a `transfer.allow` intent, and before that pull the
	 * node reserves the call's `rc_limit` minus the unfrozen part of the free RC
	 * allowance out of the caller's HBD. So while the allowance is spent, the
	 * top of the balance is unreachable: Max used to offer the whole of it and
	 * the swap came back `insufficient balance` with the HBD plainly on screen
	 * — the same failure a pool deposit had, which `maxHbdForPoolDeposit` fixed
	 * on that card.
	 *
	 * HBD on HIVE is not this case: it is deposited in the same transaction and
	 * the Hive balance is what caps it.
	 */
	const drawsHbdFromMagi = $derived(
		txState.from?.coin.value === Coin.hbd.value &&
			txState.from?.network.value !== Network.hiveMainnet.value
	);
	const maxSendable = $derived.by(() => {
		if (!maxAmount) return maxAmount;
		if (drawsHbdFromMagi) {
			const bal = $accountBalance.bal;
			// No RC reading yet: offer the balance, as before. The send path sizes
			// the call again against fresh numbers and refuses with a figure.
			if (!bal || bal.resource_credits == null) return maxAmount;
			const cap = maxHbdForSwap(
				Number(bal.resource_credits),
				Number(bal.hbd ?? 0),
				txState.to && !isNativeAsset(txState.to.coin.value)
					? SWAP_HBD_CUSTOM_MIN_RC
					: SWAP_HBD_MIN_RC
			);
			return new CoinAmount(Math.max(0, Math.min(maxAmount.amount, cap)), maxAmount.coin, true);
		}
		if (!paysBitcoinFee) return maxAmount;
		const sats = maxSendableSats(maxAmount.amount, $btcSendFeeReserve);
		return sats > 0 ? new CoinAmount(sats, maxAmount.coin, true) : undefined;
	});

	/**
	 * Why "Review swap" is disabled, when nothing else on screen says so.
	 *
	 * The button just greyed out and the reader had to guess which of six
	 * gates was unmet (L4). The three that already render their own inline
	 * error — same coin, insufficient balance, pool depth — return
	 * `undefined` here on purpose: the card should gain a reason, not a
	 * second copy of one it already gave. That is also why this is not simply
	 * a list of every failing condition.
	 */
	const reviewBlocker = $derived.by(() => {
		if (!txState.from || !txState.to) return 'Pick the asset to swap and the one to receive.';
		if (!txState.fromAmount || txState.fromAmount === '0') return 'Enter an amount to swap.';
		// Already explained inline, on the field that caused it. The Hive-connect
		// prompt sits under "You pay" and names its own way out, so it belongs in
		// this list rather than being restated under the button.
		if (
			sameCoinError ||
			insufficientBalance ||
			exceedsPoolDepth ||
			sourceBlocked ||
			evmDepositRefusal ||
			(drivenBy === 'buy' && buyUnreachable)
		)
			return undefined;
		if (!destAddress.trim()) {
			// The field is on the card in both layouts, so this is said next to
			// it rather than left to the press of Review.
			// Named for the chain it will settle on, not "an address": the
			// mainnet-to-mainnet default sends most new visitors straight here,
			// and what Hive wants is a username.
			return `Enter ${recipientHint(recipientTarget)} to receive the output.`;
		}
		// The existence check disables Review for a moment with nothing to show
		// for it, so it says so rather than looking stuck.
		if (hiveNameCheck?.state === 'checking') return 'Checking that Hive account…';
		if (!destValid) return undefined; // `destError` states the rule it broke.
		if (!swapResult) return 'Fetching a price for this pair…';
		return undefined;
	});

	/**
	 * What the swap is waiting for that the reader cannot see, because it lives
	 * inside Advanced.
	 *
	 * Advanced is off for a first-time visitor and holds the recipient field,
	 * so the mainnet-to-mainnet default can be one empty box away from ready
	 * with that box hidden — a disabled button and a line of text about an
	 * address nobody has been shown. Rather than opening the panel up front
	 * (which puts expert controls in front of everyone who never asked), the
	 * nav button stays live and reveals the panel when it is pressed.
	 *
	 * Only when nothing ELSE is outstanding: every other gate either has its
	 * own visible field or its own inline error, and revealing Advanced would
	 * answer a question the reader did not ask. `destAddress` is empty whenever
	 * the panel has never been open, so "not valid" cannot be the reason here —
	 * an address that was typed and is wrong keeps the panel open and says so.
	 */
	const advancedInputNeeded = $derived.by<'recipient' | undefined>(() => {
		if (advanced) return undefined;
		if (!swapFieldsValid || !swapResult) return undefined;
		if (sameCoinError || insufficientBalance || exceedsPoolDepth || sourceBlocked) {
			return undefined;
		}
		if (evmPayout?.belowMin || btcPayoutBelowDust || evmDepositRefusal) return undefined;
		// Only an EMPTY field. The field is on the card now, so a typed address
		// that is wrong is visible and says why: the button kept live over it
		// opened nothing (the 17.12 drive: "@lordbutterfly", a broken bc1 and a
		// bad 0x checksum all left "Review Swap" pressable).
		return destValid || destAddress.trim() ? undefined : 'recipient';
	});

	let destAddressInput = $state<HTMLTextAreaElement | undefined>();

	/** Put the cursor in the recipient field the swap is waiting for. It is on
	 *  the card in the simple layout too, so this no longer opens Advanced: a
	 *  basic swap to an address is not an expert one. */
	function revealAdvancedInput() {
		requestAnimationFrame(() => destAddressInput?.focus());
	}

	/**
	 * The machine disables its own button on `editStage(false)`, which is right
	 * for everything the card already shows. For the hidden-input case the
	 * press IS the way in, so this stage supplies the button instead. Cleared
	 * the moment the need goes away, which hands the button back.
	 */
	$effect(() => {
		const needed = isActive && advancedInputNeeded;
		customButtons = needed
			? { fwd: { label: 'Review Swap', action: revealAdvancedInput } }
			: undefined;
	});

	let dialogOpen = $state(false);
	let toggle = $state<(open?: boolean) => void>(() => {});
	let currentlyOpen: 'from' | 'to' = $state('from');

	/** The native catalog for the half being picked, searched and gated by what
	 *  it can actually be taken on. */
	const nativeChips: AssetObject[] = $derived(
		getFilteredTokens(currentlyOpen === 'from' ? fromAssetObjs : toAssetObjs).filter(pickable)
	);

	/** The Magi-only tokens, in their own section under the native ones (owner
	 *  21.12). Run through `pickable` like the native row above — which now
	 *  passes them with Advanced off too, since `selectableNetworks` and
	 *  `destNetworks` keep Magi for a custom token whatever the switch says
	 *  (`isCustomToken`). So the section is there either way, the pick works
	 *  either way, and the pick leaves the switch alone. */
	const magiTokenObjs: AssetObject[] = $derived(
		getFilteredTokens(customAssetObjs).filter(pickable)
	);

	/** Signed in, the section is a list with a balance on each row rather than a
	 *  row of chips (owner 21.12): a custom token is far less familiar than
	 *  HIVE or BTC, and "how much of this do I hold" is the question a reader
	 *  opens it with. Signed out there is no balance to show and no room earned,
	 *  so it stays chips. */
	const magiTokensAsList = $derived(auth?.status === 'authenticated');

	// ── Multi-step dialog state ──
	// Custom tokens are listed in the chip row with everything else (owner
	// 21.12), so there is no category to drill into: the only step below the
	// token list is the chain.
	let dialogStep = $state<'tokens' | 'source' | 'dest'>('tokens');
	const dialogBack = $derived(
		dialogStep === 'source' || dialogStep === 'dest'
			? () => {
					dialogStep = 'tokens';
					tempCoinOpt = undefined;
				}
			: undefined
	);
	let tempCoinOpt: AssetOption | undefined = $state();
	let tokenSearch = $state('');

	/**
	 * Open the picker on the chain step when the slot already holds an asset.
	 *
	 * Both slots are always filled — the card cannot be in a state where they
	 * are not — so "which asset" has an answer before the dialog opens, and
	 * asking it first meant re-picking the asset that was already there just to
	 * reach the chain. The chip row is on the chain step too, so changing the
	 * asset is still one tap; this only drops the tap that changed nothing.
	 *
	 * Falls back to the plain list when the asset has a single chain, which is
	 * the same rule the click path uses (`pickSourceNetwork`, `pickDestNetwork`
	 * take a lone network without a step): a one-item list is not a question.
	 */
	function openDialog(state: 'from' | 'to') {
		currentlyOpen = state;
		tokenSearch = '';
		const current =
			state === 'from'
				? findFromOption(txState.from?.coin.value)
				: findToOption(txState.to?.coin.value);
		const chains = current
			? state === 'from'
				? selectableNetworks(current)
				: destNetworks(current)
			: [];
		if (current && chains.length > 1) {
			tempCoinOpt = current;
			dialogStep = state === 'from' ? 'source' : 'dest';
		} else {
			tempCoinOpt = undefined;
			dialogStep = 'tokens';
		}
		toggle(true);
	}

	function closeDialog() {
		toggle(false);
		dialogStep = 'tokens';
		tokenSearch = '';
		tempCoinOpt = undefined;
	}

	function getFilteredTokens(tokens: AssetObject[]): AssetObject[] {
		if (!tokenSearch.trim()) return tokens;
		const s = tokenSearch.toLowerCase().trim();
		return tokens.filter(
			(t) => t.label.toLowerCase().includes(s) || t.value.toLowerCase().includes(s)
		);
	}

	/**
	 * The balance to print on a source card, or `undefined` when there is no
	 * balance to print — which is NOT the same as zero and must not render as
	 * one. A card shows a figure only for a chain we can actually read for this
	 * login: the Magi ledger always, a mainnet only when the connected wallet
	 * is on it and its read came back.
	 *
	 * Every mainnet used to print "0 available" — `connectedBal` had no eth or
	 * usdc field at all, and `btc` is filled only for a Reown Bitcoin wallet —
	 * so a MetaMask user with funds was shown a confident zero, and so was
	 * anyone looking at the BTC card, where the mapping bot is paid from a
	 * wallet we never see.
	 */
	function getNetworkBalance(coinValue: string, networkValue: string): string | undefined {
		// Custom tokens aren't in the `Coin` catalog and their balances aren't in
		// `accountBalance` (which is a fixed struct of native assets) — they come
		// from the indexer's per-contract rows instead.
		const customToken = customTokens.find((t) => t.symbol === coinValue);
		if (customToken) {
			if (networkValue !== Network.magi.value) return undefined;
			const raw = $customTokenBalances.bal[coinValue] ?? 0;
			if (raw <= 0) return '0';
			return new CoinAmount(raw, customTokenCoin(customToken), true).toPrettyAmountString();
		}

		const coinDef = Object.values(Coin).find((c) => c.value === coinValue);
		const pretty = (bal: number) =>
			new CoinAmount(bal, coinDef ?? Coin.unk, true).toPrettyAmountString();
		if (networkValue === Network.magi.value) {
			const bal = $accountBalance.bal?.[coinValue as keyof AccountBalance];
			// The Magi ledger is always readable, so here zero IS the answer.
			return typeof bal === 'number' && bal > 0 ? pretty(bal) : '0';
		}
		// Hive L1 before a Hive account is connected: `connectedBal` carries a
		// hardcoded `hive: 0, hbd: 0` for a wallet login (currentBalance fills
		// those two from a Hive account and nothing else does), so this card was
		// the one mainnet that DID print a confident zero — about an account the
		// user has not named yet.
		if (walletNeededToPay(networkValue, auth)) return undefined;
		const bal =
			$accountBalance.connectedBal?.[coinValue as keyof typeof $accountBalance.connectedBal];
		if (typeof bal !== 'number') return undefined;
		return bal > 0 ? pretty(bal) : '0';
	}

	function getNetworkDescription(networkValue: string): string {
		if (networkValue === Network.magi.value) return 'Magi Network balance';
		if (networkValue === Network.hiveMainnet.value) return 'Connected wallet';
		if (networkValue === Network.lightning.value) return 'Connected wallet';
		return 'External network';
	}

	/**
	 * Swap FROM ↔ TO via the arrow button.
	 * Only tokens swap — FROM gets the old TO token and keeps its own
	 * network source (user must re-pick via the dialog if they want a
	 * different source). TO network is owned by the destination effect.
	 */
	/**
	 * The flip takes each half's CHAIN with it, not just its asset (owner
	 * 19.12). Selling HIVE on Magi for BTC on Bitcoin flips to selling BTC on
	 * Bitcoin for HIVE on Magi — the chain switches change places with the
	 * pills above them, which is what the arrow looks like it does.
	 *
	 * It used to hand the incoming source the OUTGOING source's chain and leave
	 * the payout's chain alone, so both halves kept the chain of the asset that
	 * had just left them.
	 */
	function swapPositions() {
		if (!txState.from || !txState.to) return;
		const prevFrom = txState.from;
		const prevTo = txState.to;

		// The asset coming in from the Buy half brings the chain it was settling
		// on, as far as it can be paid from there.
		txState.from = {
			coin: prevTo.coin,
			network: flipChain(selectableNetworks, findFromOption, prevTo.coin.value, prevTo.network)
		};

		const toNet = flipChain(destNetworks, findToOption, prevFrom.coin.value, prevFrom.network);
		// `destNetworkChoice` is a standing preference, so it is only written
		// for an asset that HAS both chains — writing 'magi' for one that only
		// exists there would make every later session open on Magi
		// (`pickDestNetwork` makes the same point).
		if (mainnetSwapDest(prevFrom.coin.value).value !== Network.magi.value) {
			setDestNetworkChoice(toNet.value === Network.magi.value ? 'magi' : 'mainnet');
		}
		txState.to = { coin: prevFrom.coin, network: toNet };
	}

	/**
	 * The chain a flipped half lands on: the KIND of chain carries over, not
	 * the chain itself. Magi stays Magi, and a mainnet becomes the incoming
	 * coin's OWN mainnet — Bitcoin is not a chain HIVE is on, and handing it
	 * over unchanged is how "HIVE on the Bitcoin network" was built once, a
	 * pair `send()` cannot read as a swap, so Review signed a plain BTC
	 * transfer instead (H1).
	 *
	 * The offered lists do the rest: `selectableNetworks` and `destNetworks`
	 * both drop Magi with Advanced off (FX-6) for everything the switch gates,
	 * so a flip cannot land on a Magi the reader did not ask for, and both drop
	 * a chain the coin has not got. A custom token keeps Magi either way, which
	 * is what lets it be flipped at all.
	 */
	function flipChain(
		offered: (opt: AssetOption) => Network[],
		find: (value: string | undefined) => AssetOption | undefined,
		coinValue: string,
		prevNet: Network
	): Network {
		const opt = find(coinValue);
		const nets = opt ? offered(opt) : [];
		if (prevNet.value === Network.magi.value) {
			const magi = nets.find((n) => n.value === Network.magi.value);
			if (magi) return magi;
		}
		// Its own mainnet, or Magi when it has none (sHBD, a custom token).
		return nets.find((n) => n.value !== Network.magi.value) ?? nets[0] ?? Network.magi;
	}

	const canSwapPositions = $derived(!!(txState.from && txState.to));

	/**
	 * The networks the source step offers, which is also what the step-skipping
	 * count is computed from, so the two cannot drift apart.
	 *
	 * Filtered through `isOfferableSwapSource`, not just "not Lightning": a coin
	 * on a network it cannot be swapped from (HIVE on Bitcoin, sHBD on Hive L1)
	 * is not offered, so the user cannot reach Review with a pair that would
	 * have signed a plain transfer of the output asset.
	 *
	 * `isOfferableSwapSource` and not `isSelectableSource`: the latter is the
	 * gate `send()` must agree with, and BTC on Bitcoin and ETH on Ethereum are
	 * funded by routes that never reach `send()` — the mapping bot's deposit
	 * address and the bridge vault's calldata. Filtering the card through the
	 * send() gate hid both, which is what made the BTC deposit QR unreachable.
	 *
	 * And through `isSourceOffered`, which is the signed-in wallet's half of the
	 * same question: a reown login cannot sign on Hive L1, so that card is not
	 * offered to one. The two rules are independent — one is about the pair,
	 * one about the login — and the source step was offering sources the wallet
	 * could not pay from until both were applied here.
	 *
	 * `isSourceOffered` and not `canPayFrom`: with no login resolved yet it
	 * hides nothing, so the logged-out front door still offers HIVE and HBD on
	 * Hive. `canPayFrom` alone refuses every mainnet without a wallet to ask.
	 */
	/** The connected wallet's own asset as a source (`walletOwnSource`), from
	 *  this card's options, or undefined when it is not offered here. */
	function ownWalletSource(): { coin: Coin; network: Network } | undefined {
		const own = walletOwnSource(auth);
		const opt = own ? findFromOption(own.coin) : undefined;
		if (!own || !opt || !opt.networks.some((n) => n.value === own.network.value)) return undefined;
		if (txState.to?.coin.value === opt.coin.value) return undefined;
		return { coin: opt.coin, network: own.network };
	}

	function selectableNetworks(opt: AssetOption): Network[] {
		// Magi is gated for everything the switch covers, but not for a custom
		// token: that has nowhere else to be paid from (`isCustomToken`).
		const magiGated = !advanced && !isCustomToken(opt.coin.value);
		return opt.networks.filter(
			(n) =>
				isOfferableSwapSource(opt.coin.value, n.value) &&
				// A source another wallet pays is offered too, and says to
				// connect that wallet (owner 17.12). A Bitcoin-wallet login was
				// not offered ETH or USDC on Ethereum at all: the pick went
				// straight to Magi, where it holds nothing, with no word why.
				(isSourceOffered(n.value, auth) || !!walletNeededToPay(n.value, auth)) &&
				// Magi only with Advanced on (FX-6).
				(!magiGated || n.value !== Network.magi.value)
		);
	}

	// A source the wallet cannot pay from (kept from before a login switch)
	// moves to the wallet's own asset, else to the same coin on Magi.
	//
	// `mustMoveSourceToMagi`, not `canPayFrom`: this effect WRITES, and
	// SendSwap persists what it writes, so it must not fire on a login that has
	// not resolved yet (`{ status: 'pending' }`, no `value`) or the stored Hive
	// source of a Hive login is rewritten to Magi at every page load and saved
	// that way. See sourceNetworks.ts.
	$effect(() => {
		const from = txState.from;
		// Not one that says to connect its wallet (above): that is the answer.
		if (
			from &&
			mustMoveSourceToMagi(from.network.value, auth) &&
			!walletNeededToPay(from.network.value, auth)
		) {
			untrack(() => {
				txState.from = ownWalletSource() ?? { coin: from.coin, network: Network.magi };
			});
		}
	});

	/**
	 * Move to the network step, or skip it when there's nothing to choose.
	 * A custom token only exists on Magi, so that step would render a single
	 * card the user has to click to proceed — pure friction. Keyed on the
	 * network count rather than "is this custom", so a token that ever gains a
	 * second network gets the picker back automatically.
	 */
	function pickSourceNetwork(coinOpt: AssetOption) {
		const nets = selectableNetworks(coinOpt);
		if (nets.length === 1) {
			confirmFromSelection(coinOpt, nets[0]);
			return;
		}
		tempCoinOpt = coinOpt;
		dialogStep = 'source';
	}

	/**
	 * Where the OUTPUT can land for this asset: Magi, plus its mainnet when it
	 * has one. Read through `mainnetSwapDest`, which is the same rule the
	 * settlement toggle resolves with, so the picker and the toggle cannot
	 * disagree about what exists.
	 */
	function destNetworks(coinOpt: AssetOption): Network[] {
		const mainnet = mainnetSwapDest(coinOpt.coin.value);
		// A custom token settles on Magi whatever the switch says: it has no
		// mainnet form, and the switch does not gate it (`isCustomToken`).
		if (isCustomToken(coinOpt.coin.value)) return [Network.magi];
		// Without Advanced only the mainnet (FX-6); sHBD has none.
		if (!advanced) return mainnet.value === Network.magi.value ? [] : [mainnet];
		return mainnet.value === Network.magi.value ? [Network.magi] : [Network.magi, mainnet];
	}

	/** A token chip the picker can offer: one with a network to take it on. */
	function pickable(token: AssetObject): boolean {
		if (currentlyOpen === 'from') {
			const opt = findFromOption(token.value);
			return !!opt && selectableNetworks(opt).length > 0;
		}
		const opt = findToOption(token.value);
		return !!opt && destNetworks(opt).length > 0;
	}

	/**
	 * A GATED pair on Magi while Advanced is off: a stored pair from an earlier
	 * visit, a Magi-only output. It is moved off Magi (`leaveMagi`): the card
	 * never opens Advanced by itself (owner 17.12).
	 *
	 * A custom token on either half is not that pair. It is pickable with the
	 * switch off (`isCustomToken`), so finding one on Magi is the ordinary
	 * result of picking it — and dragging it off Magi would mean undoing the
	 * pick a tick after the dialog closed, which is the auto-switch over again
	 * with the opposite sign.
	 */
	const magiInPlay = $derived(
		(txState.from?.network.value === Network.magi.value &&
			!isCustomToken(txState.from?.coin.value)) ||
			destNetworkChoice === 'magi' ||
			(toIsMagiOnly && !isCustomToken(txState.to?.coin.value))
	);
	$effect(() => {
		if (!advanced && magiInPlay)
			untrack(() => {
				leaveMagi();
				setDestNetworkChoice('mainnet');
			});
	});

	/**
	 * The destination step, mirroring `pickSourceNetwork`.
	 *
	 * The picker used to pin every output to Magi and leave the chain to the
	 * settlement toggle — which lives in the Deliver To box, behind Advanced.
	 * So "swap to HIVE on Hive" could not be expressed without turning on an
	 * expert switch, though it is the ordinary thing to want (M9:
	 * mainnet-to-mainnet is the normal swap). Asking here costs a tap and
	 * matches the side above it.
	 *
	 * One network and it is taken without a step, as the source side does.
	 */
	function pickDestNetwork(coinOpt: AssetOption) {
		const nets = destNetworks(coinOpt);
		if (nets.length === 1) {
			// Magi-only asset. `destNetworkChoice` is deliberately NOT written:
			// it is a standing preference, and persisting 'magi' here would make
			// every later session open on the wrong default after one custom
			// token was selected. `resolveDestNetwork` pins this to Magi anyway.
			confirmToSelection(coinOpt, nets[0]);
			return;
		}
		tempCoinOpt = coinOpt;
		dialogStep = 'dest';
	}

	/**
	 * Take a destination network from the picker.
	 *
	 * Writes `destNetworkChoice` rather than the network itself: the settlement
	 * toggle reads that, and an effect derives `txState.to.network` from it, so
	 * setting the network directly would be overwritten on the next tick.
	 *
	 * A mainnet the signed-in login cannot be PAID on — ETH on Ethereum for a
	 * Hive account, say — needs an address typed, and that field lives in the
	 * Deliver To box. Picking such a network opens it, already switched to
	 * "Send to address": the alternative is a selection that silently resolves
	 * back to Magi with the reason hidden behind Advanced.
	 */
	function chooseDestNetwork(coinOpt: AssetOption, net: Network) {
		setDestNetworkChoice(net.value === Network.magi.value ? 'magi' : 'mainnet');
		confirmToSelection(coinOpt, net);
	}

	/** Change the settlement chain, from the picker or from the Buy switch. Who
	 *  is paid does not change with it: always the typed address. */
	function setDestNetworkChoice(choice: 'magi' | 'mainnet') {
		destNetworkChoice = choice;
	}

	/**
	 * The chains a half can be moved between, as the header switch wants them:
	 * mainnets first and Magi last, so the line reads "on [Hive|Magi]" with the
	 * normal swap (M9, mainnet to mainnet) on the left.
	 *
	 * `sort` is stable, so assets with two mainnets keep the order their option
	 * declares.
	 */
	function chainChoices(nets: Network[]): { value: string; label: string }[] {
		return [...nets]
			.sort(
				(a, b) => Number(a.value === Network.magi.value) - Number(b.value === Network.magi.value)
			)
			.map((n) => ({ value: n.value, label: chainName(n) ?? n.label }));
	}

	/**
	 * Advanced puts the chain switch on each half's header, where the chain text
	 * stands (owner 19.12): changing chain no longer means opening the picker
	 * and walking its two steps. The same lists the picker offers, so the two
	 * cannot disagree about what exists — and empty with Advanced off, which
	 * leaves the plain "on Hive" exactly as it was.
	 *
	 * One chain stays plain text: SwapAmountField only draws the switch for two
	 * or more, the same rule the picker's steps use.
	 */
	const fromChainChoices = $derived.by(() => {
		const from = txState.from;
		if (!advanced || !from) return [];
		const opt = findFromOption(from.coin.value);
		return opt ? chainChoices(selectableNetworks(opt)) : [];
	});
	const toChainChoices = $derived.by(() => {
		const to = txState.to;
		if (!advanced || !to) return [];
		const opt = findToOption(to.coin.value);
		return opt ? chainChoices(destNetworks(opt)) : [];
	});

	/** Move the source to another of its chains, keeping the asset. */
	function pickFromChain(value: string) {
		const from = txState.from;
		if (!from || from.network.value === value) return;
		const opt = findFromOption(from.coin.value);
		const net = opt && selectableNetworks(opt).find((n) => n.value === value);
		if (net) txState.from = { coin: from.coin, network: net };
	}

	/**
	 * Settle the output on another of its chains. This is what the "Settlement
	 * network" row below the card used to do, so it writes the same state:
	 * `destNetworkChoice`, which an effect turns into `txState.to.network`.
	 * Writing the network alone would be overwritten on the next tick.
	 */
	function pickToChain(value: string) {
		const to = txState.to;
		if (!to || to.network.value === value) return;
		const opt = findToOption(to.coin.value);
		const net = opt && destNetworks(opt).find((n) => n.value === value);
		if (!net) return;
		setDestNetworkChoice(net.value === Network.magi.value ? 'magi' : 'mainnet');
		txState.to = { coin: to.coin, network: net };
	}

	function selectToken(token: AssetObject) {
		// Picking a custom token does not touch Advanced (owner 21.12): the
		// switch is the reader's, and a pick that silently flips it also opens
		// Magi as a settlement chain, which is not what was asked for. It does
		// not need to — a custom token is offered and swappable with the switch
		// off (`isCustomToken`).

		// If the user picks the token already in the OTHER slot, swap tokens.
		const otherValue = currentlyOpen === 'from' ? txState.to?.coin.value : txState.from?.coin.value;

		if (otherValue && token.value === otherValue) {
			if (currentlyOpen === 'from') {
				// User is picking FROM and clicked the current TO token.
				// Move old FROM → TO (keep TO network), show network picker for new FROM.
				if (txState.from && txState.to) {
					txState.to = { coin: txState.from.coin, network: txState.to.network };
				}
				const coinOpt = findFromOption(token.value);
				if (!coinOpt) return;
				pickSourceNetwork(coinOpt);
			} else {
				// User is picking TO and clicked the current FROM token: that is
				// the flip, so it runs the flip rather than a second copy of it
				// that has to be kept in step (this one went on handing the new
				// source the old source's chain after the arrow stopped).
				swapPositions();
				closeDialog();
			}
			return;
		}

		const source = currentlyOpen === 'from' ? fromOptions : toOptions;
		const coinOpt = source.find((opt) => opt.coin.value === token.value);
		if (!coinOpt) return;
		tempCoinOpt = coinOpt;

		if (currentlyOpen === 'from') {
			// Show balance sources for the selected token — unless there's only
			// one, in which case take it and close.
			pickSourceNetwork(coinOpt);
		} else {
			// Ask which chain the output settles on, the same way the source
			// side asks which chain it is paid from.
			pickDestNetwork(coinOpt);
		}
	}

	function confirmFromSelection(coinOpt: AssetOption, network: Network) {
		txState.from = { coin: coinOpt.coin, network };
		closeDialog();
	}

	function confirmToSelection(coinOpt: AssetOption, network: Network) {
		txState.to = { coin: coinOpt.coin, network };
		closeDialog();
	}

	function coinDisplayLabel(coin: (typeof Coin)[keyof typeof Coin]): string {
		return coin.value === Coin.hive.value
			? getHiveAssetName()
			: coin.value === Coin.hbd.value
				? getHbdAssetName()
				: coin.label;
	}

	let toCoin = $derived(txState.to?.coin ?? Coin.unk);

	let priceImpactPct = $derived.by(() => {
		const fromCoinDef = txState.from;
		const toCoinDef = txState.to;
		const fromAmount = txState.fromAmount;
		if (!fromCoinDef || !toCoinDef || !fromAmount || fromAmount === '0') return 0;
		if (!swapResult || swapResult.expectedOutput <= 0n) return 0;
		const fromAmountInt = new CoinAmount(fromAmount, fromCoinDef.coin).amount;
		if (!Number.isFinite(fromAmountInt) || fromAmountInt <= 0) return 0;
		return priceImpactForRoute(BigInt(fromAmountInt), swapRoute);
	});
</script>

{#snippet tokenChips(tokens: AssetObject[], activeValue?: string)}
	<div class="token-chip-grid">
		{#each tokens as token (token.value)}
			{@const isFrom = token.value === txState.from?.coin.value}
			{@const isTo = token.value === txState.to?.coin.value}
			{@const isSelected = isFrom || isTo}
			{@const isActive = activeValue !== undefined && token.value === activeValue}
			<button
				class={['token-chip', { active: isActive, muted: isSelected && !isActive }]}
				onclick={() => selectToken(token)}
			>
				<img src={token.icon} alt={token.label} class="chip-icon" />
				<span>{coinDisplayLabel(token)}</span>
			</button>
		{/each}
	</div>
{/snippet}

<!-- Custom tokens sit under the native ones rather than mixed in with them
     (owner 21.12): they are Magi-only, far less familiar, and the heading says
     so once instead of every chip having to. Rendered by the caller rather than
     folded into one picker snippet, because the chain step puts its own section
     BETWEEN the two (owner 21.12): the chains belong to the asset highlighted
     in the chip row, and a Magi-tokens list standing between them read as the
     answer to a question the chips had just asked. -->
{#snippet magiTokenSection(activeValue?: string)}
	{#if magiTokenObjs.length > 0}
		<span class="dialog-section-label">Magi tokens</span>
		{#if magiTokensAsList}
			<!-- Pill-sized rows (owner 21.12): this is the chip row continued, not
			     a second kind of control, so it matches the chips above it. -->
			<div class="network-cards compact">
				{#each magiTokenObjs as token (token.value)}
					{@const meta = customTokens.find((t) => t.symbol === token.value)}
					<button
						class="network-card"
						class:in-use={token.value === activeValue}
						onclick={() => selectToken(token)}
					>
						<img src={token.icon} alt="" class="network-card-icon" />
						<div class="network-card-info">
							<span class="network-card-name">{token.label}</span>
							{#if meta && meta.name !== token.label}
								<span class="network-card-sub sm-caption">{meta.name}</span>
							{/if}
						</div>
						<div class="network-card-balance">
							<!-- Magi always has a readable figure, so this never falls back;
							     the `?? '0'` is here so the type cannot print "undefined"
							     if this list ever shows a mainnet. -->
							<span class="balance-amount"
								>{getNetworkBalance(token.value, Network.magi.value) ?? '0'}</span
							>
							<span class="balance-label sm-caption">available</span>
						</div>
					</button>
				{/each}
			</div>
		{:else}
			{@render tokenChips(magiTokenObjs, activeValue)}
		{/if}
	{/if}
{/snippet}

<Dialog bind:open={dialogOpen} bind:toggle back={dialogBack}>
	{#snippet title()}Select a token{/snippet}
	{#snippet content()}
		{#if dialogStep === 'tokens'}
			<!-- Step 1: Select a token -->
			<div class="dialog-content token-step">
				<div class="token-search-wrapper">
					<Search size={16} />
					<input bind:value={tokenSearch} placeholder="Search tokens..." />
				</div>
				<!-- The "ALL ASSETS" heading and the hint under it are gone (owner
				     21.12): nothing was ever listed below them on this step — the
				     balances they pointed at are on the chain step — so on a phone
				     they labelled an empty box that ran to the navigation bar. -->
				<span class="dialog-section-label">Native assets</span>
				{@render tokenChips(nativeChips)}
				{@render magiTokenSection()}
			</div>
		{:else if (dialogStep === 'source' || dialogStep === 'dest') && tempCoinOpt}
			<!-- Step 2: which chain. Paid FROM on the source side, settled ON on
			     the destination side — the same question asked of both halves,
			     so the chain is never something only Advanced can reach. -->
			{@const isDest = dialogStep === 'dest'}
			<div class="dialog-content">
				<!-- The search box vanished on this step, so switching to a
				     different asset meant going Back first — and the chips
				     above are already filtered by the same term. -->
				<div class="token-search-wrapper">
					<Search size={16} />
					<input bind:value={tokenSearch} placeholder="Search tokens..." />
				</div>
				<span class="dialog-section-label">Native assets</span>
				{@render tokenChips(nativeChips, tempCoinOpt.coin.value)}
				<span class="dialog-section-label">{isDest ? 'SETTLES ON' : 'PAID FROM'}</span>
				<div class="network-cards">
					{#each isDest ? destNetworks(tempCoinOpt) : selectableNetworks(tempCoinOpt) as net (net.value)}
						{@const magi = net.value === Network.magi.value}
						{@const inUse =
							net.value === (isDest ? destNetwork.value : txState.from?.network.value)}
						<button
							class="network-card"
							class:in-use={inUse}
							onclick={() =>
								isDest
									? chooseDestNetwork(tempCoinOpt!, net)
									: confirmFromSelection(tempCoinOpt!, net)}
						>
							<img src={tempCoinOpt.coin.icon} alt="" class="network-card-icon" />
							<div class="network-card-info">
								<!-- The destination names the chain outright. "Mainnet" is
								     enough on the source side, where the balance beside it
								     says which one; here there is no balance to read and
								     the chain is the whole decision. -->
								<span class="network-card-name">{magi ? 'Magi Network' : net.label}</span>
								{#if isDest}
									<span class="network-card-note sm-caption">
										{magi
											? 'Stays on Magi - instant, no withdrawal'
											: 'Paid to the address you enter'}
									</span>
								{/if}
							</div>
							{#if !isDest}
								{@const bal = getNetworkBalance(tempCoinOpt.coin.value, net.value)}
								{#if bal !== undefined}
									<div class="network-card-balance">
										<span class="balance-amount">{bal}</span>
										<span class="balance-label sm-caption">available</span>
									</div>
								{/if}
							{/if}
						</button>
					{/each}
				</div>
				{@render magiTokenSection(tempCoinOpt.coin.value)}
			</div>
		{/if}
	{/snippet}
</Dialog>

<div class="swap-layout">
	<!-- The owner's swap redesign (17.12): one card. Header with the slippage
	     button and Advanced; Sell and Buy with the flip arrow on their seam;
	     who gets paid; the rate line that opens into every fee row. Advanced
	     turns each half's chain text into a switch, which is where the
	     settlement network is chosen now (owner 19.12: the row that used to ask
	     it separately is gone — it asked about the Buy half from outside it).
	     Review stays the machine's own button, right under the card. -->
	<!-- osaswap accents: the window glow, and the wasp trail pointing at the
	     card, logged in or not (owner 18.12: "needs to be there"). -->
	<OsaGlow pointer>
		<section class="quick-swap-card" aria-labelledby="swap-card-title">
			<div class="card-head">
				<h2 class="card-title" id="swap-card-title">Swap</h2>
				<div class="card-tools">
					<button
						type="button"
						class={['slippage-btn', { open: slippageOpen }]}
						aria-expanded={slippageOpen}
						aria-controls="swap-slippage"
						aria-label="Max slippage {slippageText}"
						onclick={() => (slippageOpen = !slippageOpen)}
					>
						<SlidersHorizontal size={16} />
						<span>{slippageText}</span>
					</button>
					<label class="advanced-toggle">
						<input
							type="checkbox"
							checked={advanced}
							onchange={(e) => setAdvanced(e.currentTarget.checked)}
						/>
						Advanced
					</label>
				</div>
			</div>

			{#if slippageOpen}
				<div class="slippage-panel" id="swap-slippage">
					<span class="slippage-label">
						Max slippage
						<Hint
							size={14}
							label="About slippage"
							text="How far the price may move against you between signing and execution before the swap is cancelled instead. Too low and it fails; too high and you can be filled at a worse rate."
						/>
					</span>
					<SlippageControl bind:slippageBps />
				</div>
			{/if}

			<div class="amounts">
				<SwapAmountField
					label="Sell"
					variant="sell"
					hint="The asset leaving your wallet, and how much of it. Everything below updates from this amount."
					networkLabel={chainName(txState.from?.network)}
					networkChoices={fromChainChoices}
					activeNetwork={txState.from?.network.value}
					onPickNetwork={pickFromChain}
					balance={txState.from && maxAmount
						? `${maxAmount.toPrettyAmountString()} ${coinDisplayLabel(txState.from.coin)}`
						: undefined}
					coinIcon={txState.from?.coin.icon}
					coinLabel={txState.from ? coinDisplayLabel(txState.from.coin) : undefined}
					onPickToken={() => openDialog('from')}
					usd={inputAmountUsd !== null ? usdApprox(inputAmountUsd) : null}
					priceUnavailable={pricesFailed &&
						!!txState.from &&
						!!txState.fromAmount &&
						txState.fromAmount !== '0'}
					amount={fromAmountInput}
					amountText={txState.fromAmount}
					errors={fromErrors}
					notice={hiveSourceNeedsConnect || sourceNeedsWallet ? sourceNotice : undefined}
				/>

				<!-- On the seam between the two panels, as in the design. -->
				<div class="swap-toggle-wrapper">
					<button
						type="button"
						class={['swap-arrow-btn', { disabled: !canSwapPositions }]}
						disabled={!canSwapPositions}
						onclick={swapPositions}
						aria-label="Swap token positions"
					>
						<span class="arrow-icon arrow-single"><ArrowDown size={18} /></span>
						<span class="arrow-icon arrow-swap"><ArrowUpDown size={18} /></span>
					</button>
				</div>

				<SwapAmountField
					label="Buy"
					variant="buy"
					hint="The estimate at the current pool price, after fees. The exact amount is set when the swap executes - 'Min received' below is the floor you are protected to. You can type an amount here too: Sell is worked out from it."
					networkLabel={chainName(txState.to?.network)}
					networkChoices={toChainChoices}
					activeNetwork={txState.to?.network.value}
					onPickNetwork={pickToChain}
					coinIcon={txState.to?.coin.icon}
					coinLabel={txState.to ? coinDisplayLabel(txState.to.coin) : undefined}
					onPickToken={() => openDialog('to')}
					usd={expectedOutputUsd !== null && !(drivenBy === 'buy' && buyUnreachable)
						? usdApprox(expectedOutputUsd)
						: null}
					priceUnavailable={pricesFailed &&
						!!txState.to &&
						!!txState.toAmount &&
						txState.toAmount !== '0'}
					amount={toAmountInput}
					amountText={buyShown.toAmountString()}
					errors={toErrors}
					arrives={payoutRows && !btcPayoutBelowDust
						? `Arrives on ${payoutRows.chain}: ${payoutRows.arrives}`
						: null}
					notice={advanced && mainnetDestBlocked ? destBlockedNotice : undefined}
				/>
			</div>

			<!-- Who gets paid. The signed-in account opens in it where it is a
			     recipient: a Hive login's name on Hive mainnet or Magi (owner
			     19.12), a wallet login's address on Magi (owner 31.12). Every
			     payout leaving Magi for Bitcoin or Ethereum opens empty, as
			     17.12 set it. Nothing else fills it in, and what is typed is
			     never written over. -->
			<div class="recipient-field">
				<div class={['to-row', { invalid: !!destError }]}>
					<label class="to-label" for="swap-recipient">To</label>
					<textarea
						id="swap-recipient"
						bind:this={destAddressInput}
						bind:value={destAddress}
						aria-label="Recipient address"
						placeholder="Paste {recipientHint(recipientTarget)}"
						rows="1"
						spellcheck="false"
						autocapitalize="off"
						aria-invalid={!!destError}
						class:invalid={!!destError}
						class:long={destAddress.trim().length > 34}
					></textarea>
					{#if destAddress.trim() && destValid}
						<svg
							class="to-valid"
							width="16"
							height="16"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2.5"
							role="img"
							aria-label="Valid address"><path d="M5 12l5 5L20 7"></path></svg
						>
					{/if}
				</div>
				{#if destError}
					<p class="dest-error sm-caption">{destError}</p>
				{:else if evmPayout}
					<!-- Just where it goes (owner 18.12): the proving fee and the gas are
					     rows in the details below, so they are not repeated here. -->
					{#if advanced}
						<p class="dest-hint sm-caption">
							{coinDisplayLabel(evmPayout.coin)} is sent to this address on {ETH_NETWORK}.
						</p>
						{#if payoutLine?.heavy}
							<p class="dest-error sm-caption">
								Ethereum gas is more than a tenth of this payout: a larger swap loses less to it.
							</p>
						{/if}
					{/if}
					{#if destAddress.trim() && !destValid}
						<p class="dest-error sm-caption">
							Not a valid Ethereum address, or its checksum does not match.
						</p>
					{/if}
					<!-- Under the minimum withdrawal: said on the receive field
					     (toErrors), where it shows with Advanced off too. -->
				{:else if advanced}
					<p class="dest-hint sm-caption">
						{coinDisplayLabel(toCoin)} is sent to this address on {destNetwork.label}.
					</p>
				{/if}
			</div>

			<!-- The rate line, opening into every fee row. -->
			{#if txState.from && txState.to}
				{@const toDec = txState.to.coin.decimalPlaces}
				{@const toUnit = coinDisplayLabel(txState.to.coin)}
				<SwapFees
					{slippageBps}
					{advanced}
					{rateLine}
					eta={settlementTime}
					{priceImpactPct}
					expectedOutput={swapResult
						? `${formatSmallUnits(shownExpectedOutput, toDec)} ${toUnit}`
						: undefined}
					expectedOutputUsd={expectedOutputUsd !== null ? usdApprox(expectedOutputUsd) : null}
					minAmountOut={swapResult
						? `${formatSmallUnits(shownMinAmountOut, toDec)} ${toUnit}`
						: undefined}
					minAmountOutUsd={minAmountOutUsd !== null ? usdApprox(minAmountOutUsd) : null}
					{feeRows}
					hasQuote={!!swapResult && !quoteGivesNothing}
					{poolLoadFailed}
					{poolLoadingRetry}
					onRetry={() => loadPoolsWithRetry()}
					payout={payoutRows}
					deposit={depositRows}
				/>
			{/if}
		</section>
	</OsaGlow>
</div>

<!-- What the source needs before it can be paid, inside the Sell panel. The
     Hive signature, or the EVM/Bitcoin wallet. Review is held back until it
     exists; `send()` refuses the same combination as a backstop. -->
{#snippet sourceNotice()}
	{#if hiveSourceNeedsConnect && txState.from}
		<HiveSourceConnectNotice assetLabel={coinDisplayLabel(txState.from.coin)} />
	{/if}
	{#if sourceNeedsWallet && txState.from}
		<WalletSourceConnectNotice
			wallet={sourceNeedsWallet}
			assetLabel={coinDisplayLabel(txState.from.coin)}
		/>
	{/if}
{/snippet}

<!-- Sits here, after the card and before the machine's own NavButtons, so the
     reason reads directly above the button it explains (L4). -->
{#if isActive && reviewBlocker}
	<p class="review-blocker sm-caption">{reviewBlocker}</p>
{/if}

<!-- Status & Waiting Overlay -->
{#if status.message}
	<div class="status-wrapper">
		<span class="sm-caption">Status</span>
		<p class={{ status: !status.isError, error: status.isError }}>{status.message}</p>
	</div>
{/if}
{#if waiting}
	<div class="waiting-overlay">
		<div class="waiting-card">
			<WaveLoading size={32} />
			<div class="info">
				<p>Waiting for signature</p>
				<span>
					<PillButton onclick={() => abort()} theme="secondary" styleType="invert">
						<X /> Cancel
					</PillButton>
				</span>
				{#if auth.value?.provider === 'aioha'}
					<p class="warning">
						<b class="error">Warning:</b> Transaction may still occur if it is authorized later via your
						hive wallet.
					</p>
				{/if}
			</div>
		</div>
	</div>
{/if}

<!-- Why the Buy half has no chain switch: the asset exists only on Magi (a
     custom token, sHBD), so there is nothing to choose. The "Settlement
     network" row used to say this under a greyed-out button. -->
{#snippet destBlockedNotice()}
	<p class="dest-hint sm-caption">{mainnetDestBlocked}</p>
{/snippet}

<!-- The amount inputs and the inline errors stay here: they are bound to the
     swap state machine and to the quote effect above, and SwapAmountField is
     only the chrome around them. -->
{#snippet fromAmountInput()}
	<AmountInput
		bind:coinAmount={inputAmount}
		coinOpts={amountInputCoinOpts}
		emptyWhenZero
		{minAmount}
		maxAmount={maxSendable}
		hideUnit
		hideUsd
		hideNetwork
	/>
{/snippet}

{#snippet toAmountInput()}
	<!-- Typeable (owner 17.12): what is typed here sets Sell (`onBuyEdit`).
	     `emptyWhenZero` keeps the placeholder rather than "0" when the quote
	     clears; recreating the input for that instead would drop the focus
	     of someone typing in it. -->
	<AmountInput
		bind:coinAmount={() => buyShown, (v) => onBuyEdit(v)}
		coinOpts={toAmountCoinOpts}
		hideUnit
		hideUsd
		hideNetwork
		emptyWhenZero
		disabled={!buyEditable}
	/>
{/snippet}

{#snippet fromErrors()}
	{#if sameCoinError}
		<span class="section-error-inline">Select a different token</span>
	{:else if paySideBelowMin && txState.from}
		<!-- The card shows no Minimum line (owner 17.12): this names the floor
		     when the amount is under it. Short, to stay on one line on a
		     phone; the panel already says which chain. -->
		<span class="section-error-inline">
			{#if paySideMinimumText}
				Too small: at least {paySideMinimumText}.
			{:else}
				Loading the {chainName(txState.from.network)} minimum&hellip;
			{/if}
		</span>
	{:else if quoteGivesNothing && txState.from}
		<!-- Says what to type, like the other "Too small" lines, and before the
		     balance like the bridge minimum above. -->
		<span class="section-error-inline">
			{smallestPayingInput
				? `Too small: at least ${smallestPayingInput.toAmountString()} ${coinDisplayLabel(txState.from.coin)}.`
				: `Too small: you would get 0 ${txState.to ? coinDisplayLabel(txState.to.coin) : ''}.`}
		</span>
	{:else if insufficientBalance && txState.from}
		<span class="section-error-inline"
			>{paysBitcoinFee
				? `Not enough BTC for amount + ${$btcSendFeeReserve} sats fee`
				: `Insufficient ${coinDisplayLabel(txState.from.coin)} balance`}</span
		>
	{:else if exceedsPoolDepth}
		<span class="section-error-inline">Not enough pool liquidity</span>
	{/if}
{/snippet}

{#snippet toErrors()}
	<!-- Echo the pool-depth problem on the receive side: when the input
	     overflows the pool the calc clamps expectedOutput to 0 and the field
	     renders empty, which otherwise reads as "nothing happened". The other
	     two cases already show on the pay side. -->
	{#if drivenBy === 'buy' && buyUnreachable}
		<span class="section-error-inline">Not enough pool liquidity</span>
	{:else if exceedsPoolDepth}
		<span class="section-error-inline">Pool can't absorb this amount</span>
	{:else if evmDepositRefusal}
		<span class="section-error-inline">{evmDepositRefusal}</span>
	{:else if btcPayoutBelowDust && btcPayoutFee}
		<!-- Short (owner 17.12), and it names the floor: the card shows no
		     Minimum line. The floor is the contract's minimum plus the least
		     miner fee ({btcPayoutFee.minSats} sats now). -->
		<span class="section-error-inline">
			{btcPayoutMinimumText
				? `Too small: at least ${btcPayoutMinimumText}.`
				: 'Too small to send on Bitcoin after the miner fee.'}
		</span>
	{:else if evmPayout?.belowMin && evmPayout.minOut != null}
		<!-- It used to be said only inside Advanced, and only for a typed
		     address: the simple card (and a wallet paid to itself) greyed out
		     Review with "Minimum 0.01 ETH" as the only clue. -->
		<span class="section-error-inline">
			{#if evmPayout.min == null}
				Loading the Ethereum minimum&hellip;
			{:else}
				Too small: at least {shortUnits(evmPayout.min, evmPayout.coin.decimalPlaces)}
				{coinDisplayLabel(evmPayout.coin)} after fees.
			{/if}
		</span>
	{/if}
{/snippet}

<style lang="scss">
	/* ═══ The card: the owner's swap redesign (17.12) ═══
	   Colours are custom properties on the card so the two panels and the
	   fee line (SwapAmountField, SwapFees) read them too, and the light and
	   flat themes swap them in one place. Dark is the design's own palette. */
	.quick-swap-card {
		--swap-card-bg: linear-gradient(160deg, rgba(30, 28, 70, 0.94), rgba(16, 15, 38, 0.96));
		--swap-card-ring: linear-gradient(
			145deg,
			rgba(190, 184, 255, 0.45),
			rgba(255, 255, 255, 0.07) 32%,
			rgba(255, 255, 255, 0.04) 62%,
			rgba(123, 116, 255, 0.3)
		);
		--swap-card-shadow:
			0 24px 48px -24px rgba(0, 0, 0, 0.6), 0 1px 0 rgba(255, 255, 255, 0.1) inset;
		--swap-muted: #b4b4cc;
		--swap-text-2: #c3c3d8;
		--swap-placeholder: #5f5f7a;
		--swap-sell-bg: linear-gradient(
			135deg,
			rgba(255, 255, 255, 0.09) 0%,
			rgba(255, 255, 255, 0.03) 100%
		);
		--swap-sell-border: rgba(255, 255, 255, 0.12);
		--swap-buy-bg: rgba(0, 0, 0, 0.28);
		--swap-buy-border: rgba(255, 255, 255, 0.06);
		--swap-pill-bg: rgba(255, 255, 255, 0.08);
		--swap-pill-border: rgba(255, 255, 255, 0.14);
		--swap-pill-hover: rgba(255, 255, 255, 0.14);
		--swap-flip-bg: #24224f;
		--swap-flip-hover: #2e2b66;
		--swap-flip-ring: #191838;
		--swap-flip-tx: #ffffff;
		--swap-accent: #6f6af8;
		/* The chain switch's chosen segment is outlined, not filled: a plain
		   border, not the accent (SwapAmountField). */
		--swap-seg-border: rgba(255, 255, 255, 0.5);

		position: relative;
		box-sizing: border-box;
		width: 100%;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px;
		border-radius: 32px;
		border: 1px solid transparent;
		background:
			var(--swap-card-bg) padding-box,
			var(--swap-card-ring) border-box;
		box-shadow: var(--swap-card-shadow);
		color: var(--alt-tx, #ffffff);
	}
	/* Flat dark: the same card without the glass. */
	:global(.alt-flat:not(.alt-light)) .quick-swap-card {
		/* A plain colour is not allowed in the first of two background
		   layers, so even a flat fill is written as a gradient. */
		--swap-card-bg: linear-gradient(#13131c, #13131c);
		--swap-card-ring: linear-gradient(#22222f, #22222f);
		--swap-card-shadow: none;
		--swap-sell-bg: #1b1b27;
		--swap-sell-border: #262636;
		--swap-buy-bg: #0c0c14;
		--swap-buy-border: #1b1b27;
		--swap-flip-ring: #13131c;
	}
	/* Light: white card, lavender panels, the accent for the arrow. */
	:global(.alt-light) .quick-swap-card {
		--swap-card-bg: linear-gradient(#ffffff, #ffffff);
		--swap-card-ring: linear-gradient(
			145deg,
			rgba(111, 106, 248, 0.38),
			rgba(111, 106, 248, 0.1) 40%,
			rgba(111, 106, 248, 0.22)
		);
		--swap-card-shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 16px 40px -16px rgba(111, 106, 248, 0.25);
		--swap-muted: #6b6b85;
		--swap-text-2: #4b5563;
		--swap-placeholder: #a5a5bd;
		--swap-sell-bg: linear-gradient(135deg, rgba(111, 106, 248, 0.08), rgba(111, 106, 248, 0.03));
		--swap-sell-border: rgba(111, 106, 248, 0.16);
		--swap-buy-bg: #f3f2fa;
		--swap-buy-border: rgba(111, 106, 248, 0.1);
		--swap-pill-bg: #ffffff;
		--swap-pill-border: rgba(111, 106, 248, 0.22);
		--swap-pill-hover: rgba(111, 106, 248, 0.08);
		--swap-flip-bg: #ffffff;
		--swap-flip-hover: #f0efff;
		--swap-flip-ring: #ffffff;
		--swap-flip-tx: #4f48d6;
		--swap-seg-border: rgba(23, 23, 42, 0.45);
	}

	/* ── Header: title, slippage, Advanced ── */
	.card-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 6px 6px 4px 10px;
	}
	.card-title {
		margin: 0;
		font-size: 16px;
		font-weight: 700;
		color: var(--alt-tx, #ffffff);
	}
	.card-tools {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.slippage-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 34px;
		padding: 0 10px;
		border: 1px solid transparent;
		border-radius: 999px;
		background: transparent;
		color: var(--swap-muted);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
		&:hover,
		&.open {
			color: var(--alt-tx, #ffffff);
			background: var(--swap-pill-bg);
			border-color: var(--swap-pill-border);
		}
	}
	/* Both are <label>s: the global label rule's margin (0 0 4px 4px) lifted
	   them 2px off the line they share. */
	.advanced-toggle {
		margin: 0;
		line-height: 1;
		display: inline-flex;
		align-items: center;
		gap: 8px;
		height: 34px;
		padding: 0 10px;
		border-radius: 999px;
		font-size: 13px;
		font-weight: 600;
		color: var(--swap-muted);
		cursor: pointer;
		user-select: none;
	}
	.advanced-toggle:hover {
		color: var(--alt-tx, #ffffff);
	}
	/* Size, shape and colour of the box come from the `.alt-root
	   input[type='checkbox']` rule in redesign.scss, so every checkbox on the
	   new shell matches. */
	.slippage-panel {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 12px 14px;
		border-radius: 18px;
		background: var(--swap-buy-bg);
		border: 1px solid var(--swap-buy-border);
	}
	.slippage-label {
		display: inline-flex;
		align-items: center;
		font-size: 14px;
		color: var(--swap-text-2);
	}

	/* ═══ Layout ═══ */
	.swap-layout {
		display: flex;
		flex-direction: column;
		width: 100%;
		min-width: 0;
		margin: 0 auto;
		box-sizing: border-box;
	}

	/* ── Sell / Buy, the flip arrow on their seam ── */
	.amounts {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.swap-toggle-wrapper {
		position: relative;
		height: 0;
		z-index: 2;
	}
	.swap-arrow-btn {
		all: unset;
		box-sizing: border-box;
		position: absolute;
		left: 50%;
		top: -2px;
		transform: translate(-50%, -50%);
		width: 48px;
		height: 48px;
		border-radius: 14px;
		border: 4px solid var(--swap-flip-ring);
		background: var(--swap-flip-bg);
		box-shadow: 0 0 0 1px rgba(169, 163, 255, 0.3);
		color: var(--swap-flip-tx);
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		transition: background-color 0.2s ease;

		.arrow-icon {
			position: absolute;
			display: flex;
			align-items: center;
			justify-content: center;
			transition: opacity 0.25s ease;
		}
		.arrow-single {
			opacity: 1;
		}
		.arrow-swap {
			opacity: 0;
		}

		&:hover:not(:disabled) {
			background: var(--swap-flip-hover);
			.arrow-single {
				opacity: 0;
			}
			.arrow-swap {
				opacity: 1;
			}
		}
		&:active:not(:disabled) {
			transform: translate(-50%, -50%) scale(0.92);
		}
		&.disabled,
		&:disabled {
			cursor: not-allowed;
			color: var(--swap-muted);
		}
	}

	/* Why Review is off, between the card and the button it explains. */
	.review-blocker {
		margin: 12px 0 0;
		/* A tighter line box spilled 2px out of the step's scroll box, which
		   Windows draws as a scrollbar beside the card. */
		line-height: 1.4;
		text-align: center;
		color: var(--alt-tx-2, var(--dash-text-muted));
	}

	/* ── To: who gets paid ── */
	.recipient-field {
		display: flex;
		flex-direction: column;
		gap: 6px;
		.dest-error,
		.dest-hint {
			margin: 0 12px;
			/* They inherited a line box as tall as the text (14px on 14px),
			   so a four-line note read as one block (owner 18.12). */
			line-height: 1.45;
		}
	}
	.to-row {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 56px;
		padding: 0 18px 0 20px;
		border-radius: 22px;
		background: var(--swap-buy-bg);
		border: 1px solid var(--swap-buy-border);
		transition: border-color 0.15s ease;
		&:focus-within {
			border-color: rgba(111, 106, 248, 0.55);
		}
		&.invalid {
			border-color: var(--alt-red, #ff6b6b);
		}
	}
	.to-label {
		margin: 0;
		line-height: 1.4;
		flex-shrink: 0;
		font-size: 14px;
		color: var(--swap-muted);
	}
	.to-row textarea {
		flex: 1;
		min-width: 0;
		box-sizing: border-box;
		padding: 17px 0;
		border: 0;
		background: transparent;
		color: var(--alt-tx, #ffffff);
		/* The card's own font: a second family here read as a mismatch. */
		font-family: inherit;
		font-size: 14px;
		line-height: 1.4;
		resize: none;
		field-sizing: content;
		overflow-wrap: anywhere;
		/* A 0x address is 354px at 14px and the field 353px beside the check,
		   so its last character wrapped alone (17.12 drive). 13px is 329px. */
		&.long {
			font-size: 13px;
		}
		&::placeholder {
			color: var(--swap-placeholder);
		}
		/* It grows with its text where the browser can size it to content,
		   so it never needs a scrollbar there; elsewhere a long address
		   still scrolls rather than being cut off. */
		@supports (field-sizing: content) {
			overflow: hidden;
		}
		&:focus {
			outline: none;
		}
	}
	.to-valid {
		flex-shrink: 0;
		color: var(--alt-green, #4ade80);
	}

	.section-error-inline {
		line-height: 1.35;
		font-size: var(--text-xs);
		color: var(--negative-text, #f87171);
		font-family: 'Nunito Sans', sans-serif;
		font-weight: 500;
		margin-left: auto;
	}
	.dest-error {
		color: var(--alt-red, #ff6b6b);
	}
	.dest-hint {
		margin: 0;
		color: var(--swap-muted, var(--dash-text-muted));
	}

	/* ── Dialog: Token Grid ── */
	.token-search-wrapper {
		position: relative;
		margin-bottom: 1rem;
		:global(svg) {
			position: absolute;
			left: 0.75rem;
			top: 50%;
			transform: translateY(-50%);
			color: var(--dash-text-muted);
			pointer-events: none;
		}
		input {
			width: 100%;
			box-sizing: border-box;
			padding: 0.625rem 0.75rem 0.625rem 2.25rem;
			border: 1px solid var(--dash-input-border);
			border-radius: 12px;
			background-color: var(--dash-swap-field-bg);
			color: var(--dash-text-primary);
			font: inherit;
			font-size: var(--text-sm);
			&::placeholder {
				color: var(--dash-text-muted);
			}
		}
	}
	.token-chip-grid {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.token-chip {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		padding: 0.5rem 0.875rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 2rem;
		background-color: var(--dash-surface);
		color: var(--dash-text-primary);
		font: inherit;
		font-size: var(--text-sm);
		font-weight: 500;
		cursor: pointer;
		transition:
			background-color 0.15s ease,
			border-color 0.15s ease;
		&:hover {
			background-color: var(--dash-card-border);
			border-color: var(--dash-accent-purple);
		}
		.chip-icon {
			width: 1.25rem;
			height: 1.25rem;
			border-radius: 50%;
		}
	}

	/* The global `.dialog-content` makes every dialog a full-height sheet under
	   36rem (base.scss). That is right for the chain step, which lists cards and
	   can need the room — but the token step ends with the chip row, so on a
	   phone it drew a half-empty box down to the navigation bar (owner 21.12).
	   Here it sizes to its content and scrolls only if the row ever outgrows
	   the screen. */
	.token-step {
		@media screen and (max-width: 36rem) {
			height: auto;
			max-height: calc(100vh - 3.5rem);
			overflow-y: auto;
		}
	}

	/* The chips carry a heading of their own now (owner 21.12): "Magi tokens"
	   named one half of the list and left the other half looking like the list
	   itself, so the section under a heading read as an afterthought rather
	   than as the second of two. */
	.dialog-section-label:first-of-type {
		/* The first one follows the search box, not another section. */
		margin-top: 0.875rem;
	}
	.dialog-section-label {
		display: block;
		margin-top: 1.25rem;
		margin-bottom: 0.5rem;
		font-size: 0.7rem;
		font-weight: 600;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--dash-text-muted);
	}
	.token-chip.active {
		border-color: var(--dash-accent-purple);
		background-color: rgba(111, 106, 248, 0.15);
	}
	.token-chip.muted {
		position: relative;
		border-color: var(--dash-accent-purple);
	}

	/* ── Dialog: Network Cards (Source) ── */
	.network-cards {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}
	/* The chain the slot is on right now. The dialog opens on this step, so
	   without it there is nothing saying which of the two is in use. */
	.network-card.in-use {
		border-color: var(--dash-accent-purple);
	}
	.network-card {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 1rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 16px;
		background-color: var(--dash-swap-field-bg);
		cursor: pointer;
		color: var(--dash-text-primary);
		font: inherit;
		text-align: left;
		transition:
			border-color 0.15s ease,
			background-color 0.15s ease;
		&:hover {
			border-color: var(--dash-accent-purple);
			background: var(--dash-card-bg);
		}
		.network-card-icon {
			width: 2.25rem;
			height: 2.25rem;
			border-radius: 50%;
			flex-shrink: 0;
		}
		.network-card-info {
			flex: 1;
			display: flex;
			flex-direction: column;
			gap: 0.125rem;
			min-width: 0;
		}
		.network-card-note {
			display: block;
			color: var(--dash-text-muted);
		}
		.network-card-name {
			font-weight: 500;
		}
		.network-card-sub {
			color: var(--dash-text-muted);
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
		.network-card-balance {
			display: flex;
			flex-direction: column;
			align-items: flex-end;
			gap: 0.125rem;
			flex-shrink: 0;
		}
		.balance-amount {
			font-family: 'Noto Sans Mono Variable', monospace;
			font-weight: 400;
		}
	}

	/* The Magi tokens read as the chip row continued (owner 21.12): a pill's
	   height, radius and type size, with the token's name and its balance each
	   folded onto one line instead of stacked. Three or four rows at the old
	   size pushed the dialog to twice the height of what it was listing.

	   The chain cards keep the roomier shape: there the card IS the decision,
	   there are only ever two or three, and the balance beside each is what the
	   choice turns on. */
	.network-cards.compact {
		gap: 0.5rem;
		.network-card {
			gap: 0.5rem;
			padding: 0.5rem 0.875rem;
			border-radius: 2rem;
			font-size: var(--text-sm);
			/* The chip's own hover, so the two rows of the same control do not
			   light up differently. `--dash-swap-field-bg` and `--dash-surface`
			   are the same value under the osaswap theme, so the resting state
			   already matches. */
			&:hover {
				background: var(--dash-card-border);
			}
		}
		.network-card-icon {
			width: 1.25rem;
			height: 1.25rem;
		}
		/* Side by side, so a row is one line tall. `min-width: 0` already on
		   `.network-card-info` lets the token's full name ellipsis away before
		   it can push the balance off the end. */
		.network-card-info,
		.network-card-balance {
			flex-direction: row;
			align-items: baseline;
			gap: 0.375rem;
		}
		/* One line means the row's min-content width is now the symbol, the
		   name, the balance and "available" laid end to end — and the global
		   `.dialog-content` carries `min-width: min-content` (base.scss), so a
		   row that cannot shrink makes the whole dialog wider than the phone it
		   is on. Verified: LASSECASH at 336984.21113934 pushed "available" off
		   the right edge at 390px.

		   `min-width: 0` lets the name ellipsis instead of setting a floor, and
		   under 30rem the two things a glance does not need — the token's full
		   name and the word "available" — give up their room to the symbol and
		   the figure, which are the row. */
		.network-card-sub {
			min-width: 0;
		}
		@media screen and (max-width: 30rem) {
			.network-card-sub,
			.balance-label {
				display: none;
			}
		}
	}

	/* ── Status & Waiting ── */
	.status-wrapper {
		max-width: 72rem;
		margin: 1rem auto 0;
		padding: 0 1.5rem;
		display: flex;
		flex-direction: column;
		line-height: 1.2;
	}
	.waiting-overlay {
		position: fixed;
		width: 100vw;
		height: 100vh;
		top: 50%;
		left: 50%;
		transform: translate(-50dvw, -50dvh);
		display: flex;
		justify-content: center;
		background-color: var(--dash-wash);
		backdrop-filter: var(--dash-overlay-blur);
		-webkit-backdrop-filter: var(--dash-overlay-blur);
		pointer-events: none;
		z-index: 1;
		.waiting-card {
			margin-top: 25%;
			font-weight: 500;
			padding: 1.5rem;
			display: flex;
			flex-direction: column;
			align-items: center;
			pointer-events: all;
			background: var(--dash-card-bg);
			border: 1px solid var(--dash-card-border);
			border-radius: 16px;
			height: min-content;
			color: var(--dash-text-primary);
			.info {
				display: flex;
				flex-direction: column;
				align-items: center;
				gap: 0.5rem;
				.warning {
					max-width: 20rem;
					text-align: center;
				}
			}
		}
	}

	@media screen and (max-width: 36rem) {
		.quick-swap-card {
			padding: 8px;
			border-radius: 26px;
		}
		.to-row {
			padding: 0 14px 0 16px;
		}
		.waiting-overlay .waiting-card {
			margin-top: 15%;
			margin-left: 1rem;
			margin-right: 1rem;
		}
		/* Slippage: label on first line, pills on second line */
	}
</style>
