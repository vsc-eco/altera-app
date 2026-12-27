<script lang="ts">
	import { isEvmBridgeCoin } from '$lib/magiTransactions/evmBridge';
	import { getAuth } from '$lib/auth/store';
	import { solveNetworkConstraints, optionsEqual } from '$lib/sendswap/utils/sendUtils';
	import { SwapTxState, provideTxState } from '$lib/sendswap/utils/txState.svelte';
	import swapOptions, {
		getFromOption,
		getToOption,
		Coin,
		Network,
		type CoinOnNetwork
	} from '$lib/sendswap/utils/sendOptions';
	import {
		SWAP_QUICK_PREF_KEY,
		loadSwapSelection,
		saveSwapSelection,
		findFromOpt,
		findToOpt,
		findNetwork
	} from '$lib/sendswap/utils/swapPersistence';
	import { getUsernameFromAuth } from '$lib/getAccountName';
	import { assetCard, type AssetObject } from '$lib/sendswap/components/info/SendSnippets.svelte';
	import AmountInput from '$lib/currency/AmountInput.svelte';
	import { CoinAmount, formatUsdCost } from '$lib/currency/CoinAmount';
	import { usdPerUnit } from '$lib/currency/convert';
	import Tooltip from '$lib/components/Tooltip.svelte';
	import Dialog from '$lib/zag/Dialog.svelte';
	import Clipboard from '$lib/zag/Clipboard.svelte';
	import {
		accountBalance,
		evmMinWithdrawal,
		evmProofFee,
		getBalanceSmallestUnits,
		type AccountBalance
	} from '$lib/stores/currentBalance';
	import { BTC_SENDER_REFUNDS_ACTIVE, EVM_BRIDGE_ENABLED } from '$lib/constants';
	import { checkReceiverFormat, receiverPlaceholder } from '$lib/sendswap/utils/receiverFormat';
	import { btcSendFeeReserve, maxSendableSats } from '$lib/stores/btcSpendable';
	import { untrack } from 'svelte';
	import { ArrowDown, ArrowUpDown, ChevronDown, Search } from '@lucide/svelte';
	import { getHiveAssetName, getHbdAssetName, isVscTestnet } from '$lib/../client';
	import { modal } from '$lib/auth/reown';
	import {
		fetchTypedPoolDepths,
		calculateSwap,
		calculateTwoHopSwap,
		getOrderedDepthsFor,
		checkExceedsPoolDepth,
		calculatePriceImpact,
		swapFeeExceedsGuard,
		swapFeeGuardMessage,
		buildSwapRoute,
		calculateRouteSwap,
		exceedsPoolDepthForRoute,
		priceImpactForRoute,
		swapFeeLabelPct,
		type SwapHop,
		type TypedPoolDepths,
		type SwapCalcResult
	} from '$lib/pools/swapCalc';
	import {
		getHiveSwapOp,
		getBtcApproveOp,
		alteraFeePct,
		hasQuoteMinimum,
		hivePaidSwapRcShortfall,
		SWAP_NEEDS_QUOTE_MESSAGE
	} from '$lib/magiTransactions/hive/vscOperations/swap';
	import { getHiveDepositOp } from '$lib/magiTransactions/hive/vscOperations/deposit';
	import { retryWithBackoff } from '$lib/pools/retryWithBackoff';
	import {
		btcPayoutShortfallMessage,
		evmPayoutShortfallMessage,
		HIVE_RETURN_PAYOUT_EXTRA_RC,
		rcShortfallMessage,
		sizeBtcPayoutSwap,
		sizeEvmPayoutSwap
	} from '$lib/magiTransactions/hive/vscOperations/rcSizing';
	import { prepareWalletRouterSwap } from '$lib/magiTransactions/eth/walletRouterSwap';
	import {
		ethPayoutGasLimit,
		fetchEvmPayoutGas,
		gasForLimit,
		payoutArrival,
		type EvmPayoutGas
	} from '$lib/magiTransactions/eth/payoutFee';
	import {
		estimateBtcUnmapFee,
		type BtcFeeEstimate
	} from '$lib/magiTransactions/bitcoin/btcFeeEstimate';
	import { payoutFeeLimit } from '$lib/sendswap/utils/payoutFeeLimit';
	import { executeTx } from '$lib/magiTransactions/hive';
	import { addLocalTransaction } from '$lib/stores/localStorageTxs';
	import {
		createClient,
		signAndBrodcastTransaction,
		type CallContractTransaction
	} from '$lib/magiTransactions/eth/client';
	import { wagmiSigner } from '$lib/magiTransactions/eth/wagmi';
	import { wagmiConfig } from '$lib/auth/reown';
	import ReviewSwap from '$lib/sendswap/stages/ReviewSwap.svelte';
	import PillButton from '$lib/PillButton.svelte';
	import QRCode from 'qrcode';
	import DepositAddressNotice from '$lib/sendswap/components/DepositAddressNotice.svelte';
	import BtcSenderNotice from '$lib/sendswap/components/BtcSenderNotice.svelte';
	import BtcRefundAddressField from '$lib/sendswap/components/BtcRefundAddressField.svelte';
	import { ETH_NETWORK, ETH_PAYOUT_NOTE } from '$lib/sendswap/utils/ethNetworkCopy';
	import {
		btcAddressNetwork,
		buildBtcSwapInstruction,
		checkBtcRefundAddress,
		hasBtcSwapMinAmountOut,
		loginHasBtcRefundAddress,
		hiveAccountExists,
		isOwnHiveAccount,
		requestBtcSwapDepositAddress
	} from '$lib/magiTransactions/bitcoin/swapDeposit';

	const auth = $derived(getAuth()());

	/**
	 * QuickSwap exposes only native mainnet chains — never Magi-mapped.
	 * Returns the right Network for a given coin: btcMainnet for BTC,
	 * hiveMainnet for HIVE/HBD/sHBD, falling back to the coin's first
	 * non-magi-non-lightning network otherwise.
	 */
	function nativeNetworkFor(coinValue: string): Network {
		if (coinValue === Coin.btc.value) return Network.btcMainnet;
		if (coinValue === Coin.eth.value || coinValue === Coin.usdc.value) return Network.ethMainnet;
		if (
			coinValue === Coin.hive.value ||
			coinValue === Coin.hbd.value ||
			coinValue === (Coin.shbd?.value ?? '')
		)
			return Network.hiveMainnet;
		// Generic fallback: first non-magi, non-lightning network on the coin
		const opt = getFromOption(coinValue);
		const native = opt?.networks.find(
			(n) => n.value !== Network.magi.value && n.value !== Network.lightning.value
		);
		return native ?? Network.hiveMainnet;
	}

	const txState = new SwapTxState();
	provideTxState(txState);

	function applyStartDetails() {
		const stored = loadSwapSelection(SWAP_QUICK_PREF_KEY);
		const btcFromOption = getFromOption(Coin.btc.value);
		const hiveFromOption = getFromOption(Coin.hive.value);
		const btcToOption = getToOption(Coin.btc.value);
		const hiveToOption = getToOption(Coin.hive.value);

		const isReownBtc =
			auth.value?.provider === 'reown' && auth.value.did?.startsWith('did:pkh:bip122:');
		const isHive = auth.value?.provider === 'aioha';

		const defaultFrom = isReownBtc ? btcFromOption : isHive ? hiveFromOption : btcFromOption;
		const defaultTo = isReownBtc ? hiveToOption : isHive ? btcToOption : hiveToOption;

		// A saved source this login cannot pay from is not restored (owner,
		// 17.12): a Hive login that once picked BTC opens on HIVE again.
		const storedFrom = findFromOpt(stored?.fromCoin);
		const fromOpt = isReownBtc
			? btcFromOption
			: storedFrom && isFromTokenAllowed(storedFrom.coin.value)
				? storedFrom
				: defaultFrom;
		const storedTo = isReownBtc ? hiveToOption : (findToOpt(stored?.toCoin) ?? defaultTo);
		// The source fell back to the default and now matches the saved target
		// (BTC -> HIVE saved, HIVE restored): take the default target instead.
		const toOpt =
			storedTo && fromOpt && storedTo.coin.value === fromOpt.coin.value ? defaultTo : storedTo;
		const fromNet = fromOpt ? nativeNetworkFor(fromOpt.coin.value) : undefined;
		const toNet = toOpt ? nativeNetworkFor(toOpt.coin.value) : undefined;

		// Reown swap rails through Lightning even though neither from (e.g.
		// BTC mainnet) nor to (e.g. HIVE mainnet) is the Lightning network.
		// getIntermediaryNetwork(from, to) would pick magi — override here.
		txState.railOverride = Network.lightning;
		txState.from = fromOpt && fromNet ? { coin: fromOpt.coin, network: fromNet } : undefined;
		txState.to = toOpt && toNet ? { coin: toOpt.coin, network: toNet } : undefined;
	}

	let swapDetailsInitialized = $state(false);
	$effect(() => {
		if (!auth.value || swapDetailsInitialized) return;
		swapDetailsInitialized = true;
		applyStartDetails();
	});

	// Persist the user's QuickSwap source/target selection (own key — does
	// not share state with the /swap page persistence). Partial state is
	// allowed: save as soon as either side is populated.
	// IMPORTANT: read the store fields BEFORE the gate so they're tracked
	// as dependencies on the first (gated) effect run — otherwise this
	// effect would never re-fire when the user changes a selection.
	$effect(() => {
		const fromCoin = txState.from?.coin.value;
		const fromNetwork = txState.from?.network.value;
		const toCoin = txState.to?.coin.value;
		const toNetwork = txState.to?.network.value;
		if (!swapDetailsInitialized) return;
		if (fromCoin || toCoin) {
			saveSwapSelection(SWAP_QUICK_PREF_KEY, { fromCoin, fromNetwork, toCoin, toNetwork });
		}
	});

	// The receiver is never filled in from the login: the field opens empty
	// and the swap waits for an address (owner, 17.12).

	let { assetOptions, networkOptions } = $state<ReturnType<typeof solveNetworkConstraints>>({
		assetOptions: [],
		networkOptions: []
	});
	$effect(() => {
		// `txState.rail` here picks up `railOverride` (forced to lightning in
		// `applyStartDetails` for QuickSwap's Reown-BTC-via-Lightning route).
		// This read is for UI option-filtering ONLY — `solveNetworkConstraints`
		// uses it to constrain which coin/network options the picker exposes.
		// Broadcast routing does NOT read this; `decideBroadcast` (which
		// `StepsMachine.initSend()` calls) computes the intermediary from
		// `from`/`to` directly. The split is pinned by tests in
		// broadcastDecision.test.ts ("railOverride is deliberately NOT read").
		const result = solveNetworkConstraints(
			txState.rail,
			getFromOption(txState.from?.coin.value),
			txState.to?.network,
			auth.value?.did,
			txState.from?.network,
			true
		);
		if (!optionsEqual(result.assetOptions, assetOptions)) assetOptions = result.assetOptions;
		if (!optionsEqual(result.networkOptions, networkOptions))
			networkOptions = result.networkOptions;
	});

	// From tokens: all available coins (BTC, HIVE, HBD) — exclude sHBD. ETH and
	// USDC are not a source on this card: a payment from Ethereum must carry its
	// instructions in a transaction the user's own Ethereum wallet signs (the
	// /swap page). ETH and USDC already held on Magi are swapped on /swap too.
	const fromAssetObjs: AssetObject[] = $derived(
		swapOptions.from
			.filter((opt) => opt.coin.value !== Coin.shbd?.value && !isEvmBridgeCoin(opt.coin))
			.map((opt) => ({
				...opt.coin,
				snippet: assetCard,
				snippetData: {
					fromOpt: opt,
					net: opt.networks?.[0] || Network.magi,
					size: 'medium'
				}
			}))
	);
	// To tokens: all coins Magi supports (show all, not just those with balance) — exclude sHBD.
	// ETH and USDC (paid out on Ethereum) once their pool has liquidity.
	const toAssetObjs: AssetObject[] = $derived(
		swapOptions.to
			.filter(
				(opt) =>
					opt.coin.value !== Coin.shbd?.value &&
					(!isEvmBridgeCoin(opt.coin) ||
						// Paid on Ethereum (destination_chain ETH, the 0x address
						// as did:pkh): a Hive login through the router, a Bitcoin
						// wallet through the BTC contract's deposit swap, which pays
						// out on Ethereum and refunds the sender since 567c207.
						(evmSwapCoins.has(opt.coin.value) &&
							(auth.value?.provider === 'aioha' ||
								(BTC_SENDER_REFUNDS_ACTIVE && !!auth.value?.did?.startsWith('did:pkh:bip122:')))))
			)
			.map((opt) => ({
				...opt.coin,
				snippet: assetCard,
				snippetData: { fromOpt: opt, net: Network.magi, size: 'medium' }
			}))
	);

	let possibleCoins: CoinOnNetwork[] = $derived.by(() => {
		const result: CoinOnNetwork[] = [];
		if (txState.from) result.push(txState.from);
		if (txState.to) result.push(txState.to);
		const btcIndex = result.findIndex((c) => c.coin.value === Coin.btc.value);
		if (btcIndex !== -1) {
			result.splice(btcIndex + 1, 0, { coin: Coin.sats, network: result[btcIndex].network });
		}
		return result;
	});

	// Single-option list for From amount input so AmountInput does not show internal dropdown
	const fromOnlyCoinOpts: CoinOnNetwork[] = $derived(txState.from ? [txState.from] : []);

	// Single-option list for To amount input
	const toOnlyCoinOpts: CoinOnNetwork[] = $derived(txState.to ? [txState.to] : []);

	let inputAmount = $state(new CoinAmount(0, Coin.unk));
	let toInputAmount = $state(new CoinAmount(0, Coin.unk));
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
		if (toInputAmount.coin.value === txState.to.coin.value) {
			const amt = toInputAmount.toAmountString();
			if (amt !== txState.toAmount) txState.toAmount = amt;
		} else {
			toInputAmount.convertTo(txState.to.coin, Network.lightning).then((amt) => {
				if (txState.toAmount !== amt.toAmountString()) {
					txState.toAmount = amt.toAmountString();
				}
			});
		}
	});

	let fromInTo = $state('');
	$effect(() => {
		if (txState.from && txState.to) {
			new CoinAmount(1, txState.from.coin)
				.convertTo(txState.to.coin, Network.lightning)
				.then((amt) => {
					fromInTo = formatRateAmount(amt);
				});
		}
	});

	// Unrounded: a 1-unit CoinAmount converted to USD rounds to whole cents, so
	// a sub-cent custom token read $0 and its fee's "≈ $" never showed.
	let toPriceUsdRaw = $state(0);
	$effect(() => {
		if (txState.to) {
			usdPerUnit(txState.to.coin)
				.then((usd) => {
					toPriceUsdRaw = usd;
				})
				.catch(() => {
					toPriceUsdRaw = 0;
				});
		}
	});

	let priceImpactPct = $derived.by(() => {
		const fromCoinDef = txState.from;
		const toCoinDef = txState.to;
		const fromAmount = txState.fromAmount;
		if (!fromCoinDef || !toCoinDef || !fromAmount || fromAmount === '0') return 0;
		if (!swapResult || swapResult.expectedOutput <= 0n) return 0;
		const fromAmountInt = new CoinAmount(fromAmount, fromCoinDef.coin).amount;
		if (!Number.isFinite(fromAmountInt) || fromAmountInt <= 0) return 0;
		if (evmRoute) return priceImpactForRoute(BigInt(fromAmountInt), evmRoute);
		return calculatePriceImpact(
			BigInt(fromAmountInt),
			fromCoinDef.coin.value,
			toCoinDef.coin.value,
			hiveHbdPool,
			btcHbdPool
		);
	});

	/**
	 * Formats a coin amount for the Rate row — always decimal notation, no scientific
	 * notation, trailing zeros stripped, thousands separator on the integer part only.
	 *   0.00000079 BTC  (not "7.900e-7 BTC" or "0.00000079000000 BTC")
	 *   0.07 HBD        (not "0.070 HBD")
	 *   1,265,822 HIVE
	 */
	function formatRateAmount(amt: CoinAmount<Coin>): string {
		const val = amt.toNumber();
		if (val === 0) return `0 ${amt.getDisplayUnit()}`;
		// ETH has 18 places; 10 is plenty for a rate (1 HBD = 0.0005850513 ETH).
		const fixed = val
			.toFixed(Math.min(amt.coin.decimalPlaces, 10))
			.replace(/(\.\d*[1-9])0+$/, '$1') // strip trailing zeros
			.replace(/\.0*$/, ''); // strip trailing dot
		const [intPart, decPart] = fixed.split('.');
		const formatted =
			intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decPart ? `.${decPart}` : '');
		return `${formatted} ${amt.getDisplayUnit()}`;
	}

	let exchangeFeePct = $derived(alteraFeePct());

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

	// Pool-based fee calculation — resolve both HIVE/HBD and BTC/HBD
	// pools upfront so the swap calc can route HIVE↔HBD single-hop,
	// BTC↔HBD single-hop, and BTC↔HIVE two-hop via HBD. Uses the
	// indexer fallback for chain-state reads so testnet pools without
	// getStateByKeys support still work.
	let hiveHbdPool = $state<TypedPoolDepths | null>(null);
	let btcHbdPool = $state<TypedPoolDepths | null>(null);
	/** ETH/HBD and HBD/USDC when the EVM bridge is live and the pool has
	 *  liquidity: ETH and USDC are offered as outputs only then. Optional, so a
	 *  pool that does not load never marks the card's own pools as failed. */
	let evmPools = $state.raw<TypedPoolDepths[]>([]);
	const evmSwapCoins = $derived(
		new Set(evmPools.flatMap((p) => [p.asset0, p.asset1]).filter((a) => a !== Coin.hbd.value))
	);
	const isEvmCoinValue = (v: string | undefined) => v === Coin.eth.value || v === Coin.usdc.value;

	/** The router's route for a pair with ETH or USDC in it (null otherwise, or
	 *  when its pool has not loaded): the HIVE/HBD/BTC pairs keep their own
	 *  quote code below. */
	const evmRoute = $derived.by<SwapHop[] | null>(() => {
		const a = txState.from?.coin.value;
		const b = txState.to?.coin.value;
		if (!a || !b || a === b || (!isEvmCoinValue(a) && !isEvmCoinValue(b))) return null;
		const pools = [hiveHbdPool, btcHbdPool, ...evmPools].filter(
			(p): p is TypedPoolDepths => p != null
		);
		return buildSwapRoute(
			a,
			b,
			(x, y) =>
				pools.find(
					(p) => (p.asset0 === x && p.asset1 === y) || (p.asset0 === y && p.asset1 === x)
				) ?? null
		);
	});

	/**
	 * A swap paid out on Ethereum (destination_chain ETH): the router withdraws
	 * the output less the bridge's proof fee and the bridge takes the Ethereum
	 * gas out of what it sends. Below the bridge's minimum the whole swap fails
	 * on chain, so it is stopped before signing.
	 */
	const evmPayout = $derived.by(() => {
		const to = txState.to;
		if (!to || !isEvmCoinValue(to.coin.value)) return null;
		const isUsdc = to.coin.value === Coin.usdc.value;
		const proofFee = isUsdc ? $evmProofFee.usdc : $evmProofFee.eth;
		const min = isUsdc ? $evmMinWithdrawal.usdc : $evmMinWithdrawal.eth;
		const minOut = txState.minAmountOut ? Number(txState.minAmountOut) : null;
		return {
			coin: to.coin,
			proofFee,
			min,
			minOut,
			belowMin: min == null || (minOut != null && minOut - proofFee < min)
		};
	});
	// Only the payout's coin drives the fee effects below (the quote object is
	// rebuilt on every price tick; reading it would re-run them each time).
	const payoutCoinValue = $derived(evmPayout?.coin.value ?? null);
	// The gas limit an ETH payout will carry (its recipient's estimate + 20%,
	// as sent at signing), so the gas shown is priced as the bridge charges it.
	let payoutGasLimitEst: number | null = $state(null);
	$effect(() => {
		const did = auth.value?.did;
		const to = txState.toUsername?.trim() ?? '';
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
	// A payout on Bitcoin: its miner fee, as the /swap page reads it.
	const isBtcPayout = $derived(
		txState.to?.coin.value === Coin.btc.value &&
			txState.to.network.value === Network.btcMainnet.value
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
	/** The most the payout may pay in fees: shown here and on Review, signed as
	 *  max_fee (payoutFeeLimit). */
	const feeLimit = $derived.by(() => {
		const to = txState.to;
		if (!to || !txState.minAmountOut) return null;
		const least = Number(txState.minAmountOut);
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
	let swapResult: SwapCalcResult | null = $state(null);
	// A swap goes out only with a quote (SWAP_NEEDS_QUOTE_MESSAGE), so prices
	// must not stay unloaded: a failed load is retried (1 s, 2 s), and the
	// reserves are re-read every 30 s while the card is open, which also keeps
	// a quote from going stale on a dashboard left open. A failed refresh keeps
	// the last reserves.
	const POOL_REFRESH_MS = 30_000;
	let poolsLoading = $state(true);
	let poolsLoadFailed = $state(false);
	let poolsRefreshing = false;
	async function loadPools(maxAttempts = 3) {
		if (poolsRefreshing) return;
		poolsRefreshing = true;
		try {
			await retryWithBackoff(async () => {
				const [hiveHbd, btcHbd, evm] = await Promise.all([
					fetchTypedPoolDepths('HIVE', 'HBD'),
					fetchTypedPoolDepths('BTC', 'HBD'),
					EVM_BRIDGE_ENABLED
						? Promise.all([
								fetchTypedPoolDepths('ETH', 'HBD'),
								fetchTypedPoolDepths('HBD', 'USDC')
							]).catch(() => null)
						: null
				]);
				if (hiveHbd) hiveHbdPool = hiveHbd;
				if (btcHbd) btcHbdPool = btcHbd;
				if (evm) {
					// A pool that did not answer keeps its last reserves; an empty
					// pool has no route, so its asset is left out.
					const byId = new Map(evmPools.map((p) => [p.contractId, p]));
					for (const d of evm) if (d) byId.set(d.contractId, d);
					evmPools = [...byId.values()].filter((d) => d.reserve0 > 0n && d.reserve1 > 0n);
				}
				return !!hiveHbd && !!btcHbd;
			}, maxAttempts);
		} finally {
			poolsRefreshing = false;
			poolsLoading = false;
			poolsLoadFailed = !hiveHbdPool || !btcHbdPool;
		}
	}
	$effect(() => {
		untrack(() => loadPools());
		const timer = setInterval(() => loadPools(1), POOL_REFRESH_MS);
		return () => clearInterval(timer);
	});

	/**
	 * Clear local + mirrored swap state when there's no valid result yet
	 * (e.g. user cleared the FROM amount, or pool data isn't loaded). Wrapped
	 * in untrack because callers run inside the swap-calc $effect and we
	 * don't want these writes to retrigger the effect that's already running.
	 */
	function resetSwapState() {
		swapResult = null;
		untrack(() => {
			if (txState.expectedOutput !== undefined) txState.expectedOutput = undefined;
			if (txState.minAmountOut !== undefined) txState.minAmountOut = undefined;
			if (txState.swapBaseFee !== undefined) txState.swapBaseFee = undefined;
			if (txState.swapClpFee !== undefined) txState.swapClpFee = undefined;
			if (txState.swapTotalFee !== undefined) txState.swapTotalFee = undefined;
			if (txState.swapFeeBps !== undefined) txState.swapFeeBps = undefined;
			if (txState.swapHop1Fee !== undefined) txState.swapHop1Fee = undefined;
		});
	}

	$effect(() => {
		const fromCoin = txState.from;
		const toCoin = txState.to;
		const fromAmount = txState.fromAmount;
		if (!fromCoin || !toCoin || !fromAmount || fromAmount === '0') {
			resetSwapState();
			return;
		}
		const swapAssets = new Set([Coin.hive.value, Coin.hbd.value, Coin.btc.value, ...evmSwapCoins]);
		if (
			!swapAssets.has(fromCoin.coin.value) ||
			!swapAssets.has(toCoin.coin.value) ||
			fromCoin.coin.value === toCoin.coin.value
		) {
			resetSwapState();
			return;
		}

		const fromAmountInt = new CoinAmount(fromAmount, fromCoin.coin).amount;
		if (!Number.isFinite(fromAmountInt) || fromAmountInt <= 0) {
			resetSwapState();
			return;
		}

		const x = BigInt(fromAmountInt);
		const assetIn = fromCoin.coin.value;
		const assetOut = toCoin.coin.value;
		const involvesBtc = assetIn === Coin.btc.value || assetOut === Coin.btc.value;

		let result: SwapCalcResult | null = null;
		if (evmRoute) {
			// ETH/USDC: quoted over the same route the router takes (one hop to
			// HBD, two via HBD otherwise), as on the /swap page.
			result = calculateRouteSwap(x, evmRoute, slippageBps);
		} else if (isEvmCoinValue(assetIn) || isEvmCoinValue(assetOut)) {
			resetSwapState();
			return;
		} else if (!involvesBtc) {
			if (!hiveHbdPool) {
				resetSwapState();
				return;
			}
			const d = getOrderedDepthsFor(hiveHbdPool, assetIn);
			if (!d) {
				resetSwapState();
				return;
			}
			result = calculateSwap(x, d.X, d.Y, slippageBps);
		} else if (
			(assetIn === Coin.btc.value && assetOut === Coin.hbd.value) ||
			(assetIn === Coin.hbd.value && assetOut === Coin.btc.value)
		) {
			if (!btcHbdPool) {
				resetSwapState();
				return;
			}
			const d = getOrderedDepthsFor(btcHbdPool, assetIn);
			if (!d) {
				resetSwapState();
				return;
			}
			result = calculateSwap(x, d.X, d.Y, slippageBps);
		} else {
			// BTC ↔ HIVE: two-hop via HBD.
			if (!btcHbdPool || !hiveHbdPool) {
				resetSwapState();
				return;
			}
			const pool1 = assetIn === Coin.btc.value ? btcHbdPool : hiveHbdPool;
			const pool2 = assetIn === Coin.btc.value ? hiveHbdPool : btcHbdPool;
			result = calculateTwoHopSwap(x, pool1, pool2, assetIn, Coin.hbd.value, assetOut, slippageBps);
		}

		if (!result) {
			resetSwapState();
			return;
		}
		swapResult = result;

		// Mirror the swap calc into txState so ReviewSwap can read
		// the same numbers (fee, slippage, expected output) without
		// recomputing or showing a "loading…" placeholder. Also drive
		// the TO amount input from the pool result.
		const poolOutAmount = Number(result.expectedOutput);
		untrack(() => {
			const expectedOutput = result.expectedOutput.toString();
			const minAmountOut = result.minAmountOut.toString();
			const swapBaseFee = result.baseFee.toString();
			const swapClpFee = result.clpFee.toString();
			const swapTotalFee = result.totalFee.toString();
			if (txState.expectedOutput !== expectedOutput) txState.expectedOutput = expectedOutput;
			if (txState.slippageBps !== slippageBps) txState.slippageBps = slippageBps;
			if (txState.minAmountOut !== minAmountOut) txState.minAmountOut = minAmountOut;
			if (txState.swapBaseFee !== swapBaseFee) txState.swapBaseFee = swapBaseFee;
			if (txState.swapClpFee !== swapClpFee) txState.swapClpFee = swapClpFee;
			if (txState.swapTotalFee !== swapTotalFee) txState.swapTotalFee = swapTotalFee;
			if (txState.swapFeeBps !== result.feeBps) txState.swapFeeBps = result.feeBps;
			const hop1 = result.hop1Fee
				? { asset: result.hop1Fee.asset, totalFee: result.hop1Fee.totalFee.toString() }
				: undefined;
			const prevHop1 = txState.swapHop1Fee;
			const hop1Changed = hop1
				? !prevHop1 || prevHop1.asset !== hop1.asset || prevHop1.totalFee !== hop1.totalFee
				: !!prevHop1;
			if (hop1Changed) txState.swapHop1Fee = hop1;

			// Drive the TO amount input. Wrapped in untrack so reading
			// toInputAmount here doesn't turn this effect into a loop;
			// guarded so repeat passes with the same value don't thrash
			// AmountInput's external-sync.
			if (Number.isFinite(poolOutAmount) && poolOutAmount > 0) {
				if (
					toInputAmount.coin.value !== toCoin.coin.value ||
					toInputAmount.amount !== poolOutAmount
				) {
					toInputAmount = new CoinAmount(poolOutAmount, toCoin.coin, true);
				}
			}
		});
	});

	// Clear the TO field when there's no valid swap result, e.g. the
	// user deleted the FROM amount or picked incompatible coins.
	$effect(() => {
		const expectedRaw = txState.expectedOutput;
		const coin = txState.to?.coin;
		if (!coin) return;
		if (expectedRaw && expectedRaw !== '0') return;
		untrack(() => {
			if (toInputAmount.amount !== 0 || toInputAmount.coin.value !== coin.value) {
				toInputAmount = new CoinAmount(0, coin, true);
			}
		});
	});

	function formatFee(val: bigint | number, decimals: number): string {
		const n = Number(val) / Math.pow(10, decimals);
		return n.toLocaleString(undefined, {
			minimumFractionDigits: 2,
			maximumFractionDigits: decimals
		});
	}

	let minAmount: CoinAmount<Coin> | undefined = $state();
	$effect(() => {
		const amt = possibleCoins.some((c) => c.coin.value === Coin.btc.value)
			? new CoinAmount(0.0000025, Coin.btc)
			: undefined;
		untrack(() => {
			if (minAmount?.coin.value !== amt?.coin.value || minAmount?.toNumber() !== amt?.toNumber()) {
				minAmount = amt;
			}
		});
	});

	// Max amount for the FROM field. QuickSwap is strictly mainnet ↔
	// mainnet so the cap is whatever the user actually has on the
	// native chain, not the Magi-mapped balance. The balance store
	// already routes mainnet reads through `connectedBal` for both
	// Hive (from the L1 account) and BTC (from mempool.space via the
	// reown BitcoinAdapter address).
	const maxAmount = $derived.by(() => {
		const from = txState.from;
		if (!from) return undefined;
		const raw = getBalanceSmallestUnits($accountBalance, from.coin, from.network);
		if (raw <= 0) return undefined;
		return new CoinAmount(raw, from.coin, true);
	});

	// A BTC send from the wallet must leave room for its miner fee: asking the
	// wallet for the whole balance fails there (Leather: InsufficientFunds).
	const paysBitcoinFee = $derived(
		txState.from?.coin.value === Coin.btc.value &&
			txState.from?.network.value === Network.btcMainnet.value
	);
	/**
	 * An optional Bitcoin fallback refund address, for a login that has none of
	 * its own. The proven sender outranks it, so it only decides what happens
	 * when the sender cannot be proven: today that is a manual hold.
	 */
	let btcRefundAddress = $state('');
	/** The login's own Bitcoin address, when it has one (a Bitcoin wallet login). */
	const loginBtcRefund = $derived(loginHasBtcRefundAddress(auth.value?.address));
	/** Offer the field only where it changes something: a BTC-funded swap on a
	 *  login that cannot supply the address itself. */
	const showBtcRefundField = $derived(paysBitcoinFee && !loginBtcRefund);
	const btcRefundCheck = $derived(
		checkBtcRefundAddress({
			address: btcRefundAddress,
			toNetwork: txState.to?.network.value ?? '',
			testnet: isVscTestnet()
		})
	);
	/** What goes in the instruction: the login's address when it has one, else
	 *  whatever was typed (blank stays blank, which is today's behaviour). */
	const btcRefundTo = $derived(
		loginBtcRefund ? auth.value?.address : btcRefundAddress.trim() || undefined
	);

	const maxSendable = $derived.by(() => {
		if (!maxAmount) return undefined;
		if (!paysBitcoinFee) return maxAmount;
		const sats = maxSendableSats(maxAmount.amount, $btcSendFeeReserve);
		return sats > 0 ? new CoinAmount(sats, maxAmount.coin, true) : undefined;
	});

	let dialogOpen = $state(false);
	let toggle = $state<(open?: boolean) => void>(() => {});
	let currentlyOpen: 'from' | 'to' = $state('from');
	let tokenSearch = $state('');

	function openDialog(state: 'from' | 'to') {
		currentlyOpen = state;
		tokenSearch = '';
		toggle(true);
	}

	function closeDialog() {
		toggle(false);
		tokenSearch = '';
	}

	function getFilteredTokens(tokens: AssetObject[]): AssetObject[] {
		if (!tokenSearch.trim()) return tokens;
		const s = tokenSearch.toLowerCase().trim();
		return tokens.filter(
			(t) => t.label.toLowerCase().includes(s) || t.value.toLowerCase().includes(s)
		);
	}

	function coinDisplayLabel(coin: (typeof Coin)[keyof typeof Coin]): string {
		return coin.value === Coin.hive.value
			? getHiveAssetName()
			: coin.value === Coin.hbd.value
				? getHbdAssetName()
				: coin.label;
	}

	function getNetworkBalance(coinValue: string, networkValue: string): string {
		const coinDef = Object.values(Coin).find((c) => c.value === coinValue);
		if (networkValue === Network.magi.value) {
			const bal = $accountBalance.bal?.[coinValue as keyof AccountBalance];
			if (bal != null && typeof bal === 'number' && bal > 0) {
				return new CoinAmount(bal, coinDef ?? Coin.unk, true).toPrettyAmountString();
			}
		} else if ($accountBalance.connectedBal) {
			const bal =
				$accountBalance.connectedBal[coinValue as keyof typeof $accountBalance.connectedBal];
			if (bal != null && typeof bal === 'number' && bal > 0) {
				return new CoinAmount(bal, coinDef ?? Coin.unk, true).toPrettyAmountString();
			}
		}
		return '0';
	}

	/**
	 * Which asset values are eligible for the FROM side given the
	 * connected wallet. Hive (aioha) → hive/hbd; Bitcoin/EVM (reown) →
	 * btc. Everything else is disabled in the picker.
	 */
	/**
	 * Whether the typed receiver suits the output, read as you type. The rules
	 * live in receiverFormat.ts because `validateSwap()` below enforces the same
	 * ones on submit — they were written out twice and only one of them ran.
	 */
	const receiverCheck = $derived(
		checkReceiverFormat({
			address: txState.toUsername,
			toCoin: txState.to?.coin.value,
			isEvmPayout: !!evmPayout,
			ethNetworkLabel: ETH_NETWORK,
			testnet: isVscTestnet()
		})
	);

	/** Only a Bitcoin wallet login can send the BTC from the app. Everyone else
	 *  pays the issued deposit address themselves. */
	const btcWalletLogin = $derived(
		auth.value?.provider === 'reown' && !!auth.value.did?.startsWith('did:pkh:bip122:')
	);

	const fromAllowedValues = $derived.by(() => {
		const provider = auth.value?.provider;
		const did = auth.value?.did ?? '';
		// QuickSwap is strictly mainnet ↔ mainnet — the FROM side must be an asset
		// the user can actually pay from on its native chain. Aioha = Hive L1 →
		// HIVE/HBD; reown BTC (Leather/Xverse via BitcoinAdapter) → BTC.
		//
		// The owner's rule (17.12): the asset paid must be in the connected
		// wallet. BTC is paid by a Bitcoin wallet login only, not by a Hive or EVM
		// login paying a deposit address by hand; the picker says which wallet to
		// connect (`blockedReason`).
		if (provider === 'aioha') return new Set([Coin.hive.value, Coin.hbd.value]);
		if (provider === 'reown' && did.startsWith('did:pkh:bip122:')) {
			return new Set([Coin.btc.value]);
		}
		return new Set<string>();
	});

	function isFromTokenAllowed(value: string): boolean {
		return fromAllowedValues.has(value);
	}

	/** What a refused source needs, for the picker's tooltip. */
	function blockedReason(value: string): string {
		if (value === Coin.btc.value) return 'Connect a Bitcoin wallet to swap BTC';
		if (value === Coin.hive.value || value === Coin.hbd.value) {
			return `Connect a Hive wallet to swap ${value.toUpperCase()}`;
		}
		return 'Not supported by your wallet';
	}

	/**
	 * A token is a valid TO pick if it's not the same as the current
	 * FROM selection. (Same-asset swaps are blocked by `sameCoinSelected`
	 * anyway, but disabling it at pick time is clearer to the user.)
	 */
	function isToTokenAllowed(value: string): boolean {
		const fromValue = txState.from?.coin.value;
		return !fromValue || value !== fromValue;
	}

	/**
	 * Whether the FROM ↔ TO swap button should be enabled.
	 * It's safe to swap only when the current TO token is allowed
	 * on the FROM side (wallet constraint) and both slots are filled.
	 */
	const canSwapPositions = $derived.by(() => {
		const toValue = txState.to?.coin.value;
		if (!toValue || !txState.from) return false;
		return fromAllowedValues.has(toValue);
	});

	// Overcharge safety guard: block the swap when the modelled fee is abnormally
	// high (contract pendulum CLP fee spike — fixed upstream). Mirrors the hard
	// stop in sendUtils.send() and the warning in ReviewSwap.
	const feeGuardTripped = $derived(swapFeeExceedsGuard(txState.swapFeeBps));

	/** Human-readable reason when the swap button is disabled. */
	const swapBlockedReason = $derived.by(() => {
		if (!txState.to || !txState.from) return 'Select both tokens first';
		return `${txState.to.coin.label} can't be used as source with your wallet`;
	});

	/** Swap the FROM and TO tokens + networks. */
	function swapPositions() {
		if (!canSwapPositions) return;
		if (!txState.from || !txState.to) return;
		const prevFrom = txState.from;
		txState.from = txState.to;
		txState.to = prevFrom;
	}

	function selectToken(token: AssetObject) {
		if (currentlyOpen === 'from' && !isFromTokenAllowed(token.value)) return;

		// If the user picks the token that's already in the OTHER slot,
		// swap positions: FROM ↔ TO. This avoids ending up with the same
		// token on both sides and feels natural (like PancakeSwap).
		const otherValue = currentlyOpen === 'from' ? txState.to?.coin.value : txState.from?.coin.value;

		if (otherValue && token.value === otherValue) {
			// The user picked the token that's in the other slot → swap positions.
			// But first check: would the swap put a wallet-incompatible token in FROM?
			// e.g. TO=BTC, user opens TO picker and clicks HIVE (current FROM) →
			// swap would move BTC to FROM, which is blocked on a Hive wallet.
			const wouldBeFrom = currentlyOpen === 'from' ? token.value : txState.to?.coin.value;
			if (wouldBeFrom && !fromAllowedValues.has(wouldBeFrom)) {
				// Can't swap — just assign the token to the current slot instead.
				// This may create a same-token pair; the existing sameCoinSelected
				// warning will prompt the user to fix the other side.
			} else {
				if (txState.from && txState.to) {
					const prevFrom = txState.from;
					txState.from = txState.to;
					txState.to = prevFrom;
				}
				closeDialog();
				return;
			}
		}

		const source = currentlyOpen === 'from' ? swapOptions.from : swapOptions.to;
		const coinOpt = source.find((opt) => opt.coin.value === token.value);
		if (!coinOpt) return;

		// QuickSwap doesn't expose Magi-mapped sub-network selection — the
		// click on the token IS the selection. The chosen network is the
		// asset's native mainnet (btcMainnet for BTC, hiveMainnet for
		// HIVE/HBD), never Magi.
		const net = nativeNetworkFor(coinOpt.coin.value);
		if (!net) {
			closeDialog();
			return;
		}
		if (currentlyOpen === 'from') {
			txState.from = { coin: coinOpt.coin, network: net };
		} else {
			txState.to = { coin: coinOpt.coin, network: net };
		}
		closeDialog();
	}

	let swapStatus = $state('');
	let swapLoading = $state(false);
	let swapError = $state(false);
	// Drives the confirm-swap popup. Set to true after validation passes;
	// the actual broadcast happens when the user confirms inside the popup.
	let reviewOpen = $state(false);
	// Drives the "send BTC to this address" popup shown for a reown-BTC
	// source. We fetch a per-swap deposit address from the mapping bot
	// and the user sends from their own wallet — same pattern the
	// existing BitcoinMainnetDeposit flow uses.
	let btcDepositOpen = $state(false);
	let btcDepositToggle = $state<(open?: boolean) => void>(() => {});
	let btcDepositAddress = $state<string | null>(null);
	/** What the address was made for: its minimum belongs to this amount. */
	let btcDepositSats = $state(0);
	let btcDepositLoading = $state(false);
	let btcDepositError = $state<string | null>(null);
	// QR code for the mapping-bot deposit address. Encoded as a BIP21
	// URI with the swap amount so Bitcoin wallets can prefill both
	// fields on scan.
	let btcDepositQr = $state<string | null>(null);
	$effect(() => {
		const addr = btcDepositAddress;
		if (!addr) {
			btcDepositQr = null;
			return;
		}
		const amountCa = new CoinAmount(btcDepositSats, Coin.btc, true);
		const btcAmount = amountCa.toAmountString();
		const uri =
			btcAmount && btcAmount !== '0' ? `bitcoin:${addr}?amount=${btcAmount}` : `bitcoin:${addr}`;
		QRCode.toDataURL(uri, {
			width: 220,
			// Dark modules on white with a 4-module quiet zone, as QR readers
			// expect: the light-on-dark version did not decode in a standard
			// reader (checked 11-21) and some wallet cameras miss inverted codes.
			margin: 4,
			color: { dark: '#000000', light: '#FFFFFF' }
		})
			.then((url) => {
				btcDepositQr = url;
			})
			.catch(() => {
				btcDepositQr = null;
			});
	});
	const reviewStatus = $derived({ message: swapStatus, isError: swapError });
	const hasAmount = $derived(
		!!txState.fromAmount && txState.fromAmount !== '0' && inputAmount.amount > 0
	);
	const sameCoinSelected = $derived(
		!!txState.from && !!txState.to && txState.from.coin.value === txState.to.coin.value
	);
	const missingReceiver = $derived(!txState.toUsername?.trim());
	// No quote yet (prices loading or unavailable): the swap would carry no
	// min_amount_out, so it cannot be sent.
	const noQuote = $derived(
		hasAmount && !sameCoinSelected && (!swapResult || !hasQuoteMinimum(txState.minAmountOut))
	);
	const exceedsBalance = $derived.by(() => {
		const from = txState.from;
		if (!from) return false;
		const entered = inputAmount.amount;
		if (!Number.isFinite(entered) || entered <= 0) return false;
		const balance = getBalanceSmallestUnits($accountBalance, from.coin, from.network);
		if (balance <= 0) return false;
		const maxSmallest = paysBitcoinFee ? maxSendableSats(balance, $btcSendFeeReserve) : balance;
		return entered > maxSmallest;
	});

	const exceedsPoolDepth = $derived.by(() => {
		const fromCoin = txState.from;
		const toCoin = txState.to;
		const fromAmount = txState.fromAmount;
		if (!fromCoin || !toCoin || !fromAmount || fromAmount === '0') return false;
		const fromAmountInt = new CoinAmount(fromAmount, fromCoin.coin).amount;
		if (!Number.isFinite(fromAmountInt) || fromAmountInt <= 0) return false;
		if (evmRoute) return exceedsPoolDepthForRoute(BigInt(fromAmountInt), evmRoute);
		return checkExceedsPoolDepth(
			BigInt(fromAmountInt),
			fromCoin.coin.value,
			toCoin.coin.value,
			hiveHbdPool,
			btcHbdPool
		);
	});

	// Slippage tolerance in basis points. Matches the SwapOptions presets
	// on the /swap page so the behavior is identical here.
	const slippageOptions = [50, 100, 200, 300];
	let slippageBps = $state(100);
	let customSlippageOpen = $state(false);
	let customSlippageInput = $state('');
	let customSlippageInputEl: HTMLInputElement | null = $state(null);

	$effect(() => {
		if (customSlippageOpen && customSlippageInputEl) {
			customSlippageInputEl.focus();
			customSlippageInputEl.select();
		}
	});

	function applyCustomSlippage() {
		const raw = customSlippageInput.replace(',', '.').trim();
		const v = parseFloat(raw);
		if (!raw || isNaN(v) || v < 0.01 || v > 99.99) {
			customSlippageOpen = false;
			return;
		}
		slippageBps = Math.round(v * 100);
		customSlippageInput = parseFloat(v.toFixed(2)).toString();
		customSlippageOpen = false;
	}

	/** Smallest units as a short amount: 0.15 USDC, 0.01 ETH. */
	function shortUnits(raw: number, decimalPlaces: number): string {
		return (raw / 10 ** decimalPlaces).toLocaleString('en-US', {
			maximumFractionDigits: Math.min(decimalPlaces, 8)
		});
	}

	function setError(msg: string) {
		swapStatus = msg;
		swapError = true;
	}

	/**
	 * Validate inputs and wallet/asset compatibility. Returns true if the
	 * swap is ready to broadcast. Side-effects: writes swapStatus/swapError
	 * on failure.
	 */
	function validateSwap(): boolean {
		swapError = false;
		swapStatus = '';

		if (!auth.value) {
			setError('Connect a wallet to swap.');
			return false;
		}
		if (!txState.from || !txState.to) {
			setError('Select both tokens');
			return false;
		}
		if (sameCoinSelected) {
			setError('From and To assets must be different');
			return false;
		}
		if (!txState.fromAmount || txState.fromAmount === '0') {
			setError('Enter an amount');
			return false;
		}
		if (missingReceiver) {
			setError('Enter a receiver');
			return false;
		}
		// BTC target: receiver must be a valid Bitcoin address on the
		// appropriate network. Reject early so we never send a swap
		// instruction with a malformed/non-BTC recipient.
		// The same rule the field reports as you type (receiverFormat.ts), so the
		// two cannot drift. Kept as a hard stop too: the field is advisory and
		// this is what actually refuses to sign.
		if (!receiverCheck.ok) {
			setError(receiverCheck.reason);
			return false;
		}
		// An unusable refund address is refused rather than dropped: the builder
		// would silently leave it out, and the user would believe they had a
		// fallback they do not have. Blank is fine and means "no fallback".
		if (!btcRefundCheck.ok) {
			setError(btcRefundCheck.reason);
			return false;
		}
		if (evmPayout) {
			if (evmPayout.belowMin) {
				setError(
					evmPayout.min == null
						? "The bridge's minimum withdrawal has not loaded yet: try again in a moment"
						: `A payout on Ethereum needs at least ${shortUnits(evmPayout.min, evmPayout.coin.decimalPlaces)} ${evmPayout.coin.label} after the bridge's proving fee (its minimum withdrawal): swap a larger amount`
				);
				return false;
			}
		}
		if (exceedsBalance) {
			setError('Amount exceeds your wallet balance');
			return false;
		}
		if (exceedsPoolDepth) {
			setError('Amount exceeds 50% of pool depth - reduce the amount to continue');
			return false;
		}

		const fromCoinDef = txState.from.coin;
		// A source the login cannot pay from (a wallet login and HIVE/HBD, an
		// EVM or Hive login and BTC): say which wallet to connect.
		if (!isFromTokenAllowed(fromCoinDef.value)) {
			setError(blockedReason(fromCoinDef.value));
			return false;
		}
		return true;
	}

	/** The latest press that asked for a Bitcoin address: an answer to an earlier
	 *  one belongs to another receiver and is dropped. */
	let btcAsk = 0;
	async function requestSwap() {
		if (!validateSwap()) return;
		if (noQuote) {
			setError(SWAP_NEEDS_QUOTE_MESSAGE);
			return;
		}

		// Overcharge safety guard (hard stop — QuickSwap broadcasts directly,
		// not through sendUtils.send(), so it needs its own backstop in addition
		// to the disabled button). Covers both this card's broadcast paths.
		if (swapFeeExceedsGuard(txState.swapFeeBps)) {
			setError(swapFeeGuardMessage(txState.swapFeeBps));
			swapLoading = false;
			return;
		}

		// Reown Bitcoin wallet + BTC source → take the deposit-address
		// flow instead of the normal review popup. The user sends BTC
		// from their own wallet (same pattern as BitcoinMainnetDeposit),
		// and the mapping bot's `swap_to` instruction routes it through
		// the DEX router on Magi so the recipient ends up with the
		// swapped `toCoin`.
		// Any login, not just a Bitcoin wallet one: the deposit address is what
		// funds the swap, and it is paid from wherever the user keeps their BTC.
		if (txState.from?.coin.value === Coin.btc.value) {
			// `noQuote` above asks `hasQuoteMinimum`, which counts a minimum of 0
			// as a quote; the deposit instruction refuses it. Without this the card
			// opened the deposit step onto the builder's own refusal.
			if (!hasBtcSwapMinAmountOut(txState.minAmountOut)) {
				setError(SWAP_NEEDS_QUOTE_MESSAGE);
				swapLoading = false;
				return;
			}
			const ask = ++btcAsk;
			// Of this press, not after the waits.
			const minAmountOut = txState.minAmountOut;
			const payoutMaxFee = txState.payoutFeeLimit?.maxFee;
			btcDepositSats = inputAmount.amount;
			btcDepositAddress = null;
			btcDepositError = null;
			btcDepositToggle(true);
			btcDepositLoading = true;
			try {
				// Same instruction and refund rules as the /swap page
				// (swapDeposit.ts): the sender's own refund_to, the quote's
				// min_amount_out, a minimum that a Bitcoin refund can pay for.
				// An ETH payout carries the gas its recipient needs (+20%).
				const btcPayoutGasLimit =
					txState.to!.network.value === Network.ethMainnet.value &&
					txState.to!.coin.value === Coin.eth.value &&
					/^0x[0-9a-fA-F]{40}$/.test(txState.toUsername?.trim() ?? '')
						? await ethPayoutGasLimit(
								auth.value.did,
								txState.toUsername!.trim(),
								BigInt(minAmountOut || '1')
							)
						: null;
				const built = buildBtcSwapInstruction({
					recipient: txState.toUsername,
					toCoin: txState.to!.coin.value,
					toNetwork: txState.to!.network.value,
					amountSats: btcDepositSats,
					refundTo: btcRefundTo,
					minAmountOut,
					payoutGasLimit: btcPayoutGasLimit,
					payoutMaxFee,
					testnet: isVscTestnet()
				});
				if (!built.ok) throw new Error(built.error);
				if (
					txState.to!.network.value === Network.hiveMainnet.value &&
					!isOwnHiveAccount(built.recipient, auth.value?.did)
				) {
					let exists: boolean;
					try {
						exists = await hiveAccountExists(built.recipient);
					} catch {
						throw new Error('Could not check the Hive account. Try again.');
					}
					if (!exists)
						throw new Error(`There is no Hive account ${built.recipient.replace(/^hive:/, '')}.`);
				}
				const address = await requestBtcSwapDepositAddress(
					built.instruction,
					isVscTestnet() ? 'testnet' : 'mainnet'
				);
				if (ask === btcAsk) btcDepositAddress = address;
			} catch (err) {
				if (ask === btcAsk) btcDepositError = err instanceof Error ? err.message : String(err);
			} finally {
				if (ask === btcAsk) btcDepositLoading = false;
			}
			return;
		}

		reviewOpen = true;
	}

	/**
	 * Try to auto-send the BTC transfer via the connected wallet's
	 * own sendTransfer RPC. May fail if the wallet's internal UI is
	 * unable to render (e.g. Leather's testnet3 fee API returning
	 * 500); if it does, the user can still copy the address and
	 * send manually from their wallet's main Send flow.
	 */
	let btcSending = $state(false);
	async function sendBtcViaConnectedWallet() {
		if (!btcDepositAddress || btcSending) return;
		btcDepositError = null;
		btcSending = true;
		swapError = false;
		swapStatus = 'Waiting for Bitcoin wallet approval…';
		try {
			const { sendBtcFromConnectedWallet } =
				await import('$lib/magiTransactions/bitcoin/walletSend');
			const txHash = await sendBtcFromConnectedWallet({
				amountSats: btcDepositSats,
				recipient: btcDepositAddress,
				fallbackAddress: auth.value?.address
			});
			// Keep this on screen: the user must know the BTC went out, or they
			// pay again (sorin 11-14: the message was cleared at once).
			swapStatus = `Bitcoin sent (transaction ${txHash}). The swap runs once it is confirmed on Bitcoin. Do not send again.`;
			btcDepositToggle(false);
		} catch (err) {
			swapStatus = '';
			btcDepositError = err instanceof Error ? err.message : String(err);
		} finally {
			btcSending = false;
		}
	}

	/**
	 * The same send, from a Bitcoin wallet that is NOT the login.
	 *
	 * The deposit address can be paid from anywhere, so a Hive user with
	 * Leather or Xverse in this browser was being told to copy it and pay by
	 * hand. The wallet is connected for this transfer and disconnected after;
	 * the login does not change (bitcoin/sideBtcWallet.ts).
	 */
	async function sendBtcViaSideWallet() {
		if (!btcDepositAddress || btcSending) return;
		btcDepositError = null;
		btcSending = true;
		swapError = false;
		swapStatus = 'Choose a Bitcoin wallet…';
		try {
			const { sendBtcFromSideWallet } = await import(
				'$lib/magiTransactions/bitcoin/sideBtcWallet'
			);
			const txHash = await sendBtcFromSideWallet({
				amountSats: btcDepositSats,
				recipient: btcDepositAddress,
				onStage: (stage) => {
					swapStatus =
						stage === 'connecting'
							? 'Choose a Bitcoin wallet…'
							: 'Waiting for Bitcoin wallet approval…';
				}
			});
			// As above: this has to stay on screen, or the user pays twice.
			swapStatus = `Bitcoin sent (transaction ${txHash}). The swap runs once it is confirmed on Bitcoin. Do not send again.`;
			btcDepositToggle(false);
		} catch (err) {
			swapStatus = '';
			btcDepositError = err instanceof Error ? err.message : String(err);
		} finally {
			btcSending = false;
		}
	}

	function cancelSwap() {
		if (swapLoading) return; // can't cancel mid-broadcast from here
		reviewOpen = false;
	}

	async function confirmSwap() {
		if (!auth.value || !txState.from || !txState.to) return;

		// Backstop the overcharge guard at the actual broadcast point too.
		if (swapFeeExceedsGuard(txState.swapFeeBps)) {
			setError(swapFeeGuardMessage(txState.swapFeeBps));
			swapLoading = false;
			return;
		}

		const fromCoinDef = txState.from.coin;
		const toCoinDef = txState.to.coin;
		const amount = new CoinAmount(txState.fromAmount, fromCoinDef);
		const caller = auth.value.did;
		// Of this press, not after the waits below.
		const minAmountOut = txState.minAmountOut;
		const payoutMaxFee = txState.payoutFeeLimit?.maxFee;

		// QuickSwap is mainnet→mainnet: the DEX router must settle
		// the swapped output back to an external chain, not leave it
		// in Magi. Derive the destination chain from the target coin.
		const destChainMap: Record<string, string> = {
			hive: 'HIVE',
			hbd: 'HIVE',
			btc: 'BTC',
			// Paid to an Ethereum address through the EVM bridge (settleToEVM).
			eth: 'ETH',
			usdc: 'ETH'
		};
		const destinationChain = destChainMap[toCoinDef.value] ?? '';
		const swapReceiver = txState.toUsername?.trim() ?? '';
		// For Hive targets, prefix with "hive:" if not already
		const routerRecipient =
			destinationChain === 'HIVE' && !swapReceiver.startsWith('hive:')
				? `hive:${swapReceiver.replace(/^@/, '')}`
				: swapReceiver;
		if (destinationChain && destinationChain !== 'MAGI' && !routerRecipient) {
			setError('Enter a receiver address for the target chain');
			swapLoading = false;
			return;
		}

		swapError = false;
		swapStatus = '';
		swapLoading = true;

		try {
			let txId: string;

			if (auth.value.provider === 'aioha' && auth.value.aioha) {
				// Hive wallet path
				const username = auth.value.username ?? getUsernameFromAuth(auth);
				if (!username) throw new Error('Could not resolve username');

				const ops = [];
				const isNativeIn =
					fromCoinDef.value === Coin.hive.value || fromCoinDef.value === Coin.hbd.value;

				if (fromCoinDef.value === Coin.btc.value) {
					ops.push(getBtcApproveOp(username, amount as CoinAmount<typeof Coin.btc>));
				} else if (isNativeIn) {
					// Deposit HIVE/HBD from L1 into Magi first.
					// HiveDraw in the router pulls from the caller's
					// Magi balance, not L1 — so the funds must be on
					// the Magi ledger before the swap contract call.
					ops.push(
						getHiveDepositOp(
							username,
							`hive:${username}`,
							amount as CoinAmount<typeof Coin.hive | typeof Coin.hbd>
						)
					);
				}
				const minOut = minAmountOut ? Number(minAmountOut) : undefined;
				// A BTC payout costs ~12,000 RC since the 0.12 BTC contract, over the
				// fixed 10,000 every such swap failed with: give it the RC the account
				// has, or say why it cannot pay. A HIVE/HBD input is deposited in this
				// same transaction (above) and a BTC input is pulled by allowance, so
				// no HBD already on Magi is pulled.
				let payoutRcLimit: number | undefined;
				let payoutGasLimit: number | null = null;
				if (destinationChain === 'BTC') {
					swapStatus = 'Estimating network resources...';
					const sizing = await sizeBtcPayoutSwap(
						auth.value.did,
						0,
						$accountBalance.bal?.resource_credits,
						false,
						isNativeIn ? HIVE_RETURN_PAYOUT_EXTRA_RC : 0
					);
					if (!sizing.ok) throw new Error(btcPayoutShortfallMessage(sizing));
					payoutRcLimit = sizing.rcLimit;
				} else if (destinationChain === 'ETH') {
					// The EVM bridge's withdrawal runs in the same call.
					swapStatus = 'Estimating network resources...';
					const sizing = await sizeEvmPayoutSwap(
						auth.value.did,
						0,
						$accountBalance.bal?.resource_credits,
						isNativeIn ? HIVE_RETURN_PAYOUT_EXTRA_RC : 0
					);
					if (!sizing.ok) throw new Error(evmPayoutShortfallMessage(sizing));
					payoutRcLimit = sizing.rcLimit;
					if (toCoinDef.value === Coin.eth.value && routerRecipient) {
						payoutGasLimit = await ethPayoutGasLimit(
							auth.value.did,
							routerRecipient,
							BigInt(txState.minAmountOut || '1')
						);
					}
				} else if (isNativeIn) {
					// Paid from the Hive wallet: refused here, before anything
					// leaves it, when the RC cannot carry the swap (a failure the
					// router cannot send back would leave the deposit on Magi).
					const short = await hivePaidSwapRcShortfall(
						auth.value.did,
						fromCoinDef,
						toCoinDef,
						destinationChain || undefined
					);
					if (short)
						throw new Error(
							rcShortfallMessage({ ok: false, reason: 'insufficient-rc', ...short }, 'swap')
						);
				}
				ops.push(
					await getHiveSwapOp(
						username,
						amount,
						fromCoinDef,
						toCoinDef,
						// The exact integer string, not the Number used above.
						minAmountOut ?? minOut,
						destinationChain || undefined,
						routerRecipient || undefined,
						payoutRcLimit,
						// Paid from the Hive wallet (deposited above): a swap that
						// fails goes back there, not into the Magi balance.
						isNativeIn,
						payoutGasLimit,
						undefined,
						payoutMaxFee
					)
				);

				swapStatus = 'Waiting for wallet approval...';
				const res = await executeTx(auth.value.aioha, ops);
				if (!res.success) throw new Error(res.error || 'Swap failed');
				txId = res.result;
			} else {
				// EVM reown wallet path (no BTC reown since BTC is
				// handled above). The /swap page builds the same swap
				// (walletRouterSwap.ts).
				swapStatus = 'Estimating network resources...';
				const prepared = await prepareWalletRouterSwap(
					{
						caller,
						fromCoin: fromCoinDef,
						toCoin: toCoinDef,
						amount,
						minAmountOut,
						payoutMaxFee,
						destinationChain: destinationChain || undefined,
						recipient: routerRecipient || undefined
					},
					$accountBalance.bal?.resource_credits
				);
				if (!prepared.ok) throw new Error(prepared.error);
				const txOps: CallContractTransaction[] = prepared.ops;

				if (!wagmiConfig) {
					setError(`Connect an EVM wallet to swap ${coinDisplayLabel(fromCoinDef)}.`);
					return;
				}
				const client = createClient(caller);
				swapStatus = 'Waiting for wallet approval...';
				const res = await signAndBrodcastTransaction(
					txOps,
					wagmiSigner,
					client,
					undefined,
					wagmiConfig
				);
				txId = res.id;
			}

			swapStatus = 'Swap submitted!';
			addLocalTransaction({
				ops: [
					{
						data: {
							amount: new CoinAmount(txState.toAmount || '0', toCoinDef).toAmountString(),
							asset: toCoinDef.unit.toLowerCase(),
							from: caller,
							to: caller,
							memo: '',
							type: 'swap'
						},
						type: 'swap',
						index: 0
					}
				],
				timestamp: new Date(),
				id: txId,
				type: auth.value.provider === 'aioha' ? 'hive' : 'evm'
			});
			// Close the confirm popup on successful broadcast.
			reviewOpen = false;
		} catch (e: any) {
			swapStatus = e.message || 'Swap failed';
			swapError = true;
		} finally {
			swapLoading = false;
		}
	}
</script>

<div class="swap-card dashboard-card">
	<!-- Header -->
	<div class="swap-header">
		<div class="swap-badge">
			<span class="swap-dot"></span>
			<span class="swap-badge-text">MAGI CROSS-CHAIN</span>
		</div>
		<p class="swap-subtitle">Swap native assets across blockchains</p>
		<div class="powered-by">
			<span>Powered by</span>
			<img src="/magi.svg" alt="Magi" class="magi-logo" />
		</div>
	</div>

	<!-- From Field -->
	<div class="swap-field">
		<div class="field-top">
			<span class="field-label">From:</span>
			<span class="network-tag">mainnet</span>
			<button
				type="button"
				class="token-select"
				onclick={(e) => {
					e.stopPropagation();
					openDialog('from');
				}}
			>
				{#if txState.from}
					<img src={txState.from.coin.icon} alt="" class="token-img" />
					<span class="token-name">{txState.from.coin.label}</span>
				{:else}
					<span class="token-name muted">Select token</span>
				{/if}
				<ChevronDown size={12} />
			</button>
		</div>
		<div class="input-wrap">
			<AmountInput
				bind:coinAmount={inputAmount}
				coinOpts={fromOnlyCoinOpts.length > 0 ? fromOnlyCoinOpts : possibleCoins}
				{minAmount}
				{maxAmount}
				styleType="simple"
				hideUnit
				hideNetwork
			/>
		</div>
		{#if maxAmount}
			<div class="balance-row">
				<span class="balance-label"
					>Balance: {maxAmount.toPrettyAmountString()}
					{txState.from?.coin.label ?? ''}</span
				>
				{#if maxSendable}
					<button type="button" class="max-btn" onclick={() => (inputAmount = maxSendable!)}>
						Max
					</button>
				{/if}
			</div>
		{/if}
	</div>

	<!-- Swap direction button -->
	<div class="swap-arrow-wrap">
		<button
			type="button"
			class={['swap-arrow-btn', { disabled: !canSwapPositions }]}
			disabled={!canSwapPositions}
			onclick={swapPositions}
			aria-label={canSwapPositions ? 'Swap token positions' : swapBlockedReason}
		>
			<span class="arrow-icon arrow-single"><ArrowDown size={14} /></span>
			<span class="arrow-icon arrow-swap"><ArrowUpDown size={14} /></span>
			{#if !canSwapPositions}
				<Tooltip placement="bottom">{swapBlockedReason}</Tooltip>
			{/if}
		</button>
	</div>

	<!-- To Field -->
	<div class="swap-field to-field">
		<div class="field-top">
			<span class="field-label">To:</span>
			<span class="network-tag">mainnet</span>
			<button type="button" class="token-select" onclick={() => openDialog('to')}>
				{#if txState.to}
					<img src={txState.to.coin.icon} alt="" class="token-img" />
					<span class="token-name">{txState.to.coin.label}</span>
				{:else}
					<span class="token-name muted">Select token</span>
				{/if}
				<ChevronDown size={12} />
			</button>
		</div>
		<div class="input-wrap">
			<!-- Recreate AmountInput when amount transitions to/from zero so its
			     initializer produces the empty placeholder ('') instead of "0"
			     for the no-swap-result state (e.g. user wiped FROM). -->
			{#key toInputAmount.amount === 0}
				<AmountInput
					bind:coinAmount={toInputAmount}
					coinOpts={toOnlyCoinOpts.length > 0 ? toOnlyCoinOpts : possibleCoins}
					styleType="simple"
					hideUnit
					hideNetwork
				/>
			{/key}
		</div>
	</div>

	<!-- Receiver -->
	<div class="receiver-field">
		<label for="quickswap-receiver" class="field-label">Receiver *</label>
		<div
			class="receiver-input-wrap"
			class:error={(missingReceiver && hasAmount) || !receiverCheck.ok}
		>
			<input
				id="quickswap-receiver"
				type="text"
				required
				bind:value={txState.toUsername}
				placeholder={receiverPlaceholder({
					toCoin: txState.to?.coin.value,
					isEvmPayout: !!evmPayout,
					ethNetworkLabel: ETH_NETWORK,
					testnet: isVscTestnet()
				})}
				autocomplete="off"
				spellcheck="false"
			/>
		</div>
		{#if !receiverCheck.ok}
			<p class="receiver-hint receiver-warn">{receiverCheck.reason}</p>
		{/if}
		{#if evmPayout}
			{@const unit = evmPayout.coin.label}
			{@const dec = evmPayout.coin.decimalPlaces}
			<p class="receiver-hint">
				Paid to this address on {ETH_NETWORK} by the bridge. {ETH_PAYOUT_NOTE} Its proving fee ({shortUnits(
					evmPayout.proofFee,
					dec
				)}
				{unit}) and the Ethereum gas come out of the amount.
				{#if payoutLine?.arrives != null && payoutLine.gas != null}
					Ethereum gas now: about {shortUnits(payoutLine.gas, dec)}
					{unit}{feeLimit ? ` (at most ${shortUnits(feeLimit.units, dec)} ${unit})` : ''}. Arrives:
					about {shortUnits(payoutLine.arrives, dec)}
					{unit}.
				{:else if payoutGas.status === 'legacy'}
					The bridge takes the most the Ethereum gas can cost{evmPayout.coin.value ===
					Coin.usdc.value
						? ' (up to half its minimum withdrawal, in USDC)'
						: ''} and returns the unused part to your Magi account after the payout settles.
				{:else if payoutGas.status === 'unavailable'}
					The bridge is waiting for a fresh Ethereum block: the payout goes out as soon as it can,
					usually within minutes.
				{/if}
			</p>
			{#if feeLimit}
				<p class="receiver-hint">
					If the gas would cost more than that limit when the payout is sent, the swap does not go
					through and your coins come back to you.
				</p>
			{/if}
			{#if payoutLine?.heavy}
				<p class="receiver-hint receiver-warn">
					Ethereum gas is more than a tenth of this payout: a larger swap loses less to it.
				</p>
			{/if}
		{:else if isBtcPayout && feeLimit}
			{@const dec = Coin.btc.decimalPlaces}
			<p class="receiver-hint">
				Paid on Bitcoin. The miner fee comes out of the amount: {btcPayoutFee
					? `about ${shortUnits(btcPayoutFee.minSats, dec)} - ${shortUnits(btcPayoutFee.maxSats, dec)} BTC, `
					: ''}at most {shortUnits(feeLimit.units, dec)} BTC. Above that the swap does not go through
				and your coins come back to you.
			</p>
		{/if}
	</div>

	{#if showBtcRefundField}
		<BtcRefundAddressField
			bind:value={btcRefundAddress}
			error={btcRefundCheck.ok ? null : btcRefundCheck.reason}
			testnet={isVscTestnet()}
		/>
	{/if}

	<!-- Slippage -->
	<div class="slippage-row">
		<span class="field-label">Slippage</span>
		<div class="slippage-options">
			{#each slippageOptions as bps}
				<button
					type="button"
					class:active={slippageBps === bps && !customSlippageOpen}
					onclick={() => {
						slippageBps = bps;
						customSlippageOpen = false;
					}}
				>
					{(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%
				</button>
			{/each}
			{#if customSlippageOpen}
				<div class="custom-slippage">
					<input
						bind:this={customSlippageInputEl}
						type="text"
						inputmode="decimal"
						placeholder="0.5"
						bind:value={customSlippageInput}
						oninput={() => {
							customSlippageInput = customSlippageInput.replace(',', '.');
						}}
						onblur={applyCustomSlippage}
						onkeydown={(e) => {
							if (e.key === 'Enter') {
								applyCustomSlippage();
								e.currentTarget.blur();
							}
							if (e.key === 'Escape') {
								customSlippageOpen = false;
							}
						}}
					/>
					<span>%</span>
				</div>
			{:else}
				<button
					type="button"
					class:active={!slippageOptions.includes(slippageBps)}
					onclick={() => {
						customSlippageOpen = true;
						customSlippageInput = slippageOptions.includes(slippageBps)
							? ''
							: parseFloat((slippageBps / 100).toFixed(2)).toString();
					}}
				>
					{slippageOptions.includes(slippageBps)
						? 'Custom'
						: `${parseFloat((slippageBps / 100).toFixed(2))}%`}
				</button>
			{/if}
		</div>
	</div>

	<!-- Variable content: grows to fill space, content anchored to bottom so button never moves -->
	<div class="swap-middle">
		<!-- Swap Details — replaced by the guard notice when the fee guard trips, so the
	     block reason occupies the quote area instead of crowding it from below. -->
		{#if feeGuardTripped}
			<div class="swap-blocked">
				<p class="fee-guard-warning">
					Swap blocked: the network would charge an abnormally high fee (~{(
						(txState.swapFeeBps ?? 0) / 100
					).toFixed(1)}%) on this trade right now. Try a smaller amount, or wait until it's
					resolved.
				</p>
			</div>
		{:else if txState.from && txState.to}
			<div class="swap-details">
				<div class="detail-row">
					<span class="detail-label">Rate</span>
					<span class="detail-value"
						>{fromInTo ? `1 ${txState.from.coin.label} ≈ ${fromInTo}` : '-'}</span
					>
				</div>
				<div class="detail-row">
					<span class="detail-label">
						Swap fee
						{#if swapFeePct}
							<span class="detail-sublabel">({swapFeePct})</span>
						{/if}
					</span>
					<span class="detail-value">
						{#if totalSwapFeeUsd !== null}
							≈ {formatUsdCost(totalSwapFeeUsd)}
						{:else}
							-
						{/if}
					</span>
				</div>
				{#if exchangeFeePct !== null}
					<div class="detail-row">
						<span class="detail-label"
							>Exchange fee <span class="detail-sublabel">(OsaSwap)</span></span
						>
						<span
							class="detail-value"
							class:detail-free={exchangeFeePct === 0}
							class:detail-cost={exchangeFeePct > 0}
						>
							{exchangeFeePct === 0 ? 'Free' : `${exchangeFeePct}%`}
						</span>
					</div>
				{/if}
				<div class="detail-row">
					<span class="detail-label">Route</span>
					<span class="detail-value route">
						{txState.from.coin.label}
						→
						{#if txState.from.coin.value !== 'hbd' && txState.to.coin.value !== 'hbd'}
							HBD →
						{/if}
						{txState.to.coin.label}
					</span>
				</div>
				<div class="detail-row">
					<span class="detail-label">Min amount received</span>
					<span class="detail-value">
						{#if swapResult && swapResult.minAmountOut > 0n && txState.to}
							{formatFee(swapResult.minAmountOut, txState.to.coin.decimalPlaces)}
							{txState.to.coin.unit}
						{:else}
							-
						{/if}
					</span>
				</div>
				<div class="detail-row">
					<span class="detail-label">Price Impact</span>
					{#if swapResult && priceImpactPct > 0}
						<span
							class="detail-value impact-pct"
							class:good={priceImpactPct < 2}
							class:medium={priceImpactPct >= 2 && priceImpactPct < 10}
							class:bad={priceImpactPct >= 10}>{priceImpactPct.toFixed(2)}%</span
						>
					{:else}
						<span class="detail-value">-</span>
					{/if}
				</div>
			</div>
		{/if}

		{#if priceImpactPct >= 10 && !feeGuardTripped}
			<p class="swap-status error" class:severe={priceImpactPct >= 15}>
				{#if priceImpactPct >= 15}
					⚠ Very high price impact. Pool liquidity is low. Try a smaller amount.
				{:else}
					⚠ High price impact. Consider a smaller amount for better rates.
				{/if}
			</p>
		{/if}

		{#if sameCoinSelected}
			<p class="swap-status error">From and To assets must be different.</p>
		{:else if exceedsBalance}
			<p class="swap-status error">
				{paysBitcoinFee
					? `Amount plus the Bitcoin network fee (about ${$btcSendFeeReserve} sats) exceeds what your wallet can send now.`
					: 'Amount exceeds your wallet balance.'}
			</p>
		{:else if exceedsPoolDepth}
			<p class="swap-status error">Amount exceeds 50% of pool depth - reduce the amount.</p>
		{/if}
	</div>
	<!-- end .swap-middle -->

	<!-- Exchange -->
	<PillButton
		onclick={requestSwap}
		disabled={swapLoading ||
			!hasAmount ||
			sameCoinSelected ||
			missingReceiver ||
			exceedsBalance ||
			exceedsPoolDepth ||
			feeGuardTripped ||
			noQuote}
		styleType="invert submit"
	>
		{swapLoading ? 'Swapping...' : 'Swap'}
	</PillButton>
	{#if swapStatus && !reviewOpen && !sameCoinSelected && !exceedsBalance}
		<p class="swap-status" class:error={swapError}>{swapStatus}</p>
	{/if}
	{#if noQuote && !swapStatus && !exceedsBalance && !exceedsPoolDepth}
		<p class="swap-status" class:error={poolsLoadFailed && !poolsLoading}>
			{#if poolsLoading}
				Loading prices...
			{:else if poolsLoadFailed}
				Prices could not load.
				<button type="button" class="max-btn" onclick={() => loadPools()}>Retry</button>
			{:else}
				Getting a quote...
			{/if}
		</p>
	{/if}
</div>

<ReviewSwap
	popup
	isActive={reviewOpen}
	status={reviewStatus}
	waiting={swapLoading}
	abort={cancelSwap}
	previous={cancelSwap}
	next={confirmSwap}
	goHome={() => (reviewOpen = false)}
/>

<Dialog bind:open={btcDepositOpen} bind:toggle={btcDepositToggle}>
	{#snippet title()}Send Bitcoin{/snippet}
	{#snippet content()}
		<div class="btc-deposit">
			<p class="btc-deposit-intro">
				Send exactly the amount below to the address shown. The mapping bot observes the transaction
				and forwards the swap to <strong>{txState.toUsername ?? ''}</strong> as {txState.to?.coin
					.label ?? ''} on {txState.to?.network.label ?? 'Magi'}.
			</p>

			{#if btcDepositLoading}
				<p class="btc-deposit-loading">Requesting deposit address…</p>
			{:else if btcDepositError}
				<p class="btc-deposit-error">{btcDepositError}</p>
			{:else if btcDepositAddress}
				<DepositAddressNotice />
				<BtcSenderNotice hasBtcRefundFallback={!!btcAddressNetwork(btcRefundTo)} />
				{#if btcDepositQr}
					<div class="btc-deposit-qr">
						<img src={btcDepositQr} alt="Deposit address QR code" width="220" height="220" />
						<span class="btc-deposit-qr-hint"
							>Scan with a Bitcoin wallet to prefill address &amp; amount</span
						>
					</div>
				{/if}
				<div class="btc-deposit-field">
					<span class="btc-deposit-label">Amount</span>
					<Clipboard
						value={new CoinAmount(btcDepositSats, Coin.btc, true).toAmountString()}
						label="Amount (BTC)"
						disabled={false}
					/>
				</div>
				<div class="btc-deposit-field">
					<span class="btc-deposit-label">Deposit address</span>
					<Clipboard value={btcDepositAddress} label="Bitcoin address" disabled={false} />
				</div>

				<div class="btc-deposit-actions">
					<!-- Either the login's own Bitcoin wallet, or one connected for
					     this transfer alone. Paying the address by hand stays beside
					     it: it can be paid from a phone or an exchange too. -->
					{#if btcWalletLogin}
						<PillButton
							styleType="invert submit"
							onclick={sendBtcViaConnectedWallet}
							disabled={swapLoading || btcSending}
						>
							Send with connected wallet
						</PillButton>
					{:else}
						<PillButton
							styleType="invert submit"
							onclick={sendBtcViaSideWallet}
							disabled={swapLoading || btcSending}
						>
							Send with a Bitcoin wallet
						</PillButton>
					{/if}
					<PillButton styleType="outline" onclick={() => btcDepositToggle(false)}>
						I'll send manually
					</PillButton>
				</div>
				{#if swapStatus}
					<p class="btc-deposit-status">{swapStatus}</p>
				{/if}
			{/if}
		</div>
	{/snippet}
</Dialog>

<Dialog bind:open={dialogOpen} bind:toggle>
	{#snippet title()}Select a token{/snippet}
	{#snippet content()}
		<div class="dialog-content">
			<div class="token-search-wrapper">
				<Search size={16} />
				<input bind:value={tokenSearch} placeholder="Search tokens..." />
			</div>
			<div class="token-chip-grid">
				{#each getFilteredTokens(currentlyOpen === 'from' ? fromAssetObjs : toAssetObjs) as token (token.value)}
					{@const walletBlocked = currentlyOpen === 'from' && !isFromTokenAllowed(token.value)}
					{@const isFrom = token.value === txState.from?.coin.value}
					{@const isTo = token.value === txState.to?.coin.value}
					{@const isSelected = isFrom || isTo}
					<button
						class={['token-chip', { disabled: walletBlocked, muted: isSelected && !walletBlocked }]}
						disabled={walletBlocked}
						onclick={() => selectToken(token)}
					>
						<img src={token.icon} alt={token.label} class="chip-icon" />
						<span>{coinDisplayLabel(token)}</span>
						<!-- No FROM/TO badge on a chip (owner 17.12: it popped up above
						     the tokens and confused; which side is being picked is
						     obvious). A blocked source still gets its tooltip. -->
						{#if walletBlocked}
							<Tooltip>{blockedReason(token.value)}</Tooltip>
						{/if}
					</button>
				{/each}
			</div>
		</div>
	{/snippet}
</Dialog>

<style lang="scss">
	/* Occupies the same flex area the .swap-details quote would, so the guard
	   notice replaces the rate/fee/route block cleanly and the Swap button
	   below it doesn't shift. */
	.swap-blocked {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0.75rem 0 0.25rem;
	}
	.fee-guard-warning {
		margin: 0;
		padding: 0.6rem 0.8rem;
		border: 1px solid var(--dash-accent-red, #dc2626);
		border-radius: 12px;
		color: var(--dash-accent-red, #dc2626);
		font-size: 0.82rem;
		line-height: 1.4;
	}
	.swap-card {
		background: var(--dash-card-bg);
		border: 1px solid var(--dash-card-border);
		border-radius: 27px;
		padding: 1.25rem;
		box-shadow: var(--dash-card-shadow);
		/* Fill the fixed-height container set by the dashboard grid. */
		height: 100%;
		box-sizing: border-box;
		overflow: hidden;
		/* Flex column so .swap-middle grows and the button stays pinned. */
		display: flex;
		flex-direction: column;
	}

	/* Grows to fill space between slippage and the button.
	   Content stacks from the top (flex-start); blank space sits below
	   warnings so the Swap button stays pinned and nothing shifts. */
	.swap-middle {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		justify-content: flex-start;
		overflow: hidden;
	}

	/* Header */
	.swap-header {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.4rem;
		margin-bottom: 1rem;
	}
	.swap-badge {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.3rem 0.75rem;
		border: 1px solid rgba(111, 106, 248, 0.25);
		border-radius: 2rem;
	}
	.swap-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #4ade80;
		box-shadow: 0 0 6px 1px rgba(74, 222, 128, 0.5);
		animation: dot-pulse 2s ease-in-out infinite;
	}
	@keyframes dot-pulse {
		0%,
		100% {
			box-shadow: 0 0 4px 1px rgba(74, 222, 128, 0.3);
		}
		50% {
			box-shadow: 0 0 10px 3px rgba(74, 222, 128, 0.7);
		}
	}
	.swap-badge-text {
		font-size: 0.8rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		color: var(--dash-text-primary);
	}
	.swap-subtitle {
		font-size: 0.75rem;
		color: var(--dash-text-primary);
		font-family: 'Nunito Sans', sans-serif;
		margin: 0;
	}
	.powered-by {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		margin-top: 0.15rem;
		span {
			font-size: 0.75rem;
			color: var(--dash-text-muted);
			font-family: 'Nunito Sans', sans-serif;
		}
		.magi-logo {
			height: 20px;
			width: auto;
		}
	}

	/* Fields */
	.swap-field {
		background: var(--dash-swap-field-bg);
		border: 1px solid var(--dash-card-border);
		border-radius: 16px;
		padding: 0.875rem 1rem;
	}
	.to-field {
		cursor: default;
	}
	.field-top {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-bottom: 0.5rem;
	}
	.field-label {
		color: var(--dash-text-secondary);
		font-size: 0.75rem;
		font-weight: 600;
	}
	.network-tag {
		margin-left: auto;
		margin-right: 0.5rem;
		padding: 0.2rem 0.55rem;
		border-radius: 1rem;
		background: var(--dash-chip);
		border: 1px solid var(--dash-card-border);
		color: var(--dash-text-muted);
		font-size: 0.65rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.swap-arrow-wrap {
		display: flex;
		justify-content: center;
		margin: -0.35rem 0;
		position: relative;
		z-index: 1;
	}
	.swap-arrow-btn {
		all: unset;
		width: 28px;
		height: 28px;
		border-radius: 50%;
		background: var(--dash-card-bg);
		border: 1px solid rgba(111, 106, 248, 0.4);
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

		/* Icon crossfade: single arrow visible by default, swap arrow on hover */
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
			border-color: rgba(111, 106, 248, 0.15);
			&:hover :global(.tooltip),
			&:focus-visible :global(.tooltip) {
				opacity: 1;
				visibility: visible;
			}
		}
	}
	.receiver-field {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		margin-top: 0.75rem;
	}
	.balance-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin-top: 0.375rem;
		padding: 0 0.25rem;
	}
	.balance-label {
		font-size: 0.7rem;
		color: var(--dash-text-muted);
		font-family: 'Nunito Sans', sans-serif;
	}
	.max-btn {
		padding: 0.15rem 0.5rem;
		border: 1px solid rgba(111, 106, 248, 0.35);
		border-radius: 12px;
		background: transparent;
		color: var(--dash-text-secondary);
		font-size: 0.65rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		cursor: pointer;
		transition:
			background-color 0.15s ease,
			border-color 0.15s ease,
			color 0.15s ease;
	}
	.max-btn:hover {
		background: rgba(111, 106, 248, 0.15);
		color: var(--dash-text-primary);
		border-color: var(--dash-accent-purple);
	}
	.receiver-hint {
		margin: 0.35rem 0 0;
		font-size: 0.75rem;
		color: var(--dash-text-muted, rgba(255, 255, 255, 0.6));
	}
	.receiver-warn {
		color: var(--dash-accent-red, #e2595b);
	}
	.receiver-input-wrap {
		display: flex;
		align-items: center;
		background: var(--dash-swap-field-bg);
		border: 1px solid var(--dash-card-border);
		border-radius: 16px;
		padding: 0.875rem 1rem;
	}
	.receiver-input-wrap.error {
		border-color: var(--dash-accent-red, #e2595b);
	}
	.receiver-input-wrap input {
		flex: 1;
		background: none;
		border: none;
		color: var(--dash-text-primary);
		font: inherit;
		font-size: 0.85rem;
		min-width: 0;
	}
	.receiver-input-wrap input:focus {
		outline: none;
	}
	.receiver-input-wrap input::placeholder {
		color: var(--dash-text-muted);
	}
	.slippage-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin-top: 0.75rem;
	}
	.slippage-options {
		display: flex;
		gap: 0.25rem;
	}
	.slippage-options button {
		padding: 0.25rem 0.55rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 12px;
		background: transparent;
		color: var(--dash-text-secondary);
		cursor: pointer;
		font-size: var(--text-xs);
		font-weight: 500;
		transition:
			background-color 0.15s ease,
			border-color 0.15s ease;
	}
	.slippage-options button.active {
		background-color: var(--dash-accent-purple);
		color: var(--dash-text-primary);
		border-color: var(--dash-accent-purple);
	}
	.slippage-options button:hover:not(.active) {
		background-color: var(--dash-card-border);
	}
	.custom-slippage {
		display: flex;
		align-items: center;
		gap: 0.2rem;
		border: 1px solid var(--dash-accent-purple);
		border-radius: 12px;
		padding: 0.15rem 0.4rem;
		background: transparent;
	}
	.custom-slippage input {
		width: 3rem;
		height: auto;
		border: none;
		background: transparent;
		color: var(--dash-text-primary);
		font-size: var(--text-xs);
		font-weight: 500;
		outline: none;
		text-align: right;
		-moz-appearance: textfield;
	}
	.custom-slippage input::-webkit-inner-spin-button,
	.custom-slippage input::-webkit-outer-spin-button {
		-webkit-appearance: none;
		margin: 0;
	}
	.custom-slippage span {
		font-size: var(--text-xs);
		color: var(--dash-text-muted);
	}
	.btc-deposit {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		min-width: 22rem;
		max-width: 28rem;
	}
	.btc-deposit-intro {
		color: var(--dash-text-secondary);
		font-size: 0.85rem;
		line-height: 1.4;
		margin: 0;
	}
	.btc-deposit-loading,
	.btc-deposit-status {
		color: var(--dash-text-muted);
		font-size: 0.8rem;
		margin: 0;
	}
	.btc-deposit-error {
		color: var(--dash-accent-red, #e2595b);
		font-size: 0.8rem;
		margin: 0;
	}
	.btc-deposit-qr {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.5rem;
		padding: 0.25rem 0 0.5rem;
		img {
			background: var(--dash-chip);
			border: 1px solid var(--dash-card-border);
			border-radius: 16px;
			padding: 0.75rem;
		}
	}
	.btc-deposit-qr-hint {
		font-size: 0.7rem;
		color: var(--dash-text-muted);
		text-align: center;
	}
	.btc-deposit-field {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.btc-deposit-label {
		font-size: 0.7rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--dash-text-muted);
	}
	.btc-deposit-actions {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin-top: 0.5rem;
	}
	.input-wrap {
		min-height: 42.2px;
	}

	/* Token selector */
	.token-select {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		padding: 0.375rem 0.625rem;
		background: var(--dash-chip);
		border: 1px solid rgba(111, 106, 248, 0.35);
		border-radius: 2rem;
		color: white;
		cursor: pointer;
		white-space: nowrap;
		font-family: inherit;
		&:hover {
			border-color: #6f6af8;
			background: rgba(111, 106, 248, 0.1);
		}
	}
	.token-img {
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 50%;
	}
	.token-name {
		font-weight: 700;
		font-size: 0.8rem;
		&.muted {
			color: var(--dash-text-muted);
		}
	}

	/* Swap details
	   Grows to fill the space between slippage and the bottom of .swap-middle,
	   distributing rows evenly. When a warning/status appears below, .swap-details
	   shrinks naturally to make room. Min-gap kept so rows don't collide in
	   tight layouts (mobile, many rows). */
	.swap-details {
		flex: 1;
		display: flex;
		flex-direction: column;
		justify-content: space-evenly;
		gap: 0.375rem;
		padding: 0.75rem 0 0.25rem;
		border-top: 1px solid var(--dash-card-border);
		margin-top: 0.5rem;
	}
	.detail-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-bottom: 1px;
	}
	.detail-label {
		color: var(--dash-text-muted);
		font-size: 0.7rem;
	}
	.detail-value {
		color: var(--dash-text-secondary);
		font-size: 0.7rem;
		font-weight: 500;
	}
	.detail-value.route {
		color: #6f6af8;
		font-weight: 600;
	}
	.detail-sublabel {
		font-size: 0.65rem;
		opacity: 0.7;
	}
	.detail-free {
		color: var(--dash-accent-green) !important;
	}
	.detail-cost {
		color: #f59e0b !important;
	}
	.field-usd-approx {
		display: block;
		font-size: 0.7rem;
		color: var(--dash-text-muted);
		margin-top: 0.2rem;
		font-family: 'Noto Sans Mono Variable', monospace;
	}
	.impact-pct {
		font-weight: 600;
		&.good {
			color: var(--dash-success, #22c55e);
		}
		&.medium {
			color: var(--dash-warning, #f59e0b);
		}
		&.bad {
			color: var(--dash-error, #ef4444);
		}
	}

	.swap-status {
		text-align: center;
		font-size: var(--text-sm);
		color: var(--dash-accent-green);
		margin-top: 0.5rem;
		&.error {
			color: var(--dash-accent-red);
		}
	}

	/* ── Token Dialog ── */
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
		&.active {
			border-color: var(--dash-accent-purple);
			background-color: rgba(111, 106, 248, 0.15);
		}
		&.disabled,
		&:disabled {
			cursor: not-allowed;
			position: relative;
			color: var(--dash-text-muted);
			background-color: var(--dash-surface);
			border-color: var(--dash-card-border);
			.chip-icon {
				opacity: 0.4;
			}
			&:hover {
				background-color: var(--dash-surface);
				border-color: var(--dash-card-border);
			}
		}
		&.muted {
			position: relative;
			border-color: var(--dash-accent-purple);
		}
		.chip-icon {
			width: 1.25rem;
			height: 1.25rem;
			border-radius: 50%;
		}
		&:hover :global(.tooltip),
		&:focus-within :global(.tooltip) {
			opacity: 1;
			visibility: visible;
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
	.network-cards {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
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
		.network-card-name {
			font-weight: 500;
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
</style>
