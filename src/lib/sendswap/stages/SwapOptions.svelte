<script lang="ts">
	import SwapFees from './SwapFees.svelte';
	import SwapAmountField from './SwapAmountField.svelte';
	import { getAuth } from '$lib/auth/store';
	import { getAccountNameFromAddress, getUsernameFromAuth } from '$lib/getAccountName';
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
	import { ArrowDown, ArrowUpDown, ChevronRight, Search, Send, Wallet, X } from '@lucide/svelte';
	import { CoinAmount, formatUsd, formatUsdCost } from '$lib/currency/CoinAmount';
	import { usdPerUnit } from '$lib/currency/convert';
	import Dialog from '$lib/zag/Dialog.svelte';
	import {
		accountBalance,
		evmMinDeposit,
		evmMinWithdrawal,
		evmProofFee,
		getBalanceSmallestUnits
	} from '$lib/stores/currentBalance';
	import { bridgeMinimum, isBelowMinimum, minimumHint } from '$lib/sendswap/utils/bridgeMinimums';
	import { isEvmBridgeCoin } from '$lib/magiTransactions/evmBridge';
	import HiveSourceConnectNotice from '$lib/sendswap/components/HiveSourceConnectNotice.svelte';
	import EvmSourceWalletNotice from '$lib/sendswap/components/EvmSourceWalletNotice.svelte';
	import {
		isSourceOffered,
		mustMoveSourceToMagi,
		needsEvmWallet,
		needsHiveConnection
	} from '$lib/sendswap/utils/sourceNetworks';
	import { checkReceiverFormat } from '$lib/sendswap/utils/receiverFormat';
	import { isAddress } from 'viem';
	import {
		isEthAddress,
		magiRecipient,
		magiSettlementMismatch
	} from '$lib/sendswap/utils/magiRecipient';
	import { btcSendFeeReserve, maxSendableSats } from '$lib/stores/btcSpendable';
	import { maxHbdForSwap } from '$lib/magiTransactions/hive/vscOperations/rcSizing';
	import type { AccountBalance } from '$lib/stores/currentBalance';
	import { EVM_BRIDGE_ENABLED, numberFormatLanguage } from '$lib/constants';
	import { getHiveAssetName, getHbdAssetName, vscNetworkId } from '$lib/../client';
	import {
		fetchTypedPoolDepths,
		buildSwapRoute,
		calculateRouteSwap,
		exceedsPoolDepthForRoute,
		priceImpactForRoute,
		swapFeeLabelPct,
		DEX_BASE_ASSET,
		type TypedPoolDepths,
		type SwapHop,
		type SwapCalcResult
	} from '$lib/pools/swapCalc';
	import {
		fetchCustomTokens,
		customTokenCoin,
		CUSTOM_TOKEN_ICON,
		type CustomToken
	} from '$lib/tokens/customTokens';
	import { customTokenBalances, refreshCustomTokenBalances } from '$lib/tokens/customTokenBalances';
	import CoinNetworkIcon from '$lib/currency/CoinNetworkIcon.svelte';
	import WaveLoading from '$lib/components/WaveLoading.svelte';
	import { browser } from '$app/environment';
	import {
		canUseMainnetSelf,
		recipientHint,
		resolveDestNetwork,
		validateRecipient,
		type RecipientTarget
	} from '$lib/sendswap/utils/recipientValidation';
	import { isVscTestnet } from '../../../client';
	import {
		alteraFeePct,
		applyAlteraFeeBig,
		swapPaysAlteraFee
	} from '$lib/magiTransactions/hive/vscOperations/swap';
	import { ETH_NETWORK, ETH_PAYOUT_NOTE } from '$lib/sendswap/utils/ethNetworkCopy';
	import { isNativeAsset } from '$lib/pools/assets';
	import {
		estimateBtcUnmapFee,
		type BtcFeeEstimate
	} from '$lib/magiTransactions/bitcoin/btcFeeEstimate';
	import { valueLossPct } from '$lib/sendswap/utils/swapValue';
	import {
		ethPayoutGasLimit,
		fetchEvmPayoutGas,
		payoutArrival,
		type EvmPayoutGas
	} from '$lib/magiTransactions/eth/payoutFee';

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

		const x = BigInt(fromAmountInt);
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

			// Display amount, so after the Altera fee like the rows below: only
			// when the fee is charged (`shownExpectedOutput`). Taken off always,
			// the big number read 0.25% under "Expected output" with the switch
			// off (3.231526 over 3.239626 USDC).
			const outputAmt = new CoinAmount(
				Number(
					swapPaysAlteraFee(txState.from?.network.value)
						? applyAlteraFeeBig(result.expectedOutput)
						: result.expectedOutput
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

	/** Smallest units as a short amount (no trailing zeros, at most 8 places):
	 *  0.15 USDC, 0.00005 ETH. */
	function shortUnits(raw: number, decimalPlaces: number): string {
		return (raw / 10 ** decimalPlaces).toLocaleString(numberFormatLanguage, {
			maximumFractionDigits: Math.min(decimalPlaces, 8)
		});
	}

	function formatSmallUnits(raw: bigint, decimalPlaces: number): string {
		const n = Number(raw) / 10 ** decimalPlaces;
		return n.toLocaleString(numberFormatLanguage, {
			useGrouping: true,
			minimumFractionDigits: decimalPlaces,
			maximumFractionDigits: decimalPlaces
		});
	}

	/**
	 * What the card SHOWS, after the Altera fee.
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
		return swapPaysAlteraFee(txState.from?.network.value)
			? applyAlteraFeeBig(swapResult.expectedOutput)
			: swapResult.expectedOutput;
	});
	const shownMinAmountOut = $derived.by(() => {
		if (!swapResult) return 0n;
		return swapPaysAlteraFee(txState.from?.network.value)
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
		return (Number(swapResult.minAmountOut) / 10 ** toCoinDef.coin.decimalPlaces) * toPriceUsdRaw;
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
	 * FX-12: how much less the swap delivers than it costs, at market prices
	 * (swapValue.ts). The fee guard measures a trade against its own pool and
	 * cannot see a pool that is off the market. What is compared is what
	 * ARRIVES: on Ethereum that is after the bridge's fees, which belong in it
	 * (the user gets that much less), and while the gas is not priced the
	 * proving fee alone is taken off. A custom token is priced from its own
	 * pool, so the comparison would only measure the pool against itself.
	 */
	const swapValueLossPct = $derived.by<number | null>(() => {
		const from = txState.from?.coin;
		const to = txState.to?.coin;
		if (!from || !to || !swapResult) return null;
		if (!isNativeAsset(from.value) || !isNativeAsset(to.value)) return null;
		if (toPriceUsdRaw <= 0) return null;
		const outRaw = payoutView
			? (payoutView.arrives ?? payoutView.sent)
			: Number(shownExpectedOutput);
		const outUsd = (outRaw / 10 ** to.decimalPlaces) * toPriceUsdRaw;
		return valueLossPct(inputAmountUsd, outUsd);
	});
	$effect(() => {
		const v = swapValueLossPct ?? undefined;
		if (txState.valueLossPct !== v) txState.valueLossPct = v;
	});

	let exchangeFeePct = $derived(alteraFeePct(txState.from?.network.value));

	/**
	 * Total swap fee across all hops in USD: the protocol tier AND the slip
	 * fee, which is what the pool actually charges. It used to read `baseFee`,
	 * the protocol leg alone, so the slip leg was never shown — small while
	 * that leg was scaled to 1/16, but under THORChain's rule
	 * (`SLIP_FEE_RULE`) the slip fee is the larger of the two on any sizeable
	 * trade, and the label would have understated the cost by most of it.
	 * For two-hop routes (BTC↔HIVE), the intermediate hop fee is denominated in
	 * HBD (≈ $1 pegged). Final-hop fee is in the output coin.
	 */
	let totalSwapFeeUsd = $derived.by(() => {
		const toCoinDef = txState.to;
		if (!swapResult || toPriceUsdRaw <= 0 || !toCoinDef) return null;
		const finalHopUsd =
			(Number(swapResult.totalFee) / 10 ** toCoinDef.coin.decimalPlaces) * toPriceUsdRaw;
		if (!swapResult.hop1Fee) return finalHopUsd;
		// hop1 intermediate is always HBD for BTC↔HIVE routes; HBD ≈ $1 pegged
		const hop1Usd = Number(swapResult.hop1Fee.totalFee) / 10 ** Coin.hbd.decimalPlaces;
		return hop1Usd + finalHopUsd;
	});

	/** The modelled effective rate for the fee label (both hops summed). */
	let swapFeePct = $derived.by(() => swapFeeLabelPct(swapResult?.feeBps));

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
	 * Paying from Ethereum with a login that cannot sign there — a Hive one.
	 *
	 * NOT the Hive case's twin in what it does. There the signature has to be
	 * obtained before the swap can be built, so the card asks for it and holds
	 * Review. Here it is obtained AT Review, from a wallet installed in this
	 * browser (the Ethereum deposit page's own route, `withSideWallet`), so
	 * nothing is held back: this only names the step and explains why no
	 * balance is shown. Gating Review on it would refuse a swap the wallet can
	 * plainly make.
	 */
	const evmSourceUsesBrowserWallet = $derived(
		!!txState.from && needsEvmWallet(txState.from.network.value, auth)
	);

	// Custom-token balances live outside the native balance poller, so refresh
	// them here — and on every account switch, or the picker would keep showing
	// the previous account's holdings.
	$effect(() => {
		const did = auth.value?.did;
		if (!did) return;
		refreshCustomTokenBalances(did);
	});

	// ── Destination state (from SwapDestination) ──
	const DEST_NETWORK_KEY = 'swap-dest-network';
	const ADVANCED_KEY = 'swap-advanced';
	const isMainnet = vscNetworkId === 'vsc-mainnet';
	const chainLabel = isMainnet ? 'Mainnet' : 'Testnet';

	/**
	 * The redesign's "Advanced" switch, off for a first-time visitor.
	 *
	 * It gates the two expert controls the handoff names: the slippage chips
	 * and the Deliver-to panel. Turning it back off resets BOTH to their
	 * defaults — not just Deliver-to, as the spec says, because a slippage
	 * the user raised and can no longer see is a setting acting on their swap
	 * behind their back.
	 *
	 * The switch itself persists (same pattern as `DEST_NETWORK_KEY` below):
	 * someone who works in Advanced was re-hiding their own controls on every
	 * reload. What it reveals does NOT persist — slippage and the destination
	 * still come back at their defaults, so a stored preference can only ever
	 * show you more, never apply a setting you can't see.
	 *
	 * Two things open the panel: the reader (this switch) and a pair already on
	 * Magi (below), which opens it without remembering. The recipient field is
	 * NOT in here any more: it sits on the card itself whenever the swap needs
	 * an address, Advanced or not. Selecting a mainnet asset, a
	 * chain or a login does not: that put expert controls in front of every
	 * visitor who never asked for them.
	 *
	 * It also holds Magi itself (FX-6: mainnet to mainnet by default, Magi
	 * behind Advanced). Off, the pickers offer mainnet chains only on both
	 * sides, so Magi balances, custom tokens and sHBD are reached through
	 * Advanced. A selection that is ALREADY on Magi (a stored pair, a stored
	 * Magi settlement, a source moved there for a login) turns it on
	 * (`magiInPlay`) rather than being rewritten behind the user's back.
	 */
	function getStoredAdvanced(): boolean {
		if (!browser) return false;
		return localStorage.getItem(ADVANCED_KEY) === '1';
	}
	let advanced = $state(getStoredAdvanced());

	let destChoice: 'wallet' | 'address' = $state('wallet');

	/**
	 * True while "Send to address" is OUR doing rather than the user's: a chain
	 * was picked that the login cannot be paid on, so an address is the only
	 * way to finish. Cleared the moment the user picks a destination card
	 * themselves, after which neither card is ever changed for them again.
	 */
	let destChoiceForcedByChain = $state(false);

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
	 *  nothing it set keeps applying out of sight.
	 *
	 *  `remember: false` opens the panel without recording a preference: the
	 *  card opens it by itself when the default settlement chain needs an
	 *  address typed, and that is the app's doing, not a setting the reader
	 *  chose to keep. Persisting it would turn Advanced on for good after one
	 *  visit from a wallet login. */
	function setAdvanced(on: boolean, { remember = true }: { remember?: boolean } = {}) {
		advanced = on;
		// Written here, not in an `$effect`, because this is the only place
		// `advanced` changes — an effect would also write it back on mount.
		if (browser && remember) localStorage.setItem(ADVANCED_KEY, on ? '1' : '0');
		if (on) return;
		destChoice = 'wallet';
		destChoiceForcedByChain = false;
		destAddress = '';
		slippageBps = DEFAULT_SLIPPAGE_BPS;
		leaveMagi();
		// The opening default for this login, as the page load reaches it: a
		// mainnet the login cannot be paid on needs an address, else the payout
		// would resolve back to Magi with Advanced off (FX-6).
		setDestNetworkChoice('mainnet');
	}

	/**
	 * Turning Advanced off takes the pair off Magi (FX-6): the source moves to
	 * its coin's mainnet, or to the card's opening pair when the coin has none
	 * (a custom token, sHBD); a Magi-only output goes back to the opening HIVE
	 * on Hive. Otherwise the switch would hide a selection still in force.
	 */
	function leaveMagi() {
		const from = txState.from;
		if (from && from.network.value === Network.magi.value) {
			// A chain this login can pay from (`selectableNetworks`, with Magi now
			// out): ETH on Ethereum is not one for a Bitcoin wallet, and moving it
			// there would bounce it back to Magi and Advanced back on.
			const opt = findFromOption(from.coin.value);
			const net = opt ? selectableNetworks(opt)[0] : undefined;
			if (net) {
				txState.from = { coin: from.coin, network: net };
			} else {
				const btc = getFromOption(Coin.btc.value);
				if (btc) txState.from = { coin: btc.coin, network: mainnetSwapSource(btc.coin.value) };
			}
		}
		const to = txState.to;
		if (to && mainnetSwapDest(to.coin.value).value === Network.magi.value) {
			const hive = getToOption(Coin.hive.value);
			if (hive) txState.to = { coin: hive.coin, network: mainnetSwapDest(hive.coin.value) };
		}
	}

	let destAddress = $state('');

	function getStoredNetwork(): string {
		if (!browser) return 'mainnet';
		return localStorage.getItem(DEST_NETWORK_KEY) || 'mainnet';
	}
	let destNetworkChoice: string = $state(getStoredNetwork());

	$effect(() => {
		if (browser) {
			localStorage.setItem(DEST_NETWORK_KEY, destNetworkChoice);
		}
	});

	/**
	 * Where the output settles.
	 *
	 * `destChoice` decides WHO is paid — the signed-in account or a typed
	 * address — and `destNetworkChoice` decides WHERE. The two are orthogonal,
	 * which the old code could not express: its wallet branch pinned
	 * `Network.magi`, so paying yourself always meant staying on Magi and the
	 * normal swap defaulted to a Magi-to-Magi trade. The owner's rule (M9) is
	 * that the normal swap is mainnet-to-mainnet and the Magi options are
	 * expert controls, so both destinations now read the same network choice.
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
			recipient: destChoice,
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

	/**
	 * Mainnet settlement is only truly unavailable when the ASSET has no mainnet
	 * form. "Your wallet cannot receive it there" is not that: typing an address
	 * settles it, and clicking the button now switches to "Send to address"
	 * (setDestNetworkChoice) instead of refusing.
	 *
	 * Disabling it for that case made the button unreachable at the moment it
	 * became useful: flipping back to Magi returns the recipient to your own
	 * wallet, which is exactly the state that had been greying mainnet out — so
	 * the chain you had just come from could not be returned to.
	 */
	const mainnetDestImpossible = $derived(destResolution.blocked === 'magi-only-asset');

	$effect(() => {
		if (txState.to && txState.to.network.value !== destNetwork.value) {
			txState.to = { coin: txState.to.coin, network: destNetwork };
		}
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
		const own = getUsernameFromAuth(auth);
		if (destChoice === 'address' && destAddress.trim()) {
			txState.toUsername = destAddress.trim();
		} else if (own) {
			txState.toUsername = own;
		}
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
		destChoice === 'wallet'
			? ({ ok: true } as const)
			: validateRecipient(destAddress, recipientTarget, { testnet: isVscTestnet() })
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
	let hiveNameCheck = $state<
		{ name: string; state: 'checking' | 'missing' | 'present' | 'unreachable' } | undefined
	>();

	$effect(() => {
		const raw = destAddress.trim();
		const needed = destChoice === 'address' && recipientTarget === 'hive' && destCheck.ok && !!raw;
		if (!needed) {
			hiveNameCheck = undefined;
			return;
		}
		const name = raw;
		hiveNameCheck = { name, state: 'checking' };
		// Debounced: this is a network call per keystroke otherwise.
		const timer = setTimeout(async () => {
			let next: 'missing' | 'present' | 'unreachable';
			try {
				const { hiveAccountExists } = await import('$lib/magiTransactions/bitcoin/swapDeposit');
				next = (await hiveAccountExists(name)) ? 'present' : 'missing';
			} catch {
				next = 'unreachable';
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
		if (destChoice !== 'address') return null;
		const addr = destAddress.trim();
		if (!addr) return null;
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
		const minOut = swapResult ? Number(swapResult.minAmountOut) : null;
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
	const paySideMinimumLine = $derived(minimumHint(paySideMinimum, txState.from?.coin));
	const receiveSideMinimumLine = $derived.by(() => {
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
		if (isBtcPayout && btcPayoutFee && min.applies && min.amount != null) {
			return minimumHint({ ...min, amount: min.amount + btcPayoutFee.minSats }, txState.to?.coin);
		}
		return minimumHint(min, txState.to?.coin);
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
		if (!did || !isEth || !/^0x[0-9a-fA-F]{40}$/.test(to)) return;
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
		if (!payoutView || !to) return null;
		const dec = to.coin.decimalPlaces;
		const unit = coinDisplayLabel(to.coin);
		const amt = (raw: number) => `${shortUnits(raw, dec)} ${unit}`;
		const usd = (raw: number | null) =>
			raw != null && toPriceUsdRaw > 0
				? `\u2248 ${formatUsd((raw / 10 ** dec) * toPriceUsdRaw)}`
				: null;
		const v = payoutView;
		return {
			chain: 'Ethereum',
			fees: v.gas != null ? `\u2212${amt(v.proofFee + v.gas)}` : `\u2212${amt(v.proofFee)} + gas`,
			feesHint:
				v.gas != null
					? `The bridge's proving fee (${amt(v.proofFee)}) and the Ethereum gas at today's price (${amt(v.gas)}), both taken out of what it sends. The gas is the bridge's expected cost and is not refunded.`
					: `The bridge's proving fee (${amt(v.proofFee)}) and the Ethereum gas, priced when the bridge sends. Both come out of what it sends.`,
			arrives: v.arrives != null ? `about ${amt(v.arrives)}` : `${amt(v.sent)} less Ethereum gas`,
			arrivesUsd: usd(v.arrives),
			minArrives: v.minArrives != null ? amt(v.minArrives) : `${amt(v.minSent)} less Ethereum gas`,
			minArrivesUsd: usd(v.minArrives)
		};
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
				// The Hive signature the source needs does not exist yet. `send()`
				// refuses this combination too, so without the gate here the user
				// reaches Review and presses Confirm to be told no.
				!hiveSourceNeedsConnect &&
				!exceedsPoolDepth &&
				!evmPayout?.belowMin &&
				!btcPayoutBelowDust &&
				!paySideBelowMin &&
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
		if (hiveSourceNeedsConnect) return false;
		const bal = customTokens.some((t) => t.symbol === from.coin.value)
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

	/** Custom tokens as picker entries. Only the one currently selected gets a
	 *  chip in the top-level row; the rest live behind the "Custom" chip, which
	 *  drills into this list, so the row stays short as tokens are added. */
	const customAssetObjs: AssetObject[] = $derived(
		customAssetOptions.map((opt) => ({
			...opt.coin,
			snippet: assetCard,
			snippetData: { fromOpt: opt, net: Network.magi, size: 'medium' }
		}))
	);

	/** The custom token currently sitting in the from/to slot, if any. It gets
	 *  its own chip in the row so the selection is visible without opening the
	 *  category — the "Custom" chip stays put next to it. */
	const activeCustomObj = $derived(
		customAssetObjs.find(
			(o) => o.value === txState.from?.coin.value || o.value === txState.to?.coin.value
		)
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
			inputAmount.convertTo(txState.from.coin, Network.lightning).then((amt) => {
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

	// TO field — derives a CoinAmount from the calculated toAmount for the AmountInput.
	// Currently read-only (disabled); will become editable when reverse swap calc is added.
	const outputAmount = $derived.by(() => {
		const toCoin = txState.to?.coin ?? Coin.unk;
		const raw = txState.toAmount;
		const fromEmpty = !txState.fromAmount || txState.fromAmount === '0';
		if (raw && raw !== '0' && !fromEmpty) return new CoinAmount(raw, toCoin);
		return new CoinAmount(0, toCoin);
	});
	const toAmountCoinOpts: CoinOnNetwork[] = $derived(txState.to ? [txState.to] : []);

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
		if (hiveSourceNeedsConnect) return undefined;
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
			const cap = maxHbdForSwap(Number(bal.resource_credits), Number(bal.hbd ?? 0));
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
		if (!txState.from || !txState.to) return 'Pick the asset to pay with and the one to receive.';
		if (!txState.fromAmount || txState.fromAmount === '0') return 'Enter an amount to swap.';
		// Already explained inline, on the field that caused it. The Hive-connect
		// prompt sits under "You pay" and names its own way out, so it belongs in
		// this list rather than being restated under the button.
		if (sameCoinError || insufficientBalance || exceedsPoolDepth || hiveSourceNeedsConnect)
			return undefined;
		if (destChoice === 'address' && !destAddress.trim()) {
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
		if (sameCoinError || insufficientBalance || exceedsPoolDepth || hiveSourceNeedsConnect) {
			return undefined;
		}
		if (evmPayout?.belowMin || btcPayoutBelowDust) return undefined;
		return destValid ? undefined : 'recipient';
	});

	let destAddressInput = $state<HTMLTextAreaElement | undefined>();

	/** Put the cursor in the recipient field the swap is waiting for. It is on
	 *  the card in the simple layout too, so this no longer opens Advanced: a
	 *  basic swap to an address is not an expert one. */
	function revealAdvancedInput() {
		requestAnimationFrame(() => destAddressInput?.focus());
	}

	/**
	 * Can the login itself be paid where this output settles on mainnet? Picks
	 * which of the simple layout's two recipient links is offered: "Send to
	 * another address" from the wallet, and back to the wallet only where it
	 * can be paid (otherwise the payout would fall back to Magi, which the
	 * simple layout does not show).
	 */
	const ownWalletPayable = $derived(
		auth.status === 'authenticated' &&
			!!txState.to &&
			canUseMainnetSelf(
				mainnetSwapDest(txState.to.coin.value).value,
				auth.value?.did,
				auth.value?.provider
			)
	);

	/** The simple layout's "Send to another address": the field opens on the
	 *  card, Advanced stays as it is. */
	function sendToAddress() {
		setDestChoice('address');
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

	/**
	 * Who gets paid, in one line, always on screen (M2).
	 *
	 * Every destination control lives under Advanced, which is off on a first
	 * visit — so the card never said who the output was going to, and the
	 * answer was not even constant: it depends on the login and on whether an
	 * address was typed earlier. Showing it is also what makes the stale
	 * `toUsername` class of bug visible instead of silent.
	 */
	const recipientSummary = $derived.by(() => {
		const where = destNetwork.value === Network.magi.value ? 'Magi' : chainLabel;
		const typed = destAddress.trim();
		if (destChoice === 'address') {
			// Nothing typed yet is its own answer, and the only honest one. It
			// used to fall through to the login below, so "Send to address" with
			// an empty field read "To bc1qw508…8f3t4 (you)" — the login's Bitcoin
			// address, named as the recipient of a HIVE payout that will not go
			// there. Harmless while this state was reached only by hand; the
			// mainnet-to-mainnet default opens in it for every wallet login.
			return typed
				? { who: getAccountNameFromAddress(typed), where, mine: false }
				: { who: 'not set yet', where, mine: false };
		}
		const own = getUsernameFromAuth(auth);
		return {
			who: own ? getAccountNameFromAddress(own) : 'your wallet',
			where,
			mine: true
		};
	});

	let dialogOpen = $state(false);
	let toggle = $state<(open?: boolean) => void>(() => {});
	let currentlyOpen: 'from' | 'to' = $state('from');

	// ── Multi-step dialog state ──
	// 'custom' is a drill-in from the Custom chip: custom tokens are NOT listed
	// alongside the native ones, they live one level down behind that chip.
	let dialogStep = $state<'tokens' | 'custom' | 'source' | 'dest'>('tokens');
	/** Which list the 'source' step was reached from, so Back returns there
	 *  rather than always dumping the user back on the top-level chips. */
	let sourceReturnStep = $state<'tokens' | 'custom'>('tokens');
	const dialogBack = $derived(
		dialogStep === 'source' || dialogStep === 'dest'
			? () => {
					dialogStep = sourceReturnStep;
					tempCoinOpt = undefined;
				}
			: dialogStep === 'custom'
				? () => {
						dialogStep = 'tokens';
						tokenSearch = '';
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
		sourceReturnStep = 'tokens';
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

	/** Open the custom-token list. The search box is shared across steps, so
	 *  clear it — a query typed against the native chips shouldn't silently
	 *  filter the list the user just drilled into. */
	function openCustomStep() {
		tokenSearch = '';
		dialogStep = 'custom';
	}

	function closeDialog() {
		toggle(false);
		dialogStep = 'tokens';
		sourceReturnStep = 'tokens';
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
		if (needsHiveConnection(networkValue, auth)) return undefined;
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
	 * different source). TO network is owned by the destChoice effect.
	 */
	function swapPositions() {
		if (!txState.from || !txState.to) return;
		const prevFromCoin = txState.from.coin;
		const prevFromNet = txState.from.network;
		const prevToCoin = txState.to.coin;
		// Tokens swap; FROM keeps its source network ONLY IF the incoming coin
		// can be on it. It used to keep it unconditionally, which turned
		// BTC/Bitcoin -> HIVE into "HIVE on the Bitcoin network" — a pair
		// `send()` cannot classify as a swap, so Review signed a plain BTC
		// transfer instead (H1). TO network is managed by the destChoice
		// $effect — don't set it here (preserve it).
		txState.from = {
			coin: prevToCoin,
			network: flipSourceNetwork(prevToCoin.value, prevFromNet.value)
		};
		txState.to = { coin: prevFromCoin, network: txState.to.network };
	}

	/**
	 * The source network a flip hands the incoming coin. `resolveSourceNetwork`
	 * falls back to the coin's first network, Magi for BTC, which with Advanced
	 * off turned Advanced back on (`magiInPlay`) on a plain HIVE <-> BTC flip
	 * (FX-6). Off, it takes a mainnet this login can pay from, as `leaveMagi`.
	 */
	function flipSourceNetwork(coinValue: string, prevNetValue: string): Network {
		const net = resolveSourceNetwork(coinValue, prevNetValue);
		if (advanced || net.value !== Network.magi.value) return net;
		const opt = findFromOption(coinValue);
		return (opt && selectableNetworks(opt)[0]) || net;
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
	function selectableNetworks(opt: AssetOption): Network[] {
		return opt.networks.filter(
			(n) =>
				isOfferableSwapSource(opt.coin.value, n.value) &&
				isSourceOffered(n.value, auth) &&
				// Magi only with Advanced on (FX-6).
				(advanced || n.value !== Network.magi.value)
		);
	}

	// A source the wallet cannot pay from (kept from before a login switch)
	// falls back to the same coin on Magi.
	//
	// `mustMoveSourceToMagi`, not `canPayFrom`: this effect WRITES, and
	// SendSwap persists what it writes, so it must not fire on a login that has
	// not resolved yet (`{ status: 'pending' }`, no `value`) or the stored Hive
	// source of a Hive login is rewritten to Magi at every page load and saved
	// that way. See sourceNetworks.ts.
	$effect(() => {
		const from = txState.from;
		if (from && mustMoveSourceToMagi(from.network.value, auth)) {
			untrack(() => {
				txState.from = { coin: from.coin, network: Network.magi };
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
	function pickSourceNetwork(coinOpt: AssetOption, cameFrom: 'tokens' | 'custom') {
		const nets = selectableNetworks(coinOpt);
		if (nets.length === 1) {
			confirmFromSelection(coinOpt, nets[0]);
			return;
		}
		tempCoinOpt = coinOpt;
		sourceReturnStep = cameFrom;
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
		// Without Advanced only the mainnet (FX-6); a Magi-only asset has none.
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
	 * A pair already on Magi while Advanced is off: a stored pair or stored
	 * Magi settlement from an earlier visit, a Magi-only output, a source moved
	 * to Magi for a login (`mustMoveSourceToMagi`). Advanced is opened for it,
	 * not remembered, rather than the selection being changed (FX-6).
	 */
	const magiInPlay = $derived(
		txState.from?.network.value === Network.magi.value ||
			destNetworkChoice === 'magi' ||
			toIsMagiOnly
	);
	$effect(() => {
		if (!advanced && magiInPlay) untrack(() => setAdvanced(true, { remember: false }));
	});

	/**
	 * With Advanced off a payout never settles on Magi by itself (FX-6). A
	 * flip, or picking the coin already in the other slot, changes the output
	 * without the destination step, so a Bitcoin wallet flipped onto HBD kept
	 * "my own wallet", which cannot be paid on Hive, and settled on Magi. The
	 * same check as on login and on turning Advanced off runs for every output,
	 * both ways: an address is asked for where the wallet cannot be paid, and
	 * our own switch is undone where it can. A Magi choice is `magiInPlay`'s.
	 * Not on the 'pending' first frame, which reads like a wallet login (as the
	 * login reconcile below).
	 */
	$effect(() => {
		const coin = txState.to?.coin.value;
		if (auth.status === 'pending') return;
		if (!coin || advanced || destNetworkChoice === 'magi' || toIsMagiOnly) return;
		untrack(() => setDestNetworkChoice('mainnet', coin));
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
	function pickDestNetwork(coinOpt: AssetOption, cameFrom: 'tokens' | 'custom') {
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
		sourceReturnStep = cameFrom;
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
		setDestNetworkChoice(net.value === Network.magi.value ? 'magi' : 'mainnet', coinOpt.coin.value);
		confirmToSelection(coinOpt, net);
	}

	/**
	 * Change the settlement chain, from the picker or from the toggle, and keep
	 * the recipient cards honest about it.
	 *
	 * The two directions are symmetric on purpose. Moving to a chain the login
	 * cannot be paid on switches to "Send to address", because otherwise the
	 * choice resolves back to Magi. Moving back to one it CAN be paid on — Magi
	 * above all — undoes exactly that, so the card does not keep asking for an
	 * address the swap no longer needs.
	 *
	 * It does NOT open Advanced. The box holding the address field appears when
	 * the reader asks for it (the checkbox, or "Change" on the recipient bar)
	 * or when they press Review and it is what the swap is waiting for — never
	 * because a chain was selected. The recipient bar is outside Advanced and
	 * says "To not set yet" meanwhile, so the state is visible either way.
	 *
	 * Only our own switch is undone. A user who chose "Send to address" to pay
	 * somebody else keeps it, on Magi as anywhere: paying another account on
	 * Magi is an ordinary thing to want, and silently redirecting the swap back
	 * to the sender would be the worst kind of helpful. Anything typed stays in
	 * the field either way — flipping the card hides it, never clears it.
	 */
	function setDestNetworkChoice(choice: 'magi' | 'mainnet', toCoinValue?: string) {
		destNetworkChoice = choice;
		const target =
			choice === 'magi' ? Network.magi : mainnetSwapDest(toCoinValue ?? txState.to?.coin.value);
		const payableToSelf = canUseMainnetSelf(target.value, auth.value?.did, auth.value?.provider);
		if (!payableToSelf && destChoice === 'wallet') {
			destChoice = 'address';
			destChoiceForcedByChain = true;
		} else if (payableToSelf && destChoiceForcedByChain) {
			destChoice = 'wallet';
			destChoiceForcedByChain = false;
		}
	}

	/**
	 * Make the opening settlement chain reachable for the login that lands.
	 *
	 * The card opens mainnet-to-mainnet (M9) — BTC on Bitcoin to HIVE on Hive
	 * for a first-time visitor — but `resolveDestNetwork` drops a mainnet
	 * payout back to Magi whenever the login cannot be PAID on that chain, and
	 * only says so behind Advanced. So the default read "settles on Magi" for
	 * every BTC, EVM and logged-out visitor, which is not the swap the two
	 * pickers above were showing. `setDestNetworkChoice` already resolves this
	 * exactly — switch to "Send to address", which is the one destination a
	 * login that cannot be paid on the chain can use — but only when the user
	 * operates the toggle; the default never went through it. This runs it for
	 * them, once per login. The box holding that field stays shut: it opens
	 * when they ask for it or when they press Review.
	 *
	 * Keyed on the login rather than fired once, because the answer changes
	 * with it: connect a Hive account afterwards and the same call undoes the
	 * switch (that is the function's symmetric half), so the card stops asking
	 * for an address the swap no longer needs. A destination the USER picked is
	 * never touched — `destChoiceForcedByChain` is cleared the moment they
	 * click a recipient card, and the undo branch is the only one that reads it.
	 */
	let reconciledDestFor = $state<string | undefined>();
	$effect(() => {
		// 'pending' is the first frame of every page load and reads like a
		// wallet login, which would force an address on a Hive account.
		if (auth.status === 'pending') return;
		const key = `${auth.status}:${auth.value?.did ?? ''}`;
		if (reconciledDestFor === key || !txState.to) return;
		reconciledDestFor = key;
		if (destNetworkChoice === 'magi') return;
		untrack(() => setDestNetworkChoice('mainnet', txState.to?.coin.value));
	});

	/** The user picking a recipient card: their choice from here on. */
	function setDestChoice(choice: 'wallet' | 'address') {
		destChoice = choice;
		destChoiceForcedByChain = false;
	}

	function selectToken(token: AssetObject) {
		// Remember the list this pick came from, so Back out of the network step
		// returns to the custom list rather than the top-level chips.
		const cameFrom: 'tokens' | 'custom' = dialogStep === 'custom' ? 'custom' : 'tokens';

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
				pickSourceNetwork(coinOpt, cameFrom);
			} else {
				// User is picking TO and clicked the current FROM token.
				// Swap tokens: old FROM ↔ old TO (each keeps its own network).
				if (txState.from && txState.to) {
					const prevFromCoin = txState.from.coin;
					const prevToCoin = txState.to.coin;
					txState.to = { coin: prevFromCoin, network: txState.to.network };
					// Resolve, don't inherit: handing the new source coin the old
					// one's network is how H1 built "HIVE on the Bitcoin network".
					// The flip above was fixed; this shortcut was missed, and M9
					// made it reachable by making Hive L1 the normal source.
					txState.from = {
						coin: prevToCoin,
						network: flipSourceNetwork(prevToCoin.value, txState.from.network.value)
					};
				}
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
			pickSourceNetwork(coinOpt, cameFrom);
		} else {
			// Ask which chain the output settles on, the same way the source
			// side asks which chain it is paid from.
			pickDestNetwork(coinOpt, cameFrom);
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
				{#if isSelected && !isActive}
					<span class="chip-role-badge">{isFrom ? 'FROM' : 'TO'}</span>
				{/if}
			</button>
		{/each}
		<!-- The custom token in play gets its own chip, beside (not instead of)
		     the category chip: folding the two together hid the only way back
		     into the list, so a second custom token was unreachable once the
		     first was picked. Filtered by the search box like any other token
		     chip; the category chip below always stays. -->
		{#if activeCustomObj && getFilteredTokens([activeCustomObj]).length > 0}
			{@const customIsFrom = activeCustomObj.value === txState.from?.coin.value}
			{@const customIsTo = activeCustomObj.value === txState.to?.coin.value}
			{@const customIsSelected = customIsFrom || customIsTo}
			{@const customIsActive = activeValue !== undefined && activeCustomObj.value === activeValue}
			<button
				class={[
					'token-chip',
					{ active: customIsActive, muted: customIsSelected && !customIsActive }
				]}
				onclick={() => selectToken(activeCustomObj!)}
			>
				<img src={activeCustomObj.icon} alt={activeCustomObj.label} class="chip-icon" />
				<span>{coinDisplayLabel(activeCustomObj)}</span>
				{#if customIsSelected && !customIsActive}
					<span class="chip-role-badge">{customIsFrom ? 'FROM' : 'TO'}</span>
				{/if}
			</button>
		{/if}
		<!-- Custom tokens live only on Magi: with Advanced on (FX-6). -->
		{#if customAssetObjs.length > 0 && advanced}
			<button class="token-chip token-chip-category" onclick={openCustomStep}>
				<img src={CUSTOM_TOKEN_ICON} alt="" class="chip-icon" />
				<span>Custom</span>
				<span class="chip-chevron" aria-hidden="true"><ChevronRight size={14} /></span>
			</button>
		{/if}
	</div>
{/snippet}

<Dialog bind:open={dialogOpen} bind:toggle back={dialogBack}>
	{#snippet title()}Select a token{/snippet}
	{#snippet content()}
		{#if dialogStep === 'tokens'}
			<!-- Step 1: Select a token -->
			{@const generalChips = getFilteredTokens(
				currentlyOpen === 'from' ? fromAssetObjs : toAssetObjs
			).filter(pickable)}
			<div class="dialog-content">
				<div class="token-search-wrapper">
					<Search size={16} />
					<input bind:value={tokenSearch} placeholder="Search tokens..." />
				</div>
				{@render tokenChips(generalChips)}
				<span class="dialog-section-label">ALL ASSETS</span>
				<p class="dialog-hint">Select a token to see your available balances</p>
			</div>
		{:else if dialogStep === 'custom'}
			<!-- Drill-in from the Custom chip. Listed as cards rather than chips:
			     custom tokens are far less familiar than HIVE/HBD/BTC, so the
			     full name and the user's balance earn their space here. -->
			{@const customChips = getFilteredTokens(customAssetObjs)}
			<div class="dialog-content">
				<div class="token-search-wrapper">
					<Search size={16} />
					<input bind:value={tokenSearch} placeholder="Search custom tokens..." />
				</div>
				{#if customChips.length > 0}
					<div class="network-cards">
						{#each customChips as token (token.value)}
							{@const meta = customTokens.find((t) => t.symbol === token.value)}
							<button class="network-card" onclick={() => selectToken(token)}>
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
					<p class="dialog-hint">
						{tokenSearch.trim() ? 'No custom tokens match your search.' : 'No custom tokens yet.'}
					</p>
				{/if}
			</div>
		{:else if (dialogStep === 'source' || dialogStep === 'dest') && tempCoinOpt}
			<!-- Step 2: which chain. Paid FROM on the source side, settled ON on
			     the destination side — the same question asked of both halves,
			     so the chain is never something only Advanced can reach. -->
			{@const isDest = dialogStep === 'dest'}
			{@const generalChips = getFilteredTokens(
				currentlyOpen === 'from' ? fromAssetObjs : toAssetObjs
			).filter(pickable)}
			<div class="dialog-content">
				<!-- The search box vanished on this step, so switching to a
				     different asset meant going Back first — and the chips
				     above are already filtered by the same term. -->
				<div class="token-search-wrapper">
					<Search size={16} />
					<input bind:value={tokenSearch} placeholder="Search tokens..." />
				</div>
				{@render tokenChips(generalChips, tempCoinOpt.coin.value)}
				<span class="dialog-section-label">{isDest ? 'SETTLES ON' : 'ALL ASSETS'}</span>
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
											? 'Stays on Magi — instant, no withdrawal'
											: !canUseMainnetSelf(net.value, auth.value?.did, auth.value?.provider)
												? 'Needs an address to pay'
												: 'Paid to your wallet'}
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
			</div>
		{/if}
	{/snippet}
</Dialog>

<div class="swap-layout">
	<!-- ── Swap Card ── -->
	<div class="swap-col-left">
		<div class="quick-swap-card">
			<!-- Card header: the one switch that reveals every expert control on
			     this screen. The visible "Swap" title is gone — the nav tab and
			     the submit button both already say it, so a third one on the
			     same screen was noise. The heading stays for screen readers,
			     which have no tab or button in view to borrow the name from. -->
			<div class="card-head">
				<h2 class="card-title-a11y">Swap</h2>
				<label class="advanced-toggle">
					<input
						type="checkbox"
						checked={advanced}
						onchange={(e) => setAdvanced(e.currentTarget.checked)}
					/>
					Advanced
				</label>
			</div>
			<!-- You pay -->
			<SwapAmountField
				label="You pay"
				hint="The asset leaving your wallet, and how much of it. Everything below updates from this amount."
				networkLabel={txState.from?.network.label}
				external={!!txState.from && txState.from.network.value !== 'magi'}
				balance={txState.from && maxAmount
					? `Balance: ${maxAmount.toPrettyAmountString()} ${coinDisplayLabel(txState.from.coin)}`
					: undefined}
				coinIcon={txState.from?.coin.icon}
				coinLabel={txState.from ? coinDisplayLabel(txState.from.coin) : undefined}
				onPickToken={() => openDialog('from')}
				usd={inputAmountUsd !== null ? `≈ ${formatUsd(inputAmountUsd)}` : null}
				priceUnavailable={pricesFailed &&
					!!txState.from &&
					!!txState.fromAmount &&
					txState.fromAmount !== '0'}
				amount={fromAmountInput}
				errors={fromErrors}
				minimum={paySideMinimumLine}
			/>

			<!-- The Hive signature this source needs, asked for where the source
			     is chosen. Review is held back until it exists; `send()` refuses
			     the same combination as a backstop. -->
			{#if hiveSourceNeedsConnect && txState.from}
				<HiveSourceConnectNotice
					assetLabel={coinDisplayLabel(txState.from.coin)}
					networkLabel={txState.from.network.label}
					magiOffered={advanced}
				/>
			{/if}

			<!-- Paying from Ethereum without an EVM login: the browser's own
			     wallet signs that transfer at Review. Review is NOT held back —
			     unlike Hive there is nothing to connect first. -->
			{#if evmSourceUsesBrowserWallet && txState.from}
				<EvmSourceWalletNotice assetLabel={coinDisplayLabel(txState.from.coin)} />
			{/if}

			<!-- Swap Arrow -->
			<div class="swap-toggle-wrapper">
				<button
					type="button"
					class={['swap-arrow-btn', { disabled: !canSwapPositions }]}
					disabled={!canSwapPositions}
					onclick={swapPositions}
					aria-label="Swap token positions"
				>
					<span class="arrow-icon arrow-single"><ArrowDown size={16} /></span>
					<span class="arrow-icon arrow-swap"><ArrowUpDown size={16} /></span>
				</button>
			</div>

			<!-- You receive -->
			<SwapAmountField
				label="You receive"
				hint="The estimate at the current pool price, after fees. The exact amount is set when the swap executes — 'Min received' below is the floor you are protected to."
				networkLabel={txState.to?.network.label}
				external={!!txState.to && txState.to.network.value !== 'magi'}
				coinIcon={txState.to?.coin.icon}
				coinLabel={txState.to ? coinDisplayLabel(txState.to.coin) : undefined}
				onPickToken={() => openDialog('to')}
				usd={expectedOutputUsd !== null ? `≈ ${formatUsd(expectedOutputUsd)}` : null}
				priceUnavailable={pricesFailed &&
					!!txState.to &&
					!!txState.toAmount &&
					txState.toAmount !== '0'}
				amount={toAmountInput}
				errors={toErrors}
				minimum={receiveSideMinimumLine}
				arrives={payoutRows ? `Arrives on ${payoutRows.chain}: ${payoutRows.arrives}` : null}
			/>

			<!-- Who gets paid. Not gated on Advanced: the controls are expert,
			     the answer is not. -->
			<div class="recipient-bar">
				<span class="recipient-label">To</span>
				<span class="recipient-who">{recipientSummary.who}</span>
				{#if recipientSummary.mine}<span class="recipient-mine sm-caption">(you)</span>{/if}
				<span class="tag-sep">&middot;</span>
				<span class="recipient-where sm-caption">{recipientSummary.where}</span>
				{#if !advanced}
					{#if destChoice === 'wallet'}
						<button type="button" class="recipient-change" onclick={sendToAddress}>
							Send to another address
						</button>
					{:else if ownWalletPayable}
						<button type="button" class="recipient-change" onclick={() => setDestChoice('wallet')}>
							Send to my wallet
						</button>
					{/if}
				{/if}
			</div>

			<!-- The address, on the card. The simple layout had no field at all: a
			     payout the login cannot receive read "To not set yet" and the only
			     way in was Advanced, which also brings in Magi. -->
			{#if !advanced && destChoice === 'address'}
				<div class="recipient-field">
					<textarea
						bind:this={destAddressInput}
						bind:value={destAddress}
						aria-label="Recipient address"
						placeholder="Paste {recipientHint(recipientTarget)}... *"
						rows="2"
						spellcheck="false"
						autocapitalize="off"
						aria-invalid={!!destError}
						class:empty-required={!destAddress?.trim()}
						class:invalid={!!destError}
					></textarea>
					{#if destError}
						<p class="dest-error sm-caption">{destError}</p>
					{:else if evmPayout && destAddress.trim() && !destValid}
						<p class="dest-error sm-caption">
							Not a valid Ethereum address: 0x and 40 hex characters (a mixed-case address must
							match its checksum).
						</p>
					{/if}
				</div>
			{/if}

			<!-- Route Info -->
			{#if txState.from && txState.to}
				<div class="route-info">
					<span class="route-tags">
						<span class="tag native">Native</span>
						<span class="tag-sep">&middot;</span>
						<span class="tag muted">No wrap</span>
					</span>
				</div>
			{/if}
		</div>
	</div>

	<!-- ── CENTER RIGHT: Deliver To ── -->
	<div class="swap-col-right">
		<!-- Deliver To Section. An expert control: the default swap keeps the
		     asset on Magi in the user's own account, so it only appears under
		     Advanced. The quote summary below it is NOT gated — it shares this
		     column but is what every user reads before confirming. -->
		{#if advanced}
			<div class="deliver-to-card">
				<!-- "Change" on the recipient bar opens this box by switching
				     Advanced on. Without the reverse here, the only way back to
				     the simple layout is the Advanced checkbox at the top of the
				     other card — which is not where the reader is looking, and
				     is not obviously the thing that opened this. -->
				<div class="deliver-head">
					<span class="deliver-label">DELIVER TO</span>
					<button
						type="button"
						class="deliver-hide"
						onclick={() => setAdvanced(false)}
						title="Back to the simple layout: pay to your own wallet, default slippage"
					>
						Hide
					</button>
				</div>

				{#if txState.to}
					<div class="dest-header">
						<CoinNetworkIcon
							coin={toCoin}
							network={txState.to?.network ?? Network.magi}
							size={28}
						/>
						<h3>Where should {coinDisplayLabel(toCoin)} go?</h3>
					</div>
				{/if}

				<!-- Settlement network. Governs BOTH destinations below: whether
				     the output is paid to the user or to a typed address is a
				     separate question from which chain it lands on. -->
				<div class="dest-network-row">
					<span class="dest-network-label">Settlement network</span>
					<div class="dest-network-toggle">
						<button
							class:active={destNetwork.value !== Network.magi.value}
							disabled={mainnetDestImpossible}
							title={mainnetDestBlocked}
							onclick={() => setDestNetworkChoice('mainnet')}>{chainLabel}</button
						>
						<button
							class:active={destNetwork.value === Network.magi.value}
							onclick={() => setDestNetworkChoice('magi')}>Magi Network</button
						>
					</div>
				</div>

				{#if mainnetDestBlocked && destNetworkChoice === 'mainnet'}
					<p class="dest-hint sm-caption">{mainnetDestBlocked}</p>
				{/if}

				<div class="dest-options">
					<button
						class="dest-card"
						class:selected={destChoice === 'wallet'}
						onclick={() => setDestChoice('wallet')}
					>
						<div class="dest-card-icon"><Wallet size={18} /></div>
						<div class="dest-card-info">
							<span class="dest-card-name">My own wallet</span>
							<span class="dest-card-desc sm-caption"
								>Swap to yourself &middot; Settles on {destNetwork.value === Network.magi.value
									? 'Magi'
									: chainLabel}.</span
							>
						</div>
						<div class="dest-radio" class:checked={destChoice === 'wallet'}></div>
					</button>

					{#if destChoice === 'wallet'}
						<!-- Logged out there is no wallet to name, and the label fell
						     through to "EVM" and stated it as fact (L9). -->
						{@const connectedWalletLabel =
							auth.value?.provider === 'aioha'
								? 'HIVE'
								: auth.value?.did?.startsWith('did:pkh:bip122:')
									? 'BTC'
									: 'EVM'}
						{@const settleOn = destNetwork.value === Network.magi.value ? 'Magi' : chainLabel}
						<div class="wallet-settle-info">
							<span class="settle-dot"></span>
							<span class="settle-text">
								{#if auth.status === 'authenticated'}
									{coinDisplayLabel(toCoin)} will settle in your {connectedWalletLabel} wallet on
									{settleOn}.
								{:else}
									Connect a wallet to receive {coinDisplayLabel(toCoin)} on {settleOn}.
								{/if}
							</span>
						</div>
					{/if}

					<button
						class="dest-card"
						class:selected={destChoice === 'address'}
						onclick={() => setDestChoice('address')}
					>
						<div class="dest-card-icon"><Send size={18} /></div>
						<div class="dest-card-info">
							<span class="dest-card-name">Send to address</span>
							<span class="dest-card-desc sm-caption">
								{#if toIsMagiOnly}
									Pay someone else on Magi &middot; a Hive account, 0x or Bitcoin address
								{:else}
									Pay someone else &middot; Settles on the network chosen above
								{/if}
							</span>
						</div>
						<div class="dest-radio" class:checked={destChoice === 'address'}></div>
					</button>
				</div>

				<!-- Address Section -->
				<div class="dest-address-section" class:hidden={destChoice !== 'address'}>
					<textarea
						bind:this={destAddressInput}
						bind:value={destAddress}
						placeholder="Paste {recipientHint(recipientTarget)}... *"
						rows="2"
						spellcheck="false"
						autocapitalize="off"
						aria-invalid={!!destError}
						class:empty-required={destChoice === 'address' && !destAddress?.trim()}
						class:invalid={!!destError}
						disabled={destChoice !== 'address'}
					></textarea>
					{#if destError}
						<p class="dest-error sm-caption">{destError}</p>
					{:else if evmPayout}
						<!-- A payout on Ethereum is not just "it arrives": the bridge's
						     proving fee and the chain's gas come out of the amount, and
						     below its minimum withdrawal it cannot go at all. -->
						{@const unit = coinDisplayLabel(evmPayout.coin)}
						{@const dec = evmPayout.coin.decimalPlaces}
						<p class="dest-hint sm-caption">
							{unit} is sent to this address on {ETH_NETWORK} by the bridge. {ETH_PAYOUT_NOTE} Its proving
							fee ({shortUnits(evmPayout.proofFee, dec)}
							{unit}) and the Ethereum gas come out of the amount.
							{#if payoutLine?.arrives != null && payoutLine.gas != null}
								Ethereum gas now: {shortUnits(payoutLine.gas, dec)}
								{unit}. Arrives: about {shortUnits(payoutLine.arrives, dec)}
								{unit}.
							{:else if payoutGas.status === 'legacy'}
								The bridge takes the most the Ethereum gas can cost{evmPayout.coin.value ===
								Coin.usdc.value
									? ' (up to half its minimum withdrawal, in USDC)'
									: ''} and returns the unused part to your Magi account after the payout settles.
							{:else if payoutGas.status === 'unavailable'}
								The bridge is waiting for a fresh Ethereum block: the payout goes out as soon as it
								can, usually within minutes.
							{/if}
						</p>
						{#if payoutLine?.heavy}
							<p class="dest-error sm-caption">
								Ethereum gas is more than a tenth of this payout: a larger swap loses less to it.
							</p>
						{/if}
						{#if destChoice === 'address' && destAddress.trim() && !destValid}
							<p class="dest-error sm-caption">
								Not a valid Ethereum address: 0x and 40 hex characters (a mixed-case address must
								match its checksum).
							</p>
						{/if}
						<!-- Under the minimum withdrawal: said on the receive field
						     (toErrors), where it shows with Advanced off too. -->
					{:else}
						<p class="dest-hint sm-caption">
							{coinDisplayLabel(toCoin)} arrives on {destNetwork.value === Network.magi.value
								? 'Magi'
								: chainLabel} &mdash; accepts {recipientHint(recipientTarget)}
						</p>
					{/if}
				</div>
			</div>
		{/if}
		<!-- Fees Section (collapsible) -->
		{#if txState.from && txState.to}
			{@const toDec = txState.to.coin.decimalPlaces}
			{@const toUnit = coinDisplayLabel(txState.to.coin)}
			<SwapFees
				bind:slippageBps
				{advanced}
				{priceImpactPct}
				expectedOutput={swapResult
					? `${formatSmallUnits(shownExpectedOutput, toDec)} ${toUnit}`
					: undefined}
				expectedOutputUsd={expectedOutputUsd !== null
					? `\u2248 ${formatUsd(expectedOutputUsd)}`
					: null}
				minAmountOut={swapResult
					? `${formatSmallUnits(shownMinAmountOut, toDec)} ${toUnit}`
					: undefined}
				minAmountOutUsd={minAmountOutUsd !== null ? `\u2248 ${formatUsd(minAmountOutUsd)}` : null}
				protocolFeeUsd={totalSwapFeeUsd !== null
					? `\u2248 ${formatUsdCost(totalSwapFeeUsd)}`
					: null}
				{swapFeePct}
				twoHop={!!swapResult?.hop1Fee}
				{exchangeFeePct}
				hasQuote={!!swapResult}
				{poolLoadFailed}
				{poolLoadingRetry}
				onRetry={() => loadPoolsWithRetry()}
				payout={payoutRows}
				valueLossPct={swapValueLossPct}
			/>
		{/if}
	</div>
</div>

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

<!-- The amount inputs and the inline errors stay here: they are bound to the
     swap state machine and to the quote effect above, and SwapAmountField is
     only the chrome around them. -->
{#snippet fromAmountInput()}
	<AmountInput
		bind:coinAmount={inputAmount}
		coinOpts={amountInputCoinOpts}
		{minAmount}
		maxAmount={maxSendable}
		hideUnit
		hideUsd
		hideNetwork
	/>
{/snippet}

{#snippet toAmountInput()}
	<!-- Recreate AmountInput on zero↔non-zero so its initializer produces an
	     empty placeholder ('') instead of "0". -->
	{#key outputAmount.amount === 0}
		<AmountInput
			coinAmount={outputAmount}
			coinOpts={toAmountCoinOpts}
			hideUnit
			hideUsd
			hideNetwork
			disabled
		/>
	{/key}
{/snippet}

{#snippet fromErrors()}
	{#if sameCoinError}
		<span class="section-error-inline">Select a different token</span>
	{:else if insufficientBalance && txState.from}
		<span class="section-error-inline"
			>{paysBitcoinFee
				? `Not enough BTC for the amount plus the network fee (about ${$btcSendFeeReserve} sats)`
				: `Insufficient ${coinDisplayLabel(txState.from.coin)} balance`}</span
		>
	{:else if exceedsPoolDepth}
		<span class="section-error-inline">Insufficient pool liquidity — try a smaller amount</span>
	{/if}
{/snippet}

{#snippet toErrors()}
	<!-- Echo the pool-depth problem on the receive side: when the input
	     overflows the pool the calc clamps expectedOutput to 0 and the field
	     renders empty, which otherwise reads as "nothing happened". The other
	     two cases already show on the pay side. -->
	{#if exceedsPoolDepth}
		<span class="section-error-inline">Pool can't absorb this amount</span>
	{:else if btcPayoutBelowDust && btcPayoutFee}
		<span class="section-error-inline"
			>Too small to send on Bitcoin: after the miner fee (at least {btcPayoutFee.minSats} sats) it is
			under the {BTC_DUST_SATS}-sat dust line. Swap a larger amount.</span
		>
	{:else if evmPayout?.belowMin && evmPayout.minOut != null}
		<!-- It used to be said only inside Advanced, and only for a typed
		     address: the simple card (and a wallet paid to itself) greyed out
		     Review with "Minimum 0.01 ETH" as the only clue. -->
		<span class="section-error-inline">
			{#if evmPayout.min == null}
				Loading the bridge's minimum withdrawal&hellip;
			{:else}
				A payout on Ethereum needs at least {shortUnits(
					evmPayout.min,
					evmPayout.coin.decimalPlaces
				)}
				{coinDisplayLabel(evmPayout.coin)} after the bridge's proving fee (its minimum withdrawal): swap
				a larger amount.
			{/if}
		</span>
	{/if}
{/snippet}

<style lang="scss">
	.recipient-bar {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.375rem;
		margin: 0.5rem 0 0;
		padding: 0.5rem 0.75rem;
		border-radius: 12px;
		background: var(--alt-field-2, rgba(0, 0, 0, 0.18));
		font-size: var(--text-sm);
	}
	.recipient-label {
		color: var(--dash-text-muted);
	}
	.recipient-who {
		font-weight: 600;
		color: var(--dash-text-primary);
		overflow-wrap: anywhere;
	}
	.recipient-mine,
	.recipient-where {
		color: var(--dash-text-muted);
	}
	.recipient-change {
		margin-left: auto;
		border: none;
		background: transparent;
		padding: 0 0.25rem;
		font: inherit;
		font-size: var(--text-sm);
		color: var(--dash-accent-purple);
		cursor: pointer;
		text-decoration: underline;
	}

	.recipient-field {
		display: flex;
		flex-direction: column;
		gap: 0.375rem;
		margin: 0.5rem 0 0;
		textarea {
			width: 100%;
			box-sizing: border-box;
			padding: 0.625rem;
			border: 1px solid var(--dash-input-border);
			border-radius: 12px;
			background-color: var(--dash-swap-field-bg);
			color: var(--dash-text-primary);
			font: inherit;
			font-size: var(--text-sm);
			resize: vertical;
		}
		.dest-error {
			margin: 0;
		}
	}

	.review-blocker {
		margin: 0 0 0.25rem;
		text-align: center;
		color: var(--dash-text-muted);
	}

	/* ── Card header: the Advanced switch ──────────────────────────────── */
	.card-head {
		display: flex;
		align-items: center;
		/* The title is hidden, so the switch is the only thing laid out here;
		   `space-between` would send it to the left edge. */
		justify-content: flex-end;
		gap: 0.5rem;
		padding: 6px 8px 10px 14px;
	}
	/* Kept in the accessibility tree, out of the layout. Clipped rather than
	   `display: none`, which would drop it from the tree along with the
	   document outline it gives the card. */
	.card-title-a11y {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		padding: 0;
		border: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.advanced-toggle {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		height: 34px;
		padding: 0 10px;
		border-radius: 999px;
		font-size: 13px;
		font-weight: 600;
		color: var(--dash-text-secondary);
		cursor: pointer;
		user-select: none;
	}
	.advanced-toggle:hover {
		color: var(--dash-text-primary);
	}
	/* Size, shape and colour come from the `.alt-root input[type='checkbox']`
	   rule in redesign.scss, so every checkbox on the new shell matches. */

	/* ═══ Layout ═══ */
	.swap-layout {
		display: flex;
		flex-direction: column;
		gap: 10px;
		max-width: 480px;
		min-width: 320px;
		width: 100%;
		margin: 0 auto;
		padding: 0.5rem;
		box-sizing: border-box;
	}
	/* On wide screens (sidebar visible) give the card a bit more room */
	@media screen and (min-width: 860px) {
		.swap-layout {
			max-width: 560px;
		}
	}
	.swap-col-left {
		display: flex;
		flex-direction: column;
		gap: 0;
		min-width: 0;
	}
	.swap-col-right {
		display: flex;
		flex-direction: column;
		gap: 16px;
		min-width: 0;
		padding-bottom: 16px;
	}

	/* ── Quick Swap Card ── */
	.quick-swap-card {
		background: var(--dash-card-bg);
		border: 1px solid var(--dash-card-border);
		border-radius: 27px;
		box-shadow: var(--dash-card-shadow);
		padding: 1rem;
		width: 100%;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		gap: 0;
	}

	/* ── Swap Toggle ── */
	.swap-toggle-wrapper {
		display: flex;
		justify-content: center;
		padding: 0.125rem 0;
		position: relative;
		z-index: 1;
	}
	.swap-arrow-btn {
		all: unset;
		width: 2.25rem;
		height: 2.25rem;
		border-radius: 50%;
		border: 1px solid rgba(111, 106, 248, 0.4);
		background: var(--dash-card-bg);
		color: #6f6af8;
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		transition:
			background-color 0.25s,
			border-color 0.25s,
			color 0.25s;
		position: relative;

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
			background: #6f6af8;
			border-color: #6f6af8;
			color: #fff;
			.arrow-single {
				opacity: 0;
			}
			.arrow-swap {
				opacity: 1;
			}
		}
		&:active:not(:disabled) {
			transform: scale(0.9);
		}
		&.disabled,
		&:disabled {
			cursor: not-allowed;
			color: var(--dash-text-muted);
			border-color: var(--dash-card-border);
		}
	}

	/* ── Same Coin Error ── */
	/* ── Route Info ── */
	.route-info {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		padding: 0.375rem 0 0.125rem;
		font-size: 0.75rem;
	}
	.route-tags {
		display: flex;
		align-items: center;
		gap: 0.375rem;
	}
	.tag.native {
		color: var(--dash-accent-green);
		font-weight: 500;
		&::before {
			content: '';
			display: inline-block;
			width: 6px;
			height: 6px;
			border-radius: 50%;
			background-color: var(--dash-accent-green);
			margin-right: 0.25rem;
		}
	}
	.tag-sep {
		color: var(--dash-text-muted);
	}
	.tag.muted {
		color: var(--dash-text-muted);
	}

	.section-error-inline {
		font-size: var(--text-xs);
		color: var(--negative-text, #f87171);
		font-family: 'Nunito Sans', sans-serif;
		font-weight: 500;
		margin-left: auto;
	}
	/* ═══ Right Column: Deliver To ═══ */
	.deliver-to-card {
		background: var(--dash-card-bg);
		border: 1px solid var(--dash-card-border);
		border-radius: 27px;
		box-shadow: var(--dash-card-shadow);
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}
	.deliver-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.deliver-label {
		color: var(--dash-text-muted);
		font-size: 0.7rem;
		font-weight: 600;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}
	/* Deliberately the same affordance as the "Change" link that opens this,
	   so the pair reads as one toggle rather than two unrelated controls. */
	.deliver-hide {
		border: none;
		background: transparent;
		padding: 0 0.25rem;
		font: inherit;
		font-size: var(--text-sm);
		color: var(--dash-accent-purple);
		cursor: pointer;
		text-decoration: underline;
	}
	.dest-header {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		flex-wrap: wrap;
		h3 {
			margin: 0;
			font-size: var(--text-xl);
			font-weight: 600;
			color: var(--dash-text-primary);
		}
	}

	/* ── Destination Options ── */
	.dest-options {
		display: flex;
		flex-direction: column;
		gap: 0.625rem;
	}
	.dest-card {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		padding: 0.875rem 1rem;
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
		&.selected {
			border-color: var(--dash-accent-purple);
			background: var(--dash-card-bg);
		}
		&:hover:not(.selected):not(:disabled) {
			border-color: var(--dash-card-border);
			background-color: var(--dash-surface);
		}
		/* Magi-only target asset: mainnet settlement doesn't exist for it. */
		&:disabled {
			cursor: not-allowed;
			opacity: 0.45;
		}
		.dest-card-icon {
			width: 2rem;
			height: 2rem;
			display: flex;
			align-items: center;
			justify-content: center;
			border-radius: 12px;
			background-color: var(--dash-surface);
			flex-shrink: 0;
			color: var(--dash-text-secondary);
		}
		.dest-card-info {
			flex: 1;
			display: flex;
			flex-direction: column;
			gap: 0.125rem;
			min-width: 0;
		}
		.dest-card-name {
			font-weight: 600;
			font-size: 0.875rem;
		}
		.dest-card-desc {
			color: var(--dash-text-muted);
		}
	}
	.dest-radio {
		width: 1.125rem;
		height: 1.125rem;
		border: 2px solid var(--dash-card-border);
		border-radius: 50%;
		flex-shrink: 0;
		position: relative;
		transition: border-color 0.15s ease;
		&.checked {
			border-color: var(--dash-accent-purple);
			&::after {
				content: '';
				position: absolute;
				top: 3px;
				left: 3px;
				width: calc(100% - 6px);
				height: calc(100% - 6px);
				border-radius: 50%;
				background-color: var(--dash-accent-purple);
			}
		}
	}
	.wallet-settle-info {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.625rem 0.875rem;
		background-color: rgba(108, 92, 231, 0.08);
		border: 1px solid rgba(108, 92, 231, 0.2);
		border-radius: 12px;
		margin-top: -0.25rem;
	}
	.settle-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background-color: var(--dash-accent-green);
		flex-shrink: 0;
	}
	.settle-text {
		color: var(--dash-accent-green);
		font-size: 0.75rem;
		font-family: 'Noto Sans Mono Variable', monospace;
	}

	/* ── Address Section ── */
	.dest-address-section {
		display: flex;
		flex-direction: column;
		gap: 0.625rem;
		transition: opacity 0.15s ease;
		&.hidden {
			opacity: 0;
			pointer-events: none;
			max-height: 0;
			overflow: hidden;
			margin: 0;
			gap: 0;
		}
		textarea {
			width: 100%;
			box-sizing: border-box;
			padding: 0.625rem;
			border: 1px solid var(--dash-input-border);
			border-radius: 12px;
			background-color: var(--dash-swap-field-bg);
			color: var(--dash-text-primary);
			font: inherit;
			font-size: var(--text-sm);
			resize: none;
			transition: border-color 0.15s ease;
			&::placeholder {
				color: var(--dash-text-muted);
			}
			&.empty-required {
				border-color: rgba(226, 89, 91, 0.5);
			}
		}
	}
	.dest-network-row {
		display: flex;
		flex-direction: column;
		gap: 0.375rem;
	}
	.dest-network-label {
		font-size: var(--text-sm);
		color: var(--dash-text-muted);
	}
	.dest-network-toggle {
		display: flex;
		gap: 0;
		border: 1px solid var(--dash-input-border);
		border-radius: 12px;
		overflow: hidden;
		button {
			flex: 1;
			padding: 0.5rem 0.75rem;
			border: none;
			background: transparent;
			color: var(--dash-text-muted);
			font: inherit;
			font-size: var(--text-sm);
			cursor: pointer;
			transition:
				background-color 0.15s ease,
				color 0.15s ease;
			&.active {
				background-color: var(--dash-accent-purple);
				color: var(--dash-text-primary);
			}
			&:not(.active):hover:not(:disabled) {
				background-color: var(--dash-surface);
			}
			&:disabled {
				opacity: 0.45;
				cursor: not-allowed;
			}
		}
	}
	.dest-error {
		color: var(--alt-red, #ff6b6b);
	}
	textarea.invalid {
		border-color: var(--alt-red, #ff6b6b);
	}
	.dest-hint {
		margin: 0;
		color: var(--dash-text-muted);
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

	/* The Custom chip stands for a category, not a token — a dashed edge and
	   the chevron distinguish it from the concrete assets beside it. */
	.token-chip-category {
		border-style: dashed;
		.chip-chevron {
			display: inline-flex;
			align-items: center;
			margin-left: -0.15rem;
			color: var(--dash-text-muted);
		}
		&:hover .chip-chevron {
			color: var(--dash-text-primary);
		}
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
	.dialog-hint {
		color: var(--dash-text-muted);
		font-size: var(--text-sm);
		text-align: center;
		margin: 1rem 0 0;
	}
	.token-chip.active {
		border-color: var(--dash-accent-purple);
		background-color: rgba(111, 106, 248, 0.15);
	}
	.token-chip.muted {
		position: relative;
		border-color: var(--dash-accent-purple);
	}
	.chip-role-badge {
		position: absolute;
		top: -0.4rem;
		left: 50%;
		transform: translateX(-50%);
		font-size: 0.5rem;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: #fff;
		background: var(--dash-accent-purple, #6f6af8);
		border-radius: 4px;
		padding: 0.15rem 0.3rem 0.1rem;
		line-height: 1;
		pointer-events: none;
		z-index: 1;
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
			padding: 1rem;
		}
		.deliver-to-card {
			padding: 1rem;
		}
		.dest-header h3 {
			font-size: var(--text-lg);
		}
		.dest-card {
			padding: 0.75rem;
			gap: 0.5rem;
		}
		.dest-network-toggle button {
			padding: 0.375rem 0.5rem;
			font-size: var(--text-xs);
		}
		.waiting-overlay .waiting-card {
			margin-top: 15%;
			margin-left: 1rem;
			margin-right: 1rem;
		}
		/* Slippage: label on first line, pills on second line */
	}
</style>
