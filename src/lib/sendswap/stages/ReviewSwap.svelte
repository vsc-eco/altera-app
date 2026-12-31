<script lang="ts">
	import { Notice } from '$lib/ui';
	import { slipFeeRuleInForce } from '$lib/calc';
	import { getAuth } from '$lib/auth/store';
	import Card from '$lib/cards/Card.svelte';
	import { CoinAmount, formatUsd } from '$lib/currency/CoinAmount';
	import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
	import { swapSettlementLabel } from '$lib/sendswap/utils/getNetwork';
	import moment from 'moment';
	import { requireTxState } from '$lib/sendswap/utils/txState.svelte';
	import { Dot, EqualApproximately, X } from '@lucide/svelte';
	import WaveLoading from '$lib/components/WaveLoading.svelte';
	import PillButton from '$lib/PillButton.svelte';
	import CoinNetworkIcon from '$lib/currency/CoinNetworkIcon.svelte';
	import Dialog from '$lib/zag/Dialog.svelte';
	import TxStatus from '../components/shared/TxStatus.svelte';
	import BtcSwapDeposit from '../components/BtcSwapDeposit.svelte';
	import BtcRefundAddressField from '../components/BtcRefundAddressField.svelte';
	import { getHiveAssetName, getHbdAssetName } from '../../../client';
	import { swapFeeExceedsGuard, swapFeeGuardReason, swapFeeLabelPct } from '$lib/pools/swapCalc';
	import { payoutArrival, type EvmPayoutGas } from '$lib/magiTransactions/eth/payoutFee';
	import { describeEvmWithdraw } from '$lib/magiTransactions/eth/withdrawFee';
	import { numberFormatLanguage } from '$lib/constants';
	import { getUsernameFromAuth } from '$lib/getAccountName';
	import {
		estimateBtcUnmapFee,
		type BtcFeeEstimate
	} from '$lib/magiTransactions/bitcoin/btcFeeEstimate';
	import {
		BTC_SWAP_MINIMUM_MESSAGE,
		checkBtcRefundAddress,
		hasBtcSwapMinAmountOut,
		loginHasBtcRefundAddress,
		meetsBtcSwapMinimum
	} from '$lib/magiTransactions/bitcoin/swapDeposit';
	import { isVscTestnet } from '$lib/../client';
	import {
		buildEvmSwapInstruction,
		ETH_DEPOSIT_MINIMUM_TEXT,
		MAX_DEPOSIT_RECIPIENT_BYTES_V2,
		meetsEthDepositMinimum,
		meetsUsdcDepositMinimum,
		usdcDepositMinimumText
	} from '$lib/magiTransactions/eth/evmSwapDeposit';
	import {
		fetchActiveVaultAddress,
		fetchDepositContractAddress,
		fetchDepositContractV2Address,
		sendBridgeDepositFromWallet
	} from '$lib/magiTransactions/eth/bridgeDeposit';
	import {
		sendMagiDepositFromBrowserWallet,
		sendVaultSwapFromBrowserWallet,
		watchBrowserWallets,
		type BrowserWallet
	} from '$lib/magiTransactions/eth/magiDeposit';
	import { withSideWallet } from '$lib/auth/sideWallet';
	import {
		cancelPhoneWallet,
		connectPhoneWallet,
		PHONE_WALLET_ID
	} from '$lib/magiTransactions/eth/phoneWallet';
	import QRCode from 'qrcode';
	import BasicCopy from '$lib/components/BasicCopy.svelte';
	import { canPayFrom, needsEvmWallet } from '$lib/sendswap/utils/sourceNetworks';
	import { evmMinDeposit, evmProofFee } from '$lib/stores/currentBalance';
	import { depositSwapInput } from '$lib/magiTransactions/eth/depositProofFee';
	import {
		pendingEvmDeposits,
		pendingForWallet,
		recordPendingDeposit
	} from '$lib/magiTransactions/eth/pendingDeposits';
	import EvmDepositWait from '$lib/sendswap/components/EvmDepositWait.svelte';
	import EvmPendingDeposits from '$lib/sendswap/components/EvmPendingDeposits.svelte';
	import {
		ALTERA_FEE_BPS,
		alteraFeePct,
		applyAlteraFee,
		swapPaysAlteraFee
	} from '$lib/magiTransactions/hive/vscOperations/swap';
	import {
		computeNetToAmountSmallest,
		isLightningWithdrawFlow
	} from '$lib/sendswap/utils/reviewSwapFees';
	import { swapFeeRows, type PayoutNetworkFee } from '$lib/sendswap/utils/swapFeeRows';
	import { otherMagiPayee } from '$lib/sendswap/utils/magiPayee';
	import { getUsernameFromDid } from '$lib/getAccountName';
	import { usdPerUnit } from '$lib/currency/convert';

	const auth = $derived(getAuth()());
	let {
		editStage = () => {},
		isActive = true,
		status,
		waiting = false,
		abort = () => {},
		next,
		onSent,
		previous,
		goHome,
		popup = false
	}: {
		editStage?: (complete: boolean) => void;
		isActive?: boolean;
		status: { message: string; isError: boolean };
		waiting?: boolean;
		abort?: () => void;
		next?: () => void;
		/**
		 * A route that broadcasts OUTSIDE `send()` reports its transaction here,
		 * and StepsMachine moves to the Complete stage on it — the same way a
		 * `send()` result does. Without it an Ethereum-funded swap signed
		 * successfully and then sat on Review with a one-line note, because this
		 * screen has no other way to say "it went".
		 */
		onSent?: (id: string) => void;
		previous?: () => void;
		goHome?: () => void;
		popup?: boolean;
	} = $props();

	const txState = requireTxState();
	const asSwap = $derived(txState.kind === 'swap' ? txState : null);

	// This review stage is shared across all flows, so the title follows the
	// txState kind — otherwise a deposit/withdraw/send reads "Review Swap".
	const reviewTitle = $derived(
		txState.kind === 'deposit'
			? 'Review Deposit'
			: txState.kind === 'withdraw'
				? 'Review Withdrawal'
				: txState.kind === 'transfer'
					? 'Review Send'
					: 'Review Swap'
	);
	// Same reasoning for the confirm button: a deposit/withdraw/send must not
	// ask the user to press "Swap".
	const confirmLabel = $derived(
		txState.kind === 'deposit'
			? 'Deposit'
			: txState.kind === 'withdraw'
				? 'Withdraw'
				: txState.kind === 'transfer'
					? 'Send'
					: 'Swap'
	);

	// Mark the review stage as "complete" (user can proceed) as soon as it
	// becomes the active stage. The user clicking the forward button is then
	// what triggers the actual broadcast.
	$effect(() => {
		if (isActive) editStage(true);
	});

	// Drive the popup Dialog open/close from the stage's active state. Use
	// a previous-value tracker so that if the user dismisses the dialog
	// (Esc / X), we don't immediately reopen it on the next effect run.
	let dialogOpen = $state(false);
	let dialogToggle = $state<(o?: boolean) => void>(() => {});
	let lastIsActive = false;
	let lastDialogOpen = false;
	$effect(() => {
		if (!popup) return;
		if (isActive !== lastIsActive) {
			lastIsActive = isActive;
			dialogToggle?.(isActive);
			lastDialogOpen = isActive;
		}
	});
	// User dismissed the dialog (X / backdrop / Esc) while the steps
	// machine still considers this stage active. Send them back to
	// the home step so the parent's NavButtons (Swap button) shows
	// again. Without this the steps machine stays pinned to the
	// popup stage and NavButtons stays hidden.
	$effect(() => {
		if (!popup) return;
		if (dialogOpen === lastDialogOpen) return;
		lastDialogOpen = dialogOpen;
		if (!dialogOpen && isActive) {
			goHome?.();
		}
	});

	let toCoin = $derived(txState.to?.coin ?? Coin.unk);
	let fromCoin = $derived(txState.from?.coin ?? Coin.unk);

	// A swap paid with Bitcoin from a Bitcoin wallet (Leather, Xverse, ...) has
	// no Magi transaction to sign: the BTC is still on L1. Confirming opens the
	// "Send Bitcoin" step instead (deposit address + wallet send), the same flow
	// as the QuickSwap card. Going through send() here threw and left the
	// "Waiting for signature" overlay up with no wallet prompt.
	/** A Bitcoin wallet login can send the BTC from the app; every other login
	 *  pays the issued address by hand or by QR. */
	const btcWalletLogin = $derived(
		auth.value?.provider === 'reown' && !!auth.value.did?.startsWith('did:pkh:bip122:')
	);

	/**
	 * A swap paid with BTC that is still on L1 — from ANY login.
	 *
	 * This was gated on a Bitcoin wallet login, which meant a Hive or EVM user
	 * could pick BTC as a source and then reach nothing: send() has no route for
	 * BTC on L1, so the review simply dead-ended. The deposit flow never needed
	 * the wallet though — the address comes from the mapping bot and the user can
	 * pay it from anywhere. The contract refunds a failed swap to the address
	 * that SENT the BTC (proven by the bot), so a login that cannot produce a
	 * Bitcoin refund address is not a reason to refuse the swap.
	 */
	const payWithBtcWallet = $derived(
		txState.kind === 'swap' &&
			txState.from?.network.value === Network.btcMainnet.value &&
			fromCoin.value === Coin.btc.value &&
			toCoin.value !== Coin.btc.value
	);
	/**
	 * A swap paid with ETH that is still on Ethereum. Like the BTC-wallet case
	 * there is no Magi transaction to sign — the swap rides in the calldata of
	 * an L1 transfer to the bridge vault — so send() has no route for it and
	 * confirming does that transfer here instead.
	 *
	 * ETH rides in that transfer's calldata. USDC cannot — an ERC-20 Transfer
	 * event carries no depositor-signed intent — so it goes through
	 * MagiDeposit.depositToken with the instruction in its `recipient`
	 * argument, which the depositor signs as part of their own call
	 * (EXPLICIT-1). The bridge has read that since account-mapping PR #35, live
	 * on mainnet 2026-12-06. Both land in `sendBridgeDepositFromWallet`, which
	 * picks the channel from the coin.
	 */
	const payWithEthWallet = $derived(
		txState.kind === 'swap' &&
			txState.from?.network.value === Network.ethMainnet.value &&
			(fromCoin.value === Coin.eth.value || fromCoin.value === Coin.usdc.value) &&
			// The login's own half of the question, shared with the source card
			// rather than spelled a second time here: an EVM login signs through
			// Reown, any other login has a browser wallet sign beside it, and a
			// Reown Bitcoin login cannot do either (sourceNetworks.ts).
			canPayFrom(Network.ethMainnet.value, auth.value)
	);
	/**
	 * Who signs the L1 transfer: the login itself (an EVM login, through Reown)
	 * or a wallet installed in this browser, standing beside a login that cannot
	 * sign on Ethereum — a Hive one.
	 *
	 * The source is offered to both because an EVM signature is required but the
	 * EVM wallet need not be the login, exactly as the Ethereum deposit page
	 * already does it. `withSideWallet` keeps the signing wallet from becoming
	 * the login (sideWallet.ts); without it Reown's connectors adopt the wallet
	 * the moment it answers, and a Hive user would be logged out of their own
	 * account by paying for a swap.
	 */
	const ethNeedsBrowserWallet = $derived(
		payWithEthWallet && needsEvmWallet(Network.ethMainnet.value, auth)
	);
	let browserWallets = $state<BrowserWallet[] | null>(null);
	let chosenWalletId = $state<string | undefined>(undefined);
	// Watched only while a browser wallet is what will sign: the probe asks
	// every wallet in the page to announce itself, which is not a thing to do
	// for a swap they will not sign. It keeps listening rather than looking
	// once, so a wallet whose extension starts late still appears (a cold
	// browser announces after the first frame).
	$effect(() => {
		if (!ethNeedsBrowserWallet) return;
		return watchBrowserWallets((w) => (browserWallets = w));
	});
	const chosenWallet = $derived(
		browserWallets?.find((w) => w.id === chosenWalletId) ?? browserWallets?.[0]
	);
	/** USDC takes the deposit-recipient channel, which is bounded at 128 bytes
	 *  and cannot settle back on Ethereum; ETH takes the unbounded calldata. */
	const payWithUsdcWallet = $derived(payWithEthWallet && fromCoin.value === Coin.usdc.value);

	/** The bridge's MagiDepositV2 (256 bytes), once it names one: a USDC swap
	 *  then goes through it, so the OsaSwap fee fits every receiver. Null until
	 *  read and on a bridge without it (MagiDeposit's 128 bytes then). */
	let usdcDepositV2 = $state<string | null>(null);
	$effect(() => {
		const did = auth.value?.did;
		if (!payWithUsdcWallet || !did) return;
		let live = true;
		void fetchDepositContractV2Address(did).then((a) => {
			if (live) usdcDepositV2 = a;
		});
		return () => {
			live = false;
		};
	});

	/** The instruction this swap would send, or why it cannot be built. */
	const ethSwapInstruction = $derived(
		payWithEthWallet && txState.to
			? buildEvmSwapInstruction({
					recipient: txState.toUsername,
					fromCoin: fromCoin.value,
					channel: payWithUsdcWallet ? 'deposit_recipient' : 'calldata',
					recipientCap:
						payWithUsdcWallet && usdcDepositV2 ? MAX_DEPOSIT_RECIPIENT_BYTES_V2 : undefined,
					toCoin: txState.to.coin.value,
					toNetwork: txState.to.network.value,
					minAmountOut: asSwap?.minAmountOut,
					payoutMaxFee: asSwap?.payoutFeeLimit?.maxFee
				})
			: null
	);
	const belowBridgeMinimum = $derived.by(() => {
		if (!payWithEthWallet) return undefined;
		const amount = txState.fromAmount || '0';
		if (payWithUsdcWallet) {
			const min = $evmMinDeposit.usdc;
			if (meetsUsdcDepositMinimum(amount, min)) return undefined;
			return usdcDepositMinimumText(min);
		}
		return meetsEthDepositMinimum(amount) ? undefined : ETH_DEPOSIT_MINIMUM_TEXT;
	});
	/**
	 * Which signer pays an Ethereum-funded swap: an extension in this browser,
	 * or a wallet on the user's phone over WalletConnect's QR.
	 *
	 * Defaults to whichever can actually work — 'phone' when nothing announced
	 * itself, so a desktop with no extension opens on the route that succeeds
	 * instead of on a dead end. Left to the user after that: someone with
	 * MetaMask installed may still want to sign with the phone that holds the
	 * funds, which is the whole point of offering both.
	 */
	let walletRouteChoice = $state<'browser' | 'phone' | null>(null);
	const walletRoute = $derived(
		walletRouteChoice ?? (browserWallets && browserWallets.length === 0 ? 'phone' : 'browser')
	);

	const ethSwapBlocked = $derived(
		ethSwapInstruction && !ethSwapInstruction.ok
			? ethSwapInstruction.error
			: belowBridgeMinimum
				? `A swap paid from Ethereum needs at least ${belowBridgeMinimum}: the bridge does not act on less, so it would be neither swapped nor sent back.`
				: // Nothing in the browser AND no phone route to fall back on. The
					// phone route is always available (WalletConnect ships with the
					// app), so this is now only reachable if the user has explicitly
					// chosen the browser route with nothing in it.
					// `browserWallets === null` is "still looking", not "none".
					ethNeedsBrowserWallet && walletRoute === 'browser' && browserWallets?.length === 0
					? 'No Ethereum wallet was found in this browser. Scan with a wallet on your phone instead, or install one (MetaMask, Rabby) and reload.'
					: undefined
	);

	let ethSending = $state(false);
	let ethSendError = $state<string | null>(null);
	let ethSentHash = $state<string | null>(null);

	/**
	 * DEPOSIT-PROOFFEE-1: a swap paid from Ethereum is a deposit first, and the
	 * bridge takes `pf-<asset>` out of it before routing. The card already quotes
	 * the pool on what is left (SwapOptions), so these rows only say where the
	 * difference went: without them the amount leaving the wallet and the amount
	 * the output was computed from silently disagree.
	 */
	const depositFeeSplit = $derived(
		depositSwapInput(
			new CoinAmount(txState.fromAmount || '0', fromCoin).amount,
			fromCoin.value,
			txState.from?.network.value,
			$evmProofFee
		)
	);

	/**
	 * The ~30 minute wait, acknowledged before the swap can be signed, and the
	 * resend guard (pendingDeposits.ts). Both only apply to a swap paid from
	 * Ethereum: every other route settles on Magi in a block.
	 */
	let ethAcknowledged = $state(false);
	/** The account that will sign on Ethereum: the login's own, or whichever one
	 *  the browser or phone wallet named when it was last asked. */
	let ethBrowserSigner = $state<string | null>(null);
	const ethSigner = $derived(
		ethNeedsBrowserWallet ? ethBrowserSigner : (auth.value?.address ?? null)
	);
	// Ticked, so an entry leaves the 45 minute window on its own.
	let guardNow = $state(Date.now());
	$effect(() => {
		if (!payWithEthWallet) return;
		const t = setInterval(() => (guardNow = Date.now()), 30_000);
		return () => clearInterval(t);
	});
	const ethPending = $derived(
		payWithEthWallet ? pendingForWallet($pendingEvmDeposits, ethSigner, guardNow) : []
	);
	let askingResend = $state(false);
	let resendAllowed = $state(false);
	/** Confirm is held until the wait is acknowledged. The guard's own question
	 *  is asked by `sendEthSwap`, which is also where "anyway" is answered. */
	const ethSwapNeedsAck = $derived(payWithEthWallet && !ethAcknowledged);

	/**
	 * Where the phone connection has got to. Three waits that look identical
	 * from outside and need completely different things from the user —
	 * nothing, a scan, or their phone's approval — so each one says so.
	 */
	let phoneStage = $state<'starting' | 'scan' | 'resuming' | 'approve' | null>(null);
	/** The pairing URI, while the phone has yet to scan it. */
	let phoneUri = $state<string | null>(null);
	/** Its QR. Null with a URI set means the code could not be DRAWN. */
	let phoneQrDataUrl = $state<string | null>(null);
	let phoneWaiting = $state(false);

	async function showPhoneQr(uri: string) {
		phoneUri = uri;
		try {
			phoneQrDataUrl = await QRCode.toDataURL(uri, { width: 220, margin: 1 });
		} catch (err) {
			// Not fatal and not silent: the link below the code is the way
			// through when the canvas cannot be drawn.
			console.error('WalletConnect QR could not be drawn', err);
			phoneQrDataUrl = null;
		}
	}

	function clearPhoneWallet() {
		phoneStage = null;
		phoneUri = null;
		phoneQrDataUrl = null;
		phoneWaiting = false;
	}

	async function abandonPhoneWallet() {
		clearPhoneWallet();
		await cancelPhoneWallet();
	}

	async function sendEthSwap() {
		if (!ethSwapInstruction?.ok || ethSending || !ethAcknowledged) return;
		// One of these is already in flight from this wallet: ask before signing a
		// second. Not a block — "Send another anyway" comes straight back here.
		if (!resendAllowed && ethPending.length > 0) {
			askingResend = true;
			return;
		}
		ethSending = true;
		ethSendError = null;
		// Whichever account signs. On the browser and phone routes the login is
		// not the signer, so the wallet tells us (`onAccount`) and the guard is
		// keyed by that.
		let signedBy = ethSigner ?? '';
		// The amount and the words of this press: both follow the form and the pools
		// while a wallet is being connected, and a large amount must not go out with
		// the minimum of another one.
		const { instruction } = ethSwapInstruction;
		const amount = new CoinAmount(txState.fromAmount || '0', fromCoin);
		const rememberSigner = (address: string) => {
			signedBy = address;
			ethBrowserSigner = address;
		};
		try {
			const did = auth.value?.did;
			if (!did) throw new Error('Sign in first.');
			// The vault is read when the wallet is about to be asked (below),
			// not here: with a phone the pairing takes however long the user needs
			// to find it, and a vault rotation in that time sent the swap to the
			// previous generation. THORChain's clients read the inbound address
			// right before signing for the same reason.
			const readVault = async () => {
				const vault = await fetchActiveVaultAddress(did);
				if (!vault)
					throw new Error('The bridge vault could not be read just now. Try again in a moment.');
				return vault;
			};
			// USDC is paid through MagiDeposit, so it needs that contract's
			// address. There is no account in this route to derive it from — the
			// instruction occupies the argument an account would — so it is read
			// here, from the login's own DID, as the deposit page does.
			// MagiDepositV2 when the bridge names one (read again here, as the
			// instruction may have been sized for it), else MagiDeposit. Each
			// send checks the instruction against its own contract's bound.
			const depositContract = payWithUsdcWallet
				? ((await fetchDepositContractV2Address(did)) ?? (await fetchDepositContractAddress(did)))
				: undefined;
			if (payWithUsdcWallet && !depositContract)
				throw new Error(
					'The bridge deposit contract could not be read just now. Try again in a moment.'
				);
			if (ethNeedsBrowserWallet) {
				// A wallet signs beside the login, inside `withSideWallet` so it
				// never becomes the login (sideWallet.ts). Either an extension in
				// this browser, or — when the wallet lives on the user's phone —
				// a WalletConnect session they open by scanning a QR.
				const usingPhone = walletRoute === 'phone';
				const wallet = usingPhone ? null : chosenWallet;
				if (!usingPhone && !wallet)
					throw new Error(
						'No Ethereum wallet was found in this browser. Scan with a phone wallet instead, or install one and reload.'
					);
				// The CONNECT is inside the guard too, not just the signing: with a
				// phone the window between asking and signing is however long the
				// user takes to find it, and that whole time is when a wagmi
				// connector would otherwise adopt the wallet as the login.
				ethSentHash = await withSideWallet(usingPhone ? PHONE_WALLET_ID : wallet!.id, async () => {
					let provider = wallet?.provider;
					if (usingPhone) {
						phoneWaiting = true;
						phoneStage = 'starting';
						try {
							provider = await connectPhoneWallet((progress) => {
								phoneStage = progress.stage;
								if (progress.stage === 'scan') void showPhoneQr(progress.uri);
							});
							// The code has done its job once the session is up; leaving
							// it on screen through the signing step reads as "scan
							// again". The PANEL stays, because the phone is still
							// where the next thing has to happen.
							phoneUri = null;
							phoneQrDataUrl = null;
						} catch (err) {
							clearPhoneWallet();
							throw err;
						}
					}
					const vault = await readVault();
					return payWithUsdcWallet
						? // USDC has no calldata channel: the instruction travels as
							// MagiDeposit.depositToken's `recipient`, which is where the
							// account normally goes (EXPLICIT-1).
							sendMagiDepositFromBrowserWallet(
								amount,
								depositContract!,
								vault,
								instruction,
								provider!,
								{ pickAccount: !usingPhone, onAccount: rememberSigner }
							)
						: // ETH rides in the transfer's own calldata, so this is a plain
							// transfer to the vault and NOT a MagiDeposit call.
							// No account picker over WalletConnect: the pairing already
							// settled which account signs, and asking again is a second
							// prompt on the phone for a choice already made.
							sendVaultSwapFromBrowserWallet(amount, vault, instruction, provider!, {
								pickAccount: !usingPhone,
								onAccount: rememberSigner
							});
				});
			} else {
				const vault = await readVault();
				ethSentHash = await sendBridgeDepositFromWallet(amount, vault, auth.value?.address ?? '', {
					instruction,
					...(depositContract ? { depositContract } : {})
				});
			}
			// Signed and broadcast: hand the hash up so the flow advances to
			// Complete. Inside the try, after the send resolved — a failure must
			// not advance, and `ethSentHash` is only set on success.
			if (ethSentHash) {
				// Remembered before the flow moves on: this screen is gone by the
				// time the next swap is typed, and the guard has to outlive it.
				recordPendingDeposit({
					wallet: signedBy,
					txHash: ethSentHash,
					asset: fromCoin.value,
					amount: depositFeeSplit.amount,
					net: depositFeeSplit.net,
					sentAt: Date.now(),
					kind: 'swap',
					to: txState.toUsername || undefined
				});
				onSent?.(ethSentHash);
			}
		} catch (err) {
			ethSendError = err instanceof Error ? err.message : String(err);
		} finally {
			ethSending = false;
			// The phone panel stays up through the signing step — the phone is
			// where the work is — so it comes down here, when the send is over
			// either way, and not when the pairing finished.
			clearPhoneWallet();
		}
	}

	let btcDepositOpen = $state(false);

	/**
	 * The BTC-wallet route is the one swap route that does NOT go through
	 * `send()`, and `send()` is where every other route gets its
	 * SWAP_NEEDS_QUOTE_MESSAGE gate (sendUtils.ts). So this route had no quote
	 * gate at all: Confirm opened the Send Bitcoin step, which asked
	 * `buildBtcSwapInstruction` for an instruction, which refuses a swap with no
	 * `min_amount_out` — both refund branches do, and DEPOSIT_SWAP_REFUNDS_ACTIVE
	 * has been on for a while. The user confirmed a swap and landed on a dead
	 * step reading "The quote is not ready yet", with Back as the only way out.
	 *
	 * Asking the builder's own predicate, not `hasQuoteMinimum`: the latter
	 * accepts a minimum of 0 and the instruction does not, so gating on it would
	 * still let a dust swap through to the same dead end.
	 */
	const btcWalletNeedsQuote = $derived(
		payWithBtcWallet && !hasBtcSwapMinAmountOut(asSwap?.minAmountOut)
	);

	/**
	 * The OTHER thing the instruction builder refuses, and the one that was
	 * still reaching the dead end this screen's quote gate was added to close.
	 *
	 * A swap paid with Bitcoin has a floor of its own — 10,000 sats, so a
	 * refund can carry its own miner fee home — which is ten times the
	 * bridge's plain deposit floor. The amount field shows the bridge's,
	 * because `bridgeMinimum` had no idea the deposit was for a swap, so an
	 * amount between the two read as fine the whole way: the field accepted
	 * it, Review accepted it, Confirm opened "Send Bitcoin", and the dialog —
	 * having just promised "Send exactly the amount below to the address
	 * shown" — said no and offered Back. Reported from a real browser on
	 * 2026-12-09 as "btc from mainnet with a hive login does not generate the
	 * qr".
	 *
	 * Refused here instead, where the amount is on screen and Back leads
	 * somewhere useful, and in the same words the builder would have used.
	 */
	const btcSwapBlocked = $derived.by(() => {
		if (!payWithBtcWallet) return undefined;
		const sats = new CoinAmount(txState.fromAmount || '0', Coin.btc).amount;
		return meetsBtcSwapMinimum(sats) ? undefined : BTC_SWAP_MINIMUM_MESSAGE;
	});

	/**
	 * The login's own refund target: a Bitcoin wallet login's address, or a Hive
	 * login's `hive:` account. Only the first is one the contract can pay BTC
	 * back to — a `hive:` value is dropped by the instruction builder, and the
	 * contract downgrades it to "held" (RefundMagi -> RefundNone).
	 */
	const loginRefundTo = $derived(
		auth.value?.provider === 'aioha' && auth.value.username
			? `hive:${auth.value.username}`
			: auth.value?.address
	);
	/**
	 * An optional Bitcoin fallback for a login that has none. The PROVEN sender
	 * outranks it in the contract, so it only decides what happens when the
	 * sender cannot be proven — today, a hold waiting for a manual release.
	 */
	let btcRefundAddress = $state('');
	const showBtcRefundField = $derived(payWithBtcWallet && !loginHasBtcRefundAddress(loginRefundTo));
	const btcRefundCheck = $derived(
		checkBtcRefundAddress({
			address: btcRefundAddress,
			toNetwork: txState.to?.network.value ?? '',
			testnet: isVscTestnet()
		})
	);
	/** What the instruction carries: the login's Bitcoin address when it has
	 *  one, else what was typed. Blank stays blank, which is today's behaviour. */
	const btcRefundTo = $derived(
		loginHasBtcRefundAddress(loginRefundTo)
			? loginRefundTo
			: btcRefundAddress.trim() || loginRefundTo
	);

	// Start from the review every time the stage opens.
	$effect(() => {
		if (!isActive) btcDepositOpen = false;
	});

	/**
	 * The Ethereum route's state belongs to ONE swap, so the dialog gives it
	 * back when it closes.
	 *
	 * The dialog is never unmounted — QuickSwap and StepsMachine both keep it
	 * mounted and toggle `isActive` — so nothing resets on its own. A finished
	 * swap left `ethSentHash` set, and that is not merely stale: the route
	 * buttons are hidden while it is set and the Swap button is disabled by
	 * it, so the NEXT Ethereum swap opened onto a dialog that could not be
	 * used at all. `walletRouteChoice` stuck too — paying by phone once meant
	 * every later swap opened on the phone route, with the extension a click
	 * away behind "Use a wallet in this browser".
	 *
	 * `ethSending` is part of the condition because the successful path closes
	 * the dialog BEFORE the send's `finally` runs (`onSent` advances the flow
	 * from inside the try). The effect reads it, so it runs again when the
	 * send finishes and resets then.
	 *
	 * `chosenWalletId` deliberately survives: it names an extension that is
	 * still installed and still valid, which is a preference rather than a
	 * leftover, and it can never leave the dialog stuck.
	 */
	$effect(() => {
		if (isActive || ethSending) return;
		ethSentHash = null;
		ethSendError = null;
		walletRouteChoice = null;
		clearPhoneWallet();
	});

	/**
	 * Closed while the pairing was still open: drop it.
	 *
	 * Without this the WalletConnect connect is still pending behind a dialog
	 * the user has dismissed, and a phone that scans the code a moment later
	 * settles it — which then asks them to SIGN a swap they walked away from,
	 * and reports it upward as sent. Only before the pairing completes:
	 * at `approve` the transaction is already with the wallet (for USDC the
	 * allowance may even be broadcast), and tearing the session down there
	 * would lose a send that is on its way rather than cancel one.
	 */
	$effect(() => {
		if (isActive) return;
		if (phoneStage === 'starting' || phoneStage === 'scan' || phoneStage === 'resuming') {
			void abandonPhoneWallet();
		}
	});
	function onConfirm() {
		if (payWithEthWallet) {
			// Backstop for the disabled button: this route signs outside send().
			if (ethSwapBlocked) return;
			void sendEthSwap();
			return;
		}
		if (payWithBtcWallet) {
			// Backstop for the disabled button, the same belt-and-braces
			// QuickSwap.requestSwap keeps: this route broadcasts outside send().
			if (btcWalletNeedsQuote || btcSwapBlocked) return;
			// A refund address that cannot be used is refused rather than
			// dropped: the builder would leave it out of the instruction and the
			// user would believe they had a fallback they do not have.
			if (!btcRefundCheck.ok) return;
			btcDepositOpen = true;
		} else {
			next?.();
		}
	}
	let effectiveFromAmount = $derived(txState.fromAmount || '0');
	// Pool fees are now denominated in the OUTPUT asset: the full input
	// enters the pool and fees are carved off the gross output. So the
	// "amount in" the user commits is simply the gross entered amount.
	let netSwapFromAmountCa = $derived(new CoinAmount(effectiveFromAmount, fromCoin));
	let effectiveToAmount = $derived(txState.toAmount || '0');
	// One rule, shared with the transaction builders: every swap pays while
	// the fee is active. This screen used to carry its own copy — output must
	// leave Magi, never HIVE/HBD, over a USD threshold — which disagreed with
	// what was actually charged.
	// Only a swap pays it: a withdrawal or deposit shown here goes through no
	// router call (0 keeps the "Free" row it showed while the fee was off).
	// A USDC swap whose fee does not fit MagiDeposit's 128 bytes (a bridge with
	// no MagiDepositV2 yet) goes without it: then it is neither shown nor taken
	// off the minimum.
	const exchangeFeePct = $derived(
		txState.kind === 'swap' && !(ethSwapInstruction?.ok && !ethSwapInstruction.paysAlteraFee)
			? alteraFeePct()
			: 0
	);
	const isLightningWithdraw = $derived(
		isLightningWithdrawFlow({
			kind: txState.kind,
			fromNetwork: txState.from?.network.value,
			toNetwork: txState.to?.network.value,
			fromCoin: fromCoin.value,
			toCoin: toCoin.value
		})
	);
	const effectiveAlteraFeeBps = $derived(
		exchangeFeePct !== null ? Math.round(exchangeFeePct * 100) : 0
	);
	const alteraFeeLabelPct = $derived.by(() => {
		if (exchangeFeePct === null) return null;
		return Number.isInteger(exchangeFeePct) ? exchangeFeePct.toFixed(1) : exchangeFeePct.toFixed(2);
	});
	// Compute the converted "to" amount reactively so it displays correctly.
	// Prefer the pool-math `expectedOutput` (already post-fee, in smallest
	// units) over the store's `toAmount` for swaps — otherwise the surface
	// computing `toAmount` (e.g. the QuickSwap card's lightning-rate
	// convertTo, which has no pool fees) can produce a value that
	// disagrees with `minAmountOut` (pool-math × 1-slippage), making the
	// Min. row render higher than the To row.
	let convertedToAmount = $state<CoinAmount<Coin> | undefined>();
	$effect(() => {
		const expectedRaw = asSwap?.expectedOutput;
		if (expectedRaw && expectedRaw !== '0') {
			convertedToAmount = new CoinAmount(Number(expectedRaw), toCoin, true);
			return;
		}
		const toAmt = txState.toAmount;
		if (toAmt && toAmt !== '0') {
			convertedToAmount = new CoinAmount(toAmt, toCoin);
			return;
		}
		// toAmount not yet available — fall back to fromAmount, converting
		// across coins when needed.
		const fromAmt = txState.fromAmount;
		if (!fromAmt || fromAmt === '0' || fromCoin.value === toCoin.value) {
			convertedToAmount = new CoinAmount(fromAmt || '0', toCoin);
			return;
		}
		new CoinAmount(fromAmt, fromCoin).convertTo(toCoin, Network.lightning).then((converted) => {
			// Only use if toAmount still not set
			const current = txState.toAmount;
			if (!current || current === '0') {
				convertedToAmount = converted;
			}
		});
	});
	const fromCoinDisplayLabel = $derived(
		fromCoin.value === Coin.hive.value
			? getHiveAssetName()
			: fromCoin.value === Coin.hbd.value
				? getHbdAssetName()
				: fromCoin.label
	);
	const toCoinDisplayLabel = $derived(
		toCoin.value === Coin.hive.value
			? getHiveAssetName()
			: toCoin.value === Coin.hbd.value
				? getHbdAssetName()
				: toCoin.label
	);
	/** Format amount with display unit (TESTS/TBD) for hive/hbd, else use coin.unit */
	function prettyWithDisplayUnit(amt: CoinAmount<Coin>): string {
		const isNegative = amt.amount < 0;
		// At most 8 places, rounded down, as the swap card: ETH printed all 18
		// ("0.002237650225251909 ETH" for a minimum).
		const shown = Math.min(amt.coin.decimalPlaces, 8);
		const n =
			Math.floor(Math.abs(amt.amount) / 10 ** (amt.coin.decimalPlaces - shown)) / 10 ** shown;
		const formatter = new Intl.NumberFormat(numberFormatLanguage, {
			useGrouping: true,
			minimumFractionDigits: shown,
			maximumFractionDigits: shown
		});
		const unit =
			amt.coin.value === Coin.hive.value
				? getHiveAssetName()
				: amt.coin.value === Coin.hbd.value
					? getHbdAssetName()
					: amt.coin.unit;
		return `${isNegative ? '-' : ''}${formatter.format(n)} ${unit}`;
	}
	/** Like toPrettyMinFigs but with display unit for hive/hbd */
	function prettyMinFigsWithDisplayUnit(
		amt: CoinAmount<Coin>,
		figures?: number,
		decimals?: number
	): string {
		const isNegative = amt.amount < 0;
		const n = Math.abs(amt.amount) / 10 ** amt.coin.decimalPlaces;
		const dec = decimals ?? amt.coin.decimalPlaces;
		const minFigs =
			n < 1 ? Math.min(amt.coin.decimalPlaces, figures ?? dec + 1) : (figures ?? dec + 1);
		const formatter = new Intl.NumberFormat(numberFormatLanguage, {
			useGrouping: true,
			minimumSignificantDigits: minFigs,
			minimumFractionDigits: dec,
			maximumSignificantDigits: 21
		});
		const unit =
			amt.coin.value === Coin.hive.value
				? getHiveAssetName()
				: amt.coin.value === Coin.hbd.value
					? getHbdAssetName()
					: amt.coin.unit;
		return `${isNegative ? '-' : ''}${formatter.format(n)} ${unit}`;
	}
	// Approximate BTC network fee for transfers that settle out to Bitcoin
	// mainnet. The contract calculates the real fee at unmap time from its
	// stored BaseFeeRate; we port the same math for a 1–3-input range so the
	// user sees what will be deducted from `expectedOutput` and `minAmountOut`.
	let btcFeeEstimate = $state<BtcFeeEstimate | null>(null);
	const isToBtcMainnet = $derived(
		txState.to?.network.value === Network.btcMainnet.value &&
			txState.to?.coin.value === Coin.btc.value
	);
	/**
	 * A plain BTC withdrawal with "Deduct fee from amount" off: the contract
	 * charges the miner fee ON TOP (unmap without deduct_fee debits amount +
	 * fee and sends `amount`), so the amount arrives whole and more leaves Magi.
	 * Swap payouts to Bitcoin always deduct it (dex-router-v2 sets deduct_fee),
	 * as does a withdrawal with the box on.
	 */
	const btcFeeOnTop = $derived(txState.kind === 'withdraw' && isToBtcMainnet && !txState.deductFee);
	$effect(() => {
		if (!isToBtcMainnet) {
			btcFeeEstimate = null;
			return;
		}
		let cancelled = false;
		estimateBtcUnmapFee().then((est) => {
			if (!cancelled) btcFeeEstimate = est;
		});
		return () => {
			cancelled = true;
		};
	});
	/** Format a sat count as a thousands-grouped integer. */
	function formatSats(sats: number): string {
		return new Intl.NumberFormat(numberFormatLanguage, { useGrouping: true }).format(
			Math.max(0, Math.round(sats))
		);
	}
	/** Render `low – high UNIT` using `prettyWithDisplayUnit`, unit shown once. */
	function prettyRangeWithDisplayUnit(low: CoinAmount<Coin>, high: CoinAmount<Coin>): string {
		const highStr = prettyWithDisplayUnit(high);
		const lowStr = prettyWithDisplayUnit(low);
		const sp = lowStr.lastIndexOf(' ');
		const lowNum = sp > 0 ? lowStr.slice(0, sp) : lowStr;
		return `${lowNum} - ${highStr}`;
	}
	let inUsd = $state<CoinAmount<Coin>>();
	let feeInUsd = $state<CoinAmount<Coin>>();
	/**
	 * An ETH or USDC withdrawal to Ethereum: the bridge holds the gas (from the
	 * amount, or on top for ETH without the Deduct box), charges the proving fee
	 * on top and gives the unburned gas back later. The withdraw screen priced
	 * it (withdrawFee.ts); Review shows the same figures instead of "No fee"
	 * and the amount as if it all arrived.
	 */
	const evmWithdraw = $derived(
		txState.kind === 'withdraw' && txState.to?.network.value === Network.ethMainnet.value
			? (txState.evmWithdrawFee ?? null)
			: null
	);
	const evmWithdrawText = $derived(
		evmWithdraw
			? describeEvmWithdraw(evmWithdraw, (u) =>
					prettyWithDisplayUnit(new CoinAmount(u, toCoin, true))
				)
			: null
	);
	let total = $derived.by(() => {
		if (evmWithdraw?.debit != null) return new CoinAmount(evmWithdraw.debit, fromCoin, true);
		const gross = new CoinAmount(effectiveFromAmount, fromCoin);
		if (!txState.fee || isLightningWithdraw) return gross;
		return gross.add(txState.fee);
	});
	let fromInTo = $state<CoinAmount<Coin>>();
	$effect(() => {
		if (!txState.from || !txState.to) return;

		// Prefer the pool-math effective rate (expectedOutput / input)
		// over the lightning off-chain reference rate. Fees are
		// output-denominated, so the full entered amount goes into the pool.
		const expectedRaw = asSwap?.expectedOutput;
		if (expectedRaw && expectedRaw !== '0') {
			const expected = Number(expectedRaw);
			const grossIn = new CoinAmount(effectiveFromAmount, fromCoin).amount;
			if (grossIn > 0 && Number.isFinite(expected)) {
				const ratePerUnitSmallestOut = (expected * 10 ** fromCoin.decimalPlaces) / grossIn;
				fromInTo = new CoinAmount(Math.round(ratePerUnitSmallestOut), toCoin, true);
				return;
			}
		}

		new CoinAmount(1, txState.from.coin)
			.convertTo(txState.to.coin, Network.lightning)
			.then((amt) => {
				fromInTo = amt;
			});
	});
	let isInstructions = $derived(
		auth.value?.provider === 'reown' && txState.from?.network.value === Network.hiveMainnet.value
	);
	$effect(() => {
		netSwapFromAmountCa.convertTo(Coin.usd, Network.lightning).then((amt) => {
			inUsd = amt;
		});
	});
	$effect(() => {
		txState.fee?.convertTo(Coin.usd, Network.lightning).then((amount) => {
			feeInUsd = amount;
		});
	});

	let grossInUsd = $state<CoinAmount<Coin>>();
	$effect(() => {
		new CoinAmount(effectiveFromAmount, fromCoin)
			.convertTo(Coin.usd, Network.lightning)
			.then((amt) => {
				grossInUsd = amt;
			});
	});
	const alteraFeeApplies = $derived(effectiveAlteraFeeBps > 0 && swapPaysAlteraFee());
	const alteraFeeAmount = $derived.by(() => {
		if (!alteraFeeApplies) return undefined;
		const out = convertedToAmount ?? new CoinAmount(effectiveToAmount, toCoin);
		const feeSmallest = Math.floor((out.amount * effectiveAlteraFeeBps) / 10000);
		if (feeSmallest <= 0) return undefined;
		return new CoinAmount(feeSmallest, toCoin, true);
	});
	let alteraFeeInUsd = $state<CoinAmount<Coin>>();
	$effect(() => {
		if (!alteraFeeAmount) {
			alteraFeeInUsd = undefined;
			return;
		}
		alteraFeeAmount.convertTo(Coin.usd, Network.lightning).then((amt) => {
			alteraFeeInUsd = amt;
		});
	});

	// USD equivalent of the pool fee(s). One-hop: convert the single
	// output-asset total. Two-hop: convert each hop's total in its own
	// asset, then sum — both amounts are what the user effectively pays.
	let swapFeeInUsd = $state<CoinAmount<Coin>>();
	$effect(() => {
		const totalFeeRaw = asSwap?.swapTotalFee;
		const hop1 = asSwap?.swapHop1Fee;
		if (!totalFeeRaw || !txState.to) {
			swapFeeInUsd = undefined;
			return;
		}
		const hop2Amt = new CoinAmount(Number(totalFeeRaw), toCoin, true);
		const hop1Coin = hop1
			? hop1.asset === Coin.hbd.value
				? Coin.hbd
				: hop1.asset === Coin.hive.value
					? Coin.hive
					: hop1.asset === Coin.btc.value
						? Coin.btc
						: null
			: null;
		const hop1Amt = hop1 && hop1Coin ? new CoinAmount(Number(hop1.totalFee), hop1Coin, true) : null;

		Promise.all([
			hop2Amt.convertTo(Coin.usd, Network.lightning),
			hop1Amt ? hop1Amt.convertTo(Coin.usd, Network.lightning) : Promise.resolve(null)
		]).then(([hop2Usd, hop1Usd]) => {
			swapFeeInUsd = hop1Usd ? hop2Usd.add(hop1Usd) : hop2Usd;
		});
	});
	// USD equivalent of the expected output amount.
	let outputInUsd = $state<CoinAmount<Coin>>();
	$effect(() => {
		const amt = convertedToAmount;
		if (!amt) {
			outputInUsd = undefined;
			return;
		}
		const netToSmallest = computeNetToAmountSmallest({
			rawToAmount: amt.amount,
			alteraFeeAmount: alteraFeeAmount?.amount,
			gatewayFeeAmount: txState.fee?.amount,
			isLightningWithdraw,
			gatewayFeeCoinMatchesToCoin: txState.fee?.coin.value === toCoin.value
		});
		// What arrives on Ethereum, when the payout goes there (FX-1).
		const a = evmArrival(netToSmallest);
		const arrives = evmWithdraw
			? (evmWithdraw.arrives ?? netToSmallest)
			: a
				? (a.arrives ?? a.sent)
				: netToSmallest;
		new CoinAmount(arrives, toCoin, true).convertTo(Coin.usd, Network.lightning).then((usd) => {
			outputInUsd = usd;
		});
	});

	// USD equivalent of the min-amount-out (after OsaSwap fee deduction if applicable).
	let minAmountInUsd = $state<CoinAmount<Coin>>();
	$effect(() => {
		const minRaw = asSwap?.minAmountOut;
		if (!minRaw || !txState.to) {
			minAmountInUsd = undefined;
			return;
		}
		// The contract's rounding (applyAlteraFee): the fee is floored, so this is
		// the very minimum the transaction carries.
		const minNet = alteraFeeApplies ? applyAlteraFee(Number(minRaw)) : Number(minRaw);
		const a = evmArrival(minNet);
		new CoinAmount(a ? (a.arrives ?? a.sent) : minNet, toCoin, true)
			.convertTo(Coin.usd, Network.lightning)
			.then((usd) => {
				minAmountInUsd = usd;
			});
	});

	// Whether this is a two-hop swap (determines fee label %).
	const isTwoHopSwap = $derived(!!asSwap?.swapHop1Fee);
	// Overcharge safety guard: warn + block the swap when the modelled fee is
	// abnormally high (contract pendulum CLP fee can spike — fixed upstream).
	// Mirrors the hard stop in sendUtils.send().
	const feeGuardTripped = $derived(swapFeeExceedsGuard(asSwap?.swapFeeBps));

	let today = moment().format('MMM D, YYYY');

	const senderAddress = $derived(
		auth.value ? (getUsernameFromAuth(auth) ?? auth.value.address ?? '') : ''
	);
	const receiverAddress = $derived(txState.toUsername ?? '');

	/**
	 * A payout kept on Magi that credits an account OTHER than the signer's.
	 *
	 * Final the moment it lands, with no chain address to recognise it by, and
	 * the card now opens this field on the signer's own account — so anything
	 * else in it was typed or pasted, and Review is the last place to say so.
	 * Every form the router accepts is compared, Bitcoin address, EVM address
	 * and Hive name alike (`otherMagiPayee`).
	 */
	const payeeIsSomeoneElse = $derived(
		otherMagiPayee({
			settlesOnMagi: txState.to?.network.value === Network.magi.value,
			recipient: receiverAddress,
			ownDid: auth.value?.did,
			testnet: isVscTestnet()
		})
	);
	/** Spelled out in full, never shortened: the point of the warning is that
	 *  it can be compared against the wallet the reader meant to pay, and
	 *  `bc1qm88…v9hlk` hides exactly the characters a mistake lives in. */
	const payeeShown = $derived(
		payeeIsSomeoneElse ? (getUsernameFromDid(payeeIsSomeoneElse) ?? payeeIsSomeoneElse) : ''
	);

	const isBtcSwap = $derived(fromCoin.value === Coin.btc.value || toCoin.value === Coin.btc.value);
	// Settlement-time copy: the slowest network among those involved in the TX.
	// `rail` (when set) carries the explicit intermediary; for BTC swaps the
	// btcMainnet floor preserves the legacy ~10 min override even on
	// magi-internal sats↔hbd swaps where the chosen networks would otherwise
	// suggest "Instant".
	// An ETH/USDC withdrawal to Ethereum adds Ethereum's own time (the rail is
	// Magi, which alone reads "Instant").
	// A swap paid from Bitcoin first waits for its deposit to be credited
	// (about 6 blocks, swapSettlementLabel), not one block.
	const settlementTime = $derived(
		swapSettlementLabel({
			rail: txState.rail,
			from: txState.from?.network,
			to: txState.to?.network,
			btcInvolved: isBtcSwap
		})
	);

	/**
	 * FX-1: a swap paid out on Ethereum. The router sends the output less the
	 * bridge's proving fee and the bridge takes the gas out of what it sends,
	 * so the "To" and "Min amount received" rows are what ARRIVES. The gas is
	 * the figure the card priced (txState.evmPayoutGas); without it the rows
	 * say "less Ethereum gas" rather than promise a number.
	 */
	const evmPayoutReview = $derived.by(() => {
		const to = txState.to;
		if (!asSwap || !to || to.network.value !== Network.ethMainnet.value) return null;
		const isUsdc = to.coin.value === Coin.usdc.value;
		if (!isUsdc && to.coin.value !== Coin.eth.value) return null;
		const gas: EvmPayoutGas =
			asSwap.evmPayoutGas != null
				? { status: 'priced', fee: asSwap.evmPayoutGas }
				: { status: 'unknown' };
		return { proofFee: isUsdc ? $evmProofFee.usdc : $evmProofFee.eth, gas };
	});
	/** `raw` (smallest units) as it arrives on Ethereum: the amount, or null
	 *  with `sent` when the gas is not priced. */
	function evmArrival(raw: number) {
		if (!evmPayoutReview) return null;
		return payoutArrival(raw, evmPayoutReview.proofFee, evmPayoutReview.gas);
	}

	// The guard's own wording for the rule in force: under the parity rule the
	// fee IS the trade's price impact, and "abnormally high, above the usual
	// ~0.1%" would be false (FX-9).
	const feeGuardHint = $derived(
		slipFeeRuleInForce() === 'off'
			? 'The pool would charge far above the usual ~0.1% on this trade. OsaSwap stops the swap rather than letting it through at that price.'
			: "Under the network's slip-fee rule a trade pays its own price impact as its fee, so this says the trade is large against the pool, not that anything is broken. OsaSwap stops a swap above 10%."
	);

	/** A swap is drawn as the owner's redesign (17.12); a deposit, withdrawal
	 *  or send through this stage keeps the table. */
	const isSwapReview = $derived(txState.kind === 'swap');

	/** What the router pays out, in the output's smallest units, before any
	 *  chain fee: the "To" amount both layouts show. */
	const netToAmount = $derived(
		computeNetToAmountSmallest({
			rawToAmount: (convertedToAmount ?? new CoinAmount(effectiveToAmount, toCoin)).amount,
			alteraFeeAmount: alteraFeeAmount?.amount,
			gatewayFeeAmount: txState.fee?.amount,
			isLightningWithdraw,
			gatewayFeeCoinMatchesToCoin: txState.fee?.coin.value === toCoin.value
		})
	);

	/** The fee row's name in the redesign: the table puts the swap fee's own
	 *  label inside its "Fee" cell, the redesign makes it the row's label. */
	const feeRowLabel = $derived.by(() => {
		if (asSwap?.swapTotalFee && txState.to) {
			const pct = swapFeeLabelPct(asSwap.swapFeeBps);
			return pct ? `Swap fee (${pct})` : `Protocol fee (${isTwoHopSwap ? '0.16%' : '0.08%'})`;
		}
		if (isLightningWithdraw) return 'V4V Fee';
		if (evmWithdraw) return 'Bridge fees (proving + Ethereum gas)';
		return 'Fee';
	});

	/**
	 * The amount in the redesign's large "To" line: what the To row says,
	 * with at most 8 decimals, as the card's Buy amount (an ETH amount has 18
	 * and ran off a phone). Floored, so it never shows more than arrives. The
	 * row's "less Ethereum gas" goes on the line under it (`note`); the rows
	 * below keep every decimal.
	 */
	function bigAmount(units: number, coin: Coin = toCoin): string {
		const d = coin.decimalPlaces;
		const shown = Math.min(d, 8);
		const n = Math.floor(Math.max(0, units) / 10 ** (d - shown)) / 10 ** shown;
		const formatter = new Intl.NumberFormat(numberFormatLanguage, {
			useGrouping: true,
			minimumFractionDigits: shown,
			maximumFractionDigits: shown
		});
		const unit =
			coin.value === Coin.hive.value
				? getHiveAssetName()
				: coin.value === Coin.hbd.value
					? getHbdAssetName()
					: coin.unit;
		return `${formatter.format(n)} ${unit}`;
	}
	/** The large "From" line, capped the same way. */
	const fromBig = $derived.by(() => {
		if (evmWithdrawText && !evmWithdraw?.deductFee) return evmWithdrawText.debit;
		if (btcFeeOnTop && btcFeeEstimate) {
			const sats = total.amount;
			const low = bigAmount(sats + btcFeeEstimate.minSats);
			const high = bigAmount(sats + btcFeeEstimate.maxSats);
			return `~${low.slice(0, low.lastIndexOf(' '))} - ${high}`;
		}
		return bigAmount(total.amount, fromCoin);
	});
	const toBig = $derived.by<{ text: string; note: string | null } | null>(() => {
		if (!txState.to) return null;
		if (btcFeeOnTop) return { text: bigAmount(netToAmount), note: null };
		if (btcFeeEstimate) {
			const low = bigAmount(Math.max(0, netToAmount - btcFeeEstimate.maxSats));
			const high = bigAmount(Math.max(0, netToAmount - btcFeeEstimate.minSats));
			return { text: `~${low.slice(0, low.lastIndexOf(' '))} - ${high}`, note: null };
		}
		if (evmWithdrawText) return { text: evmWithdrawText.arrives, note: null };
		const a = evmArrival(netToAmount);
		if (a) {
			return a.arrives != null
				? { text: `about ${bigAmount(a.arrives)}`, note: null }
				: { text: bigAmount(a.sent), note: 'Less Ethereum gas' };
		}
		return { text: bigAmount(netToAmount), note: null };
	});

	/** The output's name as the card shows it. */
	const toUnit = $derived(
		toCoin.value === Coin.hive.value
			? getHiveAssetName()
			: toCoin.value === Coin.hbd.value
				? getHbdAssetName()
				: toCoin.label
	);
	/** `raw` less the BTC miner fee range, in dollars ("$7.56 - $7.64"), as
	 *  the card's "Arrives on Bitcoin": the swap's output in dollars was the
	 *  value before the fee. Null without a fee estimate or a price. */
	function btcUsdRange(raw: number): string | null {
		if (!btcFeeEstimate || toUsdPerUnit <= 0) return null;
		const usd = (sats: number) => formatUsd((Math.max(0, sats) / 1e8) * toUsdPerUnit);
		const lo = usd(raw - btcFeeEstimate.maxSats);
		const hi = usd(raw - btcFeeEstimate.minSats);
		return lo === hi ? lo : `${lo} - ${hi}`;
	}
	/** USD per whole output coin, from the price feed the card reads. */
	let toUsdPerUnit = $state(0);
	$effect(() => {
		const coin = toCoin;
		let live = true;
		usdPerUnit(coin)
			.then((usd) => {
				if (live) toUsdPerUnit = usd;
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	});
	/**
	 * The swap's fee rows, the card's own (owner 17.12; swapFeeRows): protocol,
	 * slip, OsaSwap and network fee as amounts, and their total. Null when the
	 * card did not hand over its pool fees (`swapFees`): the dashboard's older
	 * swap card does not, and keeps its rows.
	 */
	const reviewFeeRows = $derived.by(() => {
		const fees = asSwap?.swapFees;
		const out = asSwap?.expectedOutput;
		if (!isSwapReview || !fees || !out || !txState.to) return null;
		let network: PayoutNetworkFee | null = null;
		if (evmPayoutReview) {
			const g = evmPayoutReview.gas;
			network = {
				kind: 'eth',
				proof: evmPayoutReview.proofFee,
				gas: g.status === 'priced' ? g.fee : null,
				limit: asSwap?.payoutFeeLimit?.units
			};
		} else if (isToBtcMainnet) {
			const limit = asSwap?.payoutFeeLimit?.units;
			network = btcFeeEstimate
				? { kind: 'btc', low: btcFeeEstimate.minSats, high: btcFeeEstimate.maxSats, limit }
				: { kind: 'btc-pending', limit };
		}
		return swapFeeRows({
			protocol: BigInt(fees.protocol),
			slip: BigInt(fees.slip),
			poolOutput: BigInt(out),
			alteraFeeBps: alteraFeeApplies ? effectiveAlteraFeeBps : 0,
			network,
			decimals: toCoin.decimalPlaces,
			unit: toUnit,
			usdPerUnit: toUsdPerUnit
		});
	});

	/** The most the payout's chain may take, signed with it as max_fee. The fee
	 *  rows above say it themselves; this is for the reviews without them: the
	 *  dashboard's swap card, and withdrawals and transfers out. */
	const feeLimitNote = $derived.by(() => {
		if (reviewFeeRows || !txState.to) return null;
		const chain = isToBtcMainnet ? 'Bitcoin fee' : 'Ethereum gas';
		const units = asSwap
			? asSwap.payoutFeeLimit?.units
			: evmWithdraw
				? evmWithdraw.maxFee
					? evmWithdraw.heldMax
					: null
				: isToBtcMainnet && 'maxFee' in txState
					? txState.maxFee
					: null;
		if (!units) return null;
		const most = prettyWithDisplayUnit(new CoinAmount(units, toCoin, true));
		return isSwapReview
			? `The ${chain} can be at most ${most}. Above that the swap does not go through and your coins come back to you.`
			: `The ${chain} can be at most ${most}. Above that this does not go through and the amount stays on Magi.`;
	});

	/**
	 * Shrinks a one-line amount until all of it shows, as the swap card does:
	 * an ETH amount carries 18 decimals and a BTC payout is a range. Re-fits
	 * when the text changes and when the row's width does.
	 */
	function fitText(node: HTMLElement) {
		const fit = () => {
			node.style.fontSize = '';
			let size = parseFloat(getComputedStyle(node).fontSize) || 28;
			while (node.scrollWidth > node.clientWidth + 1 && size > 14) {
				size -= 1;
				node.style.fontSize = `${size}px`;
			}
		};
		fit();
		const mo = new MutationObserver(fit);
		mo.observe(node, { childList: true, characterData: true, subtree: true });
		const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
		if (node.parentElement) ro?.observe(node.parentElement);
		return {
			destroy() {
				mo.disconnect();
				ro?.disconnect();
			}
		};
	}
</script>

{#snippet fromValue()}
	{#if evmWithdrawText && !evmWithdraw?.deductFee}
		{evmWithdrawText.debit}
	{:else if btcFeeOnTop && btcFeeEstimate}
		~{prettyRangeWithDisplayUnit(
			new CoinAmount(total.amount + btcFeeEstimate.minSats, fromCoin, true),
			new CoinAmount(total.amount + btcFeeEstimate.maxSats, fromCoin, true)
		)}
	{:else}
		{prettyWithDisplayUnit(total)}
	{/if}
{/snippet}

{#snippet feeValue(compact: boolean)}
	{#if asSwap?.swapTotalFee && txState.to}
		<div class="swap-fee-detail">
			{#if !compact}
				<span class="fee-protocol-label">
					<!-- The rate the amount beside it was charged at, as the
				     card says it (FX-3): the slip fee, not the 0.08% tier. -->
					{#if swapFeeLabelPct(asSwap.swapFeeBps)}
						Swap fee ({swapFeeLabelPct(asSwap.swapFeeBps)})
					{:else}
						Protocol fee ({isTwoHopSwap ? '0.16%' : '0.08%'})
					{/if}
				</span>
			{/if}
			<span class="fee-amounts-line">
				{#if swapFeeInUsd && swapFeeInUsd.toNumber() > 0}
					{@render usdOf(swapFeeInUsd, 14)}
				{:else}
					-
				{/if}
			</span>
		</div>
	{:else if evmWithdrawText}
		{evmWithdrawText.proof} + {evmWithdrawText.gas}
	{:else if txState.rail?.value === Network.magi.value}
		No fee
	{:else if !txState.fee || !feeInUsd}
		<div class="fee-loading"><WaveLoading /></div>
	{:else}
		{prettyWithDisplayUnit(txState.fee)}
		{@render usdOf(feeInUsd, 16)}
	{/if}
{/snippet}

{#snippet btcNetworkFeeValue(btcFee: NonNullable<typeof btcFeeEstimate>)}
	~{new CoinAmount(btcFee.minSats, Coin.btc, true)} - {new CoinAmount(
		btcFee.maxSats,
		Coin.btc,
		true
	)}
{/snippet}

{#snippet bridgeFeeValue(p: NonNullable<typeof evmPayoutReview>)}
	{#if p.gas.status === 'priced'}
		{prettyWithDisplayUnit(new CoinAmount(p.proofFee + p.gas.fee, toCoin, true))}
	{:else}
		{prettyWithDisplayUnit(new CoinAmount(p.proofFee, toCoin, true))} + gas
	{/if}
{/snippet}

{#snippet alteraFeeValue()}
	{#if alteraFeeAmount}
		{prettyWithDisplayUnit(alteraFeeAmount)}
		{@render usdOf(alteraFeeInUsd, 16)}
	{:else}
		Free
	{/if}
{/snippet}

<!-- A dollar figure: none when there is no price (an ETH quote read "0.02 ETH
     ≈ $0.00" with the price feed down), "< $0.01" under a cent, as the fee rows
     say it (owner 17.12). -->
{#snippet usdOf(ca: CoinAmount<Coin> | undefined, size: number)}
	{#if ca && ca.toNumber() > 0}
		{#if ca.toNumber() < 0.01}
			&lt; $0.01
		{:else}
			<EqualApproximately {size} />
			{formatUsd(ca.toNumber())}
		{/if}
	{/if}
{/snippet}

{#snippet toValue()}
	{#if btcFeeOnTop}
		{prettyWithDisplayUnit(new CoinAmount(netToAmount, toCoin, true))}
	{:else if btcFeeEstimate}
		~{prettyRangeWithDisplayUnit(
			new CoinAmount(Math.max(0, netToAmount - btcFeeEstimate.maxSats), toCoin, true),
			new CoinAmount(Math.max(0, netToAmount - btcFeeEstimate.minSats), toCoin, true)
		)}
	{:else if evmWithdrawText}
		{evmWithdrawText.arrives}
		{@render usdOf(outputInUsd, 16)}
	{:else if evmArrival(netToAmount)}
		{@const a = evmArrival(netToAmount)!}
		{#if a.arrives != null}
			about {prettyWithDisplayUnit(new CoinAmount(a.arrives, toCoin, true))}
		{:else}
			{prettyWithDisplayUnit(new CoinAmount(a.sent, toCoin, true))} less Ethereum gas
		{/if}
		{@render usdOf(outputInUsd, 16)}
	{:else}
		{prettyWithDisplayUnit(new CoinAmount(netToAmount, toCoin, true))}
		{@render usdOf(outputInUsd, 16)}
	{/if}
{/snippet}

{#snippet minValue()}
	{#if asSwap}
		{#if asSwap.swapCalcPending}
			<div class="fee-loading"><WaveLoading size={16} /></div>
		{:else if asSwap.minAmountOut && txState.to}
			{@const minRaw = alteraFeeApplies
				? applyAlteraFee(Number(asSwap.minAmountOut))
				: Number(asSwap.minAmountOut)}
			{#if btcFeeEstimate}
				~{prettyRangeWithDisplayUnit(
					new CoinAmount(Math.max(0, minRaw - btcFeeEstimate.maxSats), toCoin, true),
					new CoinAmount(Math.max(0, minRaw - btcFeeEstimate.minSats), toCoin, true)
				)}
				{#if btcUsdRange(minRaw)}
					<EqualApproximately size={16} />
					{btcUsdRange(minRaw)}
				{/if}
			{:else if evmArrival(minRaw)}
				{@const a = evmArrival(minRaw)!}
				{#if a.arrives != null}
					{prettyWithDisplayUnit(new CoinAmount(a.arrives, toCoin, true))}
				{:else}
					{prettyWithDisplayUnit(new CoinAmount(a.sent, toCoin, true))} less Ethereum gas
				{/if}
				{@render usdOf(minAmountInUsd, 16)}
			{:else}
				{prettyWithDisplayUnit(new CoinAmount(minRaw, toCoin, true))}
				{@render usdOf(minAmountInUsd, 16)}
			{/if}
		{:else}
			-
		{/if}
	{/if}
{/snippet}

{#snippet tableLayout()}
	<div class="stacked-cards">
		<div class="line-positioner">
			<Card>
				<svg class="dashed-line">
					<line
						x1="1px"
						x2="1px"
						y1="15%"
						y2="85%"
						stroke="var(--dash-card-border)"
						stroke-width="2"
						stroke-dasharray="5,5"
					/>
				</svg>
				<table>
					<tbody>
						{#if txState.from}
							<tr>
								<td class="icon">
									<CoinNetworkIcon coin={fromCoin} network={txState.from.network} size={32} />
								</td>
								<td class="sm-caption label"
									>From {fromCoinDisplayLabel} on {txState.from.network.label}{senderAddress
										? ` (${senderAddress})`
										: ''}</td
								>
								<td class="content">{@render fromValue()}</td>
							</tr>
						{/if}
						<tr>
							<td class="icon"><Dot size="32" /></td>
							<td class="sm-caption label">Amount</td>
							<td class="content">
								{prettyWithDisplayUnit(netSwapFromAmountCa)}
								<EqualApproximately size={16} />
								{formatUsd(inUsd?.toNumber())}
							</td>
						</tr>
						<tr>
							<td class="icon"><Dot size="32" /></td>
							<td class="sm-caption label"
								>{isLightningWithdraw
									? 'V4V Fee'
									: evmWithdraw
										? 'Bridge fees (proving + Ethereum gas)'
										: 'Fee'}</td
							>
							<td class="content">
								{@render feeValue(false)}
							</td>
						</tr>
						<!-- The OsaSwap fee is one row, "OsaSwap Fee (0.25%)" with its amount,
						     below. A second "Exchange Fee (OsaSwap) 0.25%" row said the same
						     thing without the amount. -->
						{#if txState.to}
							{#if isToBtcMainnet && btcFeeEstimate}
								<tr>
									<td class="icon"><Dot size="32" /></td>
									<td class="sm-caption label">BTC Network Fee</td>
									<td class="content">
										{@render btcNetworkFeeValue(btcFeeEstimate)}
									</td>
								</tr>
							{/if}
							{#if evmPayoutReview}
								{@const p = evmPayoutReview}
								<tr>
									<td class="icon"><Dot size="32" /></td>
									<td class="sm-caption label">Bridge fees (proving + Ethereum gas)</td>
									<td class="content">
										{@render bridgeFeeValue(p)}
									</td>
								</tr>
							{/if}
							{#if evmWithdrawText}
								<tr>
									<td class="icon"><Dot size="32" /></td>
									<td class="sm-caption label">Gas not burned, back on Magi later</td>
									<td class="content">{evmWithdrawText.back}</td>
								</tr>
							{/if}
							{#if exchangeFeePct !== null}
								<tr>
									<td class="icon"><Dot size="32" /></td>
									<td class="sm-caption label">OsaSwap Fee ({alteraFeeLabelPct}%)</td>
									<td class="content">
										{@render alteraFeeValue()}
									</td>
								</tr>
							{/if}
							<tr>
								<td class="icon">
									<CoinNetworkIcon coin={toCoin} network={txState.to.network} size={32} />
								</td>
								<td class="sm-caption label"
									>To {toCoinDisplayLabel} on {txState.to.network.label}{receiverAddress
										? ` (${receiverAddress})`
										: ''}</td
								>
								<td class="content">
									{@render toValue()}
								</td>
							</tr>
							{#if asSwap?.slippageBps != null}
								<tr>
									<td class="icon"><Dot size="32" /></td>
									<td class="sm-caption label">Min amount received</td>
									<td class="content">
										{@render minValue()}
									</td>
								</tr>
							{/if}
						{/if}
					</tbody>
				</table>
			</Card>
		</div>
		<Card>
			<ul>
				<li class="side-by-side time">
					<span class="sm-caption label">Settlement Time</span>
					<span class="content">{settlementTime}</span>
				</li>
				<li class="side-by-side date">
					<span class="sm-caption label">Initiated On</span>
					<span class="content">{today}</span>
				</li>
			</ul>
		</Card>
	</div>
{/snippet}

{#snippet swapLayout()}
	<!-- The owner's swap redesign (17.12): what leaves and what arrives in
	     large type, then one row per detail. Every row the table shows for a
	     swap is here, drawn by the same value snippet. -->
	{#if txState.from}
		<div class="leg">
			<div class="leg-text">
				<span class="leg-amount" use:fitText>{fromBig}</span>
				<span class="leg-sub">
					{#if inUsd && inUsd.toNumber() >= 0.01 && total.amount === netSwapFromAmountCa.amount}
						≈ {formatUsd(inUsd.toNumber())} on {txState.from.network.label}
					{:else if inUsd && inUsd.toNumber() > 0 && total.amount === netSwapFromAmountCa.amount}
						&lt; $0.01 on {txState.from.network.label}
					{:else}
						On {txState.from.network.label}
					{/if}
				</span>
			</div>
			<CoinNetworkIcon coin={fromCoin} network={txState.from.network} size={40} />
		</div>
	{/if}
	{#if txState.to}
		<div class="leg">
			<div class="leg-text">
				<span class="leg-amount" use:fitText>{toBig?.text}</span>
				<span class="leg-sub">
					{#if toBig?.note}{toBig.note} ·{/if}
					{#if btcFeeEstimate && btcUsdRange(netToAmount)}
						≈ {btcUsdRange(netToAmount)} on {txState.to.network.label}
					{:else if outputInUsd && outputInUsd.toNumber() >= 0.01}
						≈ {formatUsd(outputInUsd.toNumber())} on {txState.to.network.label}
					{:else if outputInUsd && outputInUsd.toNumber() > 0}
						&lt; $0.01 on {txState.to.network.label}
					{:else}
						On {txState.to.network.label}
					{/if}
				</span>
			</div>
			<CoinNetworkIcon coin={toCoin} network={txState.to.network} size={40} />
		</div>
	{/if}
	<div class="rows">
		{#if senderAddress}
			<div class="row">
				<span class="row-label">From</span>
				<span class="row-value address">{senderAddress}</span>
			</div>
		{/if}
		{#if receiverAddress}
			<div class="row">
				<span class="row-label">To</span>
				<span class="row-value address">{receiverAddress}</span>
			</div>
		{/if}
		{#if total.amount !== netSwapFromAmountCa.amount}
			<div class="row">
				<span class="row-label">Amount</span>
				<span class="row-value">
					{prettyWithDisplayUnit(netSwapFromAmountCa)}
					{@render usdOf(inUsd, 14)}
				</span>
			</div>
		{/if}
		{#if depositFeeSplit.fee > 0}
			<!-- DEPOSIT-PROOFFEE-1: taken out of the payment before the swap runs,
			     so it is stated before the output rows it explains. In the INPUT
			     asset, unlike every fee row below it. -->
			<div class="row">
				<span class="row-label">Bridge proving fee</span>
				<span class="row-value">{new CoinAmount(depositFeeSplit.fee, fromCoin, true)}</span>
			</div>
			<div class="row">
				<span class="row-label">Swapped</span>
				<span class="row-value">{new CoinAmount(depositFeeSplit.net, fromCoin, true)}</span>
			</div>
		{/if}
		{#if reviewFeeRows}
			{#each reviewFeeRows as row (row.key)}
				<div class={['row', { total: row.key === 'total' }]}>
					<span class="row-label">{row.label}</span>
					<span class="row-value">
						{row.value}
						{#if row.usd}
							<!-- "≈ $0.07 - $0.15" moves to a new line whole on a phone,
							     never the sign alone. -->
							<span class="usd-part">
								{#if !row.usd.startsWith('<')}<EqualApproximately size={12} />{/if}
								{row.usd}
							</span>
						{/if}
					</span>
				</div>
				{#if row.limit}
					<p class="row-note">
						The network fee can be {row.limit}. Above that the swap does not go through and your
						coins come back to you.
					</p>
				{/if}
			{/each}
		{:else}
			<div class="row">
				<span class="row-label">{feeRowLabel}</span>
				<span class="row-value">{@render feeValue(true)}</span>
			</div>
		{/if}
		{#if txState.to}
			{#if !reviewFeeRows && isToBtcMainnet && btcFeeEstimate}
				<div class="row">
					<span class="row-label">BTC Network Fee</span>
					<span class="row-value">{@render btcNetworkFeeValue(btcFeeEstimate)}</span>
				</div>
			{/if}
			{#if !reviewFeeRows && evmPayoutReview}
				<div class="row">
					<span class="row-label">Bridge fees (proving + Ethereum gas)</span>
					<span class="row-value">{@render bridgeFeeValue(evmPayoutReview)}</span>
				</div>
			{/if}
			{#if feeLimitNote}
				<p class="row-note">{feeLimitNote}</p>
			{/if}
			{#if evmWithdrawText}
				<div class="row">
					<span class="row-label">Gas not burned, back on Magi later</span>
					<span class="row-value">{evmWithdrawText.back}</span>
				</div>
			{/if}
			{#if !reviewFeeRows && exchangeFeePct !== null}
				<div class="row">
					<span class="row-label">OsaSwap Fee ({alteraFeeLabelPct}%)</span>
					<span class="row-value">{@render alteraFeeValue()}</span>
				</div>
			{/if}
			{#if asSwap?.slippageBps != null}
				<div class="row">
					<span class="row-label">Min amount received</span>
					<span class="row-value">{@render minValue()}</span>
				</div>
			{/if}
		{/if}
		<div class="row">
			<span class="row-label">Settlement Time</span>
			<span class="row-value">{settlementTime}</span>
		</div>
		<div class="row">
			<span class="row-label">Initiated On</span>
			<span class="row-value">{today}</span>
		</div>
	</div>
{/snippet}

{#snippet reviewContent()}
	<div class="review-body" class:swap-layout={isSwapReview}>
		{#if isSwapReview}
			{@render swapLayout()}
		{:else}
			{@render tableLayout()}
			{#if feeLimitNote}
				<p class="dest-hint sm-caption">{feeLimitNote}</p>
			{/if}
		{/if}

		<TxStatus
			{status}
			{waiting}
			abort={() => abort?.()}
			showHiveWarning={auth.value?.provider === 'aioha'}
		/>

		{#if payeeIsSomeoneElse}
			<div class="other-payee-warning">
				<Notice
					tone="error"
					title="This pays a different account."
					hint="A swap kept on Magi is a credit on the Magi ledger: it lands the moment it runs and cannot be reversed, and there is no Bitcoin or Ethereum transaction to follow. The field opens on your own account, so anything else in it was typed or pasted — check it character by character against the wallet you meant to pay."
				>
					{payeeShown} receives the {toCoin.label} on Magi, not you. Go back and clear the recipient field
					to pay your own account.
				</Notice>
			</div>
		{/if}

		{#if feeGuardTripped}
			<div class="fee-guard-warning">
				<Notice tone="error" title="Swap blocked to protect you." hint={feeGuardHint}>
					{swapFeeGuardReason(asSwap?.swapFeeBps)}
				</Notice>
			</div>
		{/if}

		<div class="eth-guidance">
			{#if payWithEthWallet && !ethSwapBlocked}
				<p class="dest-hint sm-caption">
					If the price moves past your minimum before the swap runs, the {fromCoin.label} is sent back
					to your wallet on Ethereum, less network fees.
				</p>
				<!-- The wait, and what this wallet is already waiting on. Above the
				     wallet-picking rows, so it is read before anything is pressed. -->
				<EvmPendingDeposits
					pending={ethPending}
					asking={askingResend}
					oncancel={() => (askingResend = false)}
					onsendanyway={() => {
						askingResend = false;
						resendAllowed = true;
						void sendEthSwap();
					}}
				/>
				{#if !ethSentHash}
					<EvmDepositWait kind="swap" bind:acknowledged={ethAcknowledged} disabled={ethSending} />
				{/if}
			{/if}

			<!-- A login that cannot sign on Ethereum (a Hive one) pays with a wallet
	     installed in this browser. It signs this one transfer and nothing else:
	     the swap still settles to the account signed in here, and the wallet
	     does not become the login. -->
			{#if ethNeedsBrowserWallet && !ethSwapBlocked && !ethSentHash}
				<p class="dest-hint sm-caption">
					{#if browserWallets === null}
						Looking for the Ethereum wallets in this browser…
					{:else if walletRoute === 'phone'}
						A wallet on your phone signs the transfer on Ethereum, and the swap pays out to
						<b>{txState.toUsername || 'your account'}</b>. Press Swap and scan the code with it. It
						signs this transfer only - you stay signed in as you are, and Ethereum charges its own
						gas in ETH.
						{#if payWithUsdcWallet}
							USDC takes two signatures: first allow the deposit contract to take this USDC, then
							the swap.
						{/if}
					{:else if chosenWallet}
						<b>{chosenWallet.name}</b> signs the transfer on Ethereum, and the swap pays out to
						<b>{txState.toUsername || 'your account'}</b>. It signs this transfer only - you stay
						signed in as you are. Ethereum charges its own gas in ETH.
						{#if payWithUsdcWallet}
							USDC takes two signatures: first allow the deposit contract to take this USDC, then
							the swap.
						{/if}
					{/if}
				</p>
				<!-- One row, and the side says which machine signs: wallets in THIS
		     browser on the left, the phone on the right. The phone route is
		     always offered, both ways — a desktop with no extension needs it,
		     and someone whose ETH sits in a phone wallet wants it even with
		     MetaMask installed — so the right-hand slot is where that choice
		     lives and does not move when the left-hand one changes. -->
				{#if browserWallets !== null}
					{@const pickWallet = browserWallets.length > 1 && walletRoute === 'browser'}
					{@const routeChoice = !ethSentHash}
					{#if pickWallet || routeChoice}
						<div class="eth-wallet-picks">
							<div class="eth-wallet-choice">
								{#if pickWallet}
									{#each browserWallets as wallet (wallet.id)}
										<PillButton
											onclick={() => (chosenWalletId = wallet.id)}
											theme="secondary"
											styleType={chosenWallet?.id === wallet.id ? 'invert' : 'outline'}
											disabled={ethSending || !!ethSentHash}
										>
											{wallet.name}
										</PillButton>
									{/each}
								{/if}
								{#if routeChoice && walletRoute === 'phone' && browserWallets.length > 0}
									<PillButton
										theme="secondary"
										styleType="outline"
										disabled={ethSending}
										onclick={() => {
											walletRouteChoice = 'browser';
											void abandonPhoneWallet();
										}}
									>
										Use a wallet in this browser
									</PillButton>
								{/if}
							</div>
							{#if routeChoice && walletRoute === 'browser'}
								<div class="eth-wallet-route">
									<PillButton
										theme="secondary"
										styleType="outline"
										disabled={ethSending}
										onclick={() => (walletRouteChoice = 'phone')}
									>
										Sign with a phone wallet
									</PillButton>
								</div>
							{/if}
						</div>
					{/if}
				{/if}
				{#if phoneWaiting}
					<div class="phone-wallet-pair">
						{#if phoneUri}
							{#if phoneQrDataUrl}
								<img
									class="phone-qr"
									src={phoneQrDataUrl}
									alt="WalletConnect QR code"
									width="220"
									height="220"
								/>
								<p class="dest-hint sm-caption">
									Scan this with your phone wallet, approve the connection, then approve the
									transfer it shows you. Keep this tab open.
								</p>
							{:else}
								<p class="dest-hint sm-caption">
									The code could not be drawn here. Copy the connection link into your phone wallet
									instead - it does the same thing.
								</p>
							{/if}
							<!-- Always offered, not only when the image fails: pasting the
					     link is how anyone on one device, or with a wallet that has
					     no scanner, gets through. -->
							<BasicCopy value={phoneUri}>
								<span class="phone-uri">Copy connection link</span>
							</BasicCopy>
						{:else if phoneStage === 'approve'}
							<p class="dest-hint sm-caption">
								Connected to your phone wallet. Approve the transfer there - it will show the amount
								and the fee in ETH. Keep this tab open.
							</p>
						{:else if phoneStage === 'resuming'}
							<p class="dest-hint sm-caption">
								Your phone already approved a connection in this visit, so there is no new code to
								scan - approve the transfer on your phone. If it has forgotten this site, cancel and
								start again.
							</p>
						{:else}
							<p class="dest-hint sm-caption">Starting the wallet connection…</p>
						{/if}
						<!-- In every state: a wait on a phone can always go wrong on the
				     phone, and leaving no way out is how this screen trapped
				     someone whose code never arrived. -->
						<PillButton
							theme="secondary"
							styleType="outline"
							onclick={() => void abandonPhoneWallet()}
						>
							Cancel
						</PillButton>
					</div>
				{/if}
			{/if}
		</div>

		{#if ethSwapBlocked || btcSwapBlocked}
			<p class="fee-guard-warning">{ethSwapBlocked ?? btcSwapBlocked}</p>
		{/if}

		{#if ethSendError}
			<p class="fee-guard-warning">{ethSendError}</p>
		{/if}

		{#if ethSentHash}
			<p class="dest-hint sm-caption eth-sent">
				Sent on Ethereum. The bridge credits it and runs the swap once the transfer has its
				confirmations and a header proof.
			</p>
		{/if}

		{#if btcWalletNeedsQuote}
			<p class="fee-guard-warning">
				Prices have not loaded yet, so this swap would have no price protection. Wait a moment, then
				confirm.
			</p>
		{/if}

		{#if showBtcRefundField}
			<BtcRefundAddressField
				bind:value={btcRefundAddress}
				error={btcRefundCheck.ok ? null : btcRefundCheck.reason}
				testnet={isVscTestnet()}
			/>
		{/if}

		{#if popup && isSwapReview}
			<div class="swap-review-actions">
				<button type="button" class="review-back" onclick={() => previous?.()} disabled={waiting}>
					Back
				</button>
				<button
					type="button"
					class="review-cta"
					onclick={onConfirm}
					disabled={waiting ||
						feeGuardTripped ||
						btcWalletNeedsQuote ||
						!!btcSwapBlocked ||
						!btcRefundCheck.ok ||
						ethSending ||
						ethSwapNeedsAck ||
						!!ethSwapBlocked ||
						!!ethSentHash}
				>
					{waiting ? 'Waiting…' : confirmLabel}
				</button>
			</div>
		{:else if popup}
			<div class="popup-buttons">
				<PillButton
					onclick={() => previous?.()}
					theme="secondary"
					styleType="outline"
					disabled={waiting}
				>
					Back
				</PillButton>
				<PillButton
					onclick={onConfirm}
					theme="accent"
					styleType="invert"
					disabled={waiting ||
						feeGuardTripped ||
						btcWalletNeedsQuote ||
						!!btcSwapBlocked ||
						!btcRefundCheck.ok ||
						ethSending ||
						ethSwapNeedsAck ||
						!!ethSwapBlocked ||
						!!ethSentHash}
				>
					{waiting ? 'Waiting…' : confirmLabel}
				</PillButton>
			</div>
		{/if}
	</div>
{/snippet}

{#snippet btcDepositContent()}
	{#if txState.to}
		<BtcSwapDeposit
			fromAmount={txState.fromAmount ?? '0'}
			recipient={txState.toUsername}
			toCoin={txState.to.coin}
			toNetwork={txState.to.network}
			fallbackAddress={auth.value?.address}
			walletCanSend={btcWalletLogin}
			refundTo={btcRefundTo}
			minAmountOut={asSwap?.minAmountOut}
			payoutMaxFee={asSwap?.payoutFeeLimit?.maxFee}
			callerDid={auth.value?.did}
			onback={() => (btcDepositOpen = false)}
			ondone={() => goHome?.()}
		/>
	{/if}
{/snippet}

{#if popup}
	<Dialog bind:open={dialogOpen} bind:toggle={dialogToggle}>
		{#snippet title()}
			{#if btcDepositOpen}
				Send Bitcoin
			{:else if isSwapReview}
				<span class="review-kicker">You're swapping</span>
			{:else}
				{reviewTitle}
			{/if}
		{/snippet}
		{#snippet content()}
			{#if btcDepositOpen}
				{@render btcDepositContent()}
			{:else}
				{@render reviewContent()}
			{/if}
		{/snippet}
	</Dialog>
{:else if btcDepositOpen}
	<!-- Not only in the popup: onConfirm opens this step for a BTC-wallet swap
	     whether the stage is a popup or in-flow, and rendering the review here
	     regardless would leave Confirm doing nothing at all. -->
	{@render btcDepositContent()}
{:else}
	{@render reviewContent()}
{/if}

<style lang="scss">
	/* ── The swap review, as the owner's redesign (17.12) draws it ── */
	/* Only a swap gets the box; for the table it is not there at all. */
	.review-body {
		display: contents;
	}
	.review-body.swap-layout {
		display: flex;
		flex-direction: column;
		gap: 18px;
		/* The design's 420px, inside the dialog's own padding on a phone. */
		width: min(420px, calc(100vw - 3.5rem));
	}
	/* The notices and the wallet steps under it take its width and its gap. */
	.swap-layout > :not(.leg, .rows, .swap-review-actions) {
		max-width: 100%;
		margin-top: 0;
	}
	/* Beats the dialog's own colour for every span in it. */
	:global([data-part='title']) .review-kicker {
		font-size: 14px;
		font-weight: 400;
		color: var(--dash-text-secondary);
	}
	.leg {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	.leg-text {
		display: flex;
		flex-direction: column;
		gap: 2px;
		flex: 1;
		min-width: 0;
	}
	.swap-layout .leg-amount {
		font-size: 28px;
		font-weight: 500;
		line-height: 1.25;
		white-space: nowrap;
		overflow: hidden;
		color: var(--dash-text-primary);
		:global(.fee-loading) {
			height: 35px;
		}
	}
	.swap-layout .leg-sub {
		font-size: 13px;
		color: var(--dash-text-secondary);
	}
	.rows {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding-top: 16px;
		border-top: 1px solid var(--dash-card-border);
		font-size: 13px;
	}
	.row {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 12px;
	}
	.swap-layout .row-label {
		color: var(--dash-text-secondary);
		flex-shrink: 0;
		max-width: 55%;
	}
	.swap-layout .usd-part {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
	}
	/* The total closes the fee rows: a hairline over it, as a sum. */
	.swap-layout .row.total {
		padding-top: 10px;
		border-top: 1px solid var(--dash-card-border);
	}
	.swap-layout .row-value {
		display: inline-flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		align-items: center;
		gap: 4px;
		min-width: 0;
		text-align: right;
		color: var(--dash-text-primary);
		:global(span) {
			color: var(--dash-text-primary);
		}
		:global(.fee-amounts-line) {
			justify-content: flex-end;
		}
		/* The ≈ sign at the text's own height, so a row with one is no
		   taller than a row without. */
		:global(.lucide-equal-approximately) {
			width: 12px;
			height: 12px;
			min-width: 12px;
		}
	}
	.row {
		line-height: 18px;
	}
	/* Under the network fee: the limit signed with the swap. */
	.swap-layout .row-note {
		margin: -4px 0 0;
		font-size: 12px;
		line-height: 16px;
		color: var(--dash-text-secondary);
	}
	/* An address is one unbroken word: let it wrap anywhere. */
	.row-value.address {
		overflow-wrap: anywhere;
	}
	.swap-review-actions {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.review-back {
		height: 60px;
		padding: 0 20px;
		border-radius: 24px;
		border: 1px solid var(--dash-card-border);
		background: transparent;
		color: var(--dash-text-primary);
		font-size: 16px;
		font-weight: 600;
		cursor: pointer;
		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}
	/* The card's Review button: the accent gradient with a top highlight. */
	.review-cta {
		flex: 1;
		height: 60px;
		border-radius: 24px;
		border: 0;
		background: linear-gradient(135deg, #7b74ff, #6f6af8, #5b54e0);
		box-shadow:
			0 1px 0 rgba(255, 255, 255, 0.35) inset,
			0 8px 24px -8px rgba(111, 106, 248, 0.5);
		color: #ffffff;
		font-size: 19px;
		font-weight: 700;
		cursor: pointer;
		&:disabled {
			background: rgba(127, 127, 160, 0.16);
			box-shadow: none;
			color: var(--dash-text-secondary);
			cursor: not-allowed;
		}
	}

	/* Only the placement; the box itself is `ui/Notice`. */
	.fee-guard-warning,
	.other-payee-warning {
		margin: 0.75rem 0 0;
	}
	/* The wallet buttons are a choice, not the card's primary action: a row of
	   small pills rather than the full-width default each one has alone.

	   One row, two sides: this browser's wallets left, the phone right. They
	   wrap onto separate lines when the pills outgrow the card, and the phone
	   button keeps the right edge because `margin-left: auto` survives the
	   wrap. */
	.eth-wallet-picks {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		/* No top margin: .eth-guidance is a column with its own gap, and the
		   two stacked made the buttons drift away from the text they answer. */
		max-width: clamp(22rem, 88vw, 36rem);
	}
	.eth-wallet-choice {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		:global(button) {
			margin: 0;
			width: auto;
		}
	}
	/**
	 * Everything the Ethereum routes explain, held to the cards' own width.
	 *
	 * The dialog is sized to max-content, so its width is set by its widest
	 * unwrapped child — and these are prose. One sentence of guidance stretched
	 * Review to about 1180px on a desktop, with the cards floating in the
	 * middle of it. Bounding the text makes it wrap, and the dialog goes back
	 * to the width the cards ask for.
	 *
	 * The margin is the gap the text was missing: it sat directly against the
	 * card above it.
	 */
	.eth-guidance {
		display: flex;
		flex-direction: column;
		/* These are three separate things to know — what happens if the price
		   moves, which wallet signs, what the wallet will ask for — and the
		   global reset leaves <p> with no margin at all, so they ran together
		   into one block of small grey text. The gap is the paragraph break,
		   and it has to be bigger than the line spacing to read as one. */
		gap: 0.85rem;
		line-height: 1.5;
		margin-top: 1rem;
		max-width: clamp(22rem, 88vw, 36rem);
	}
	/* Sits outside .eth-guidance (other blocks render between them), so it
	   repeats the column's spacing rather than inheriting it. */
	.eth-sent {
		margin-top: 0.85rem;
		line-height: 1.5;
		max-width: clamp(22rem, 88vw, 36rem);
	}
	/* The other signing route: a button, not a link — it is an action. */
	.eth-wallet-route {
		margin-left: auto;
		:global(button) {
			margin: 0;
			width: auto;
		}
	}
	/* The pairing code. Centred and on its own band so it reads as a step to
	   complete rather than an illustration beside the text. */
	.phone-wallet-pair {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.5rem;
		padding: 0.75rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 12px;
		text-align: center;
	}
	/* The warnings are prose too, and stretch the dialog the same way. */
	.fee-guard-warning,
	.other-payee-warning {
		max-width: clamp(22rem, 88vw, 36rem);
	}
	.phone-wallet-pair :global(button) {
		margin: 0;
		width: auto;
	}
	.phone-uri {
		font-size: 0.85rem;
		color: var(--text-sub, inherit);
	}
	.phone-qr {
		/* The code has to survive a dark theme: scanners need the quiet zone
		   and the contrast the generator assumed, so it keeps its white. */
		background: #fff;
		padding: 0.5rem;
		border-radius: 8px;
		width: 220px;
		height: 220px;
	}
	.stacked-cards {
		display: flex;
		flex-direction: column;
		gap: 1.5rem;
		/* Ensure the dialog is wide enough on medium+ screens so values
		   don't wrap onto a second line. max-content dialog sizing means
		   this sets the effective minimum dialog width. */
		min-width: clamp(22rem, 88vw, 36rem);
	}
	.line-positioner {
		position: relative;
	}
	.dashed-line {
		position: absolute;
		height: 100%;
		width: 3px;
		translate: calc(3px + 1.5rem) 0;
		z-index: 0;
	}
	table,
	tbody,
	tr {
		width: calc(100% - 1rem);
	}
	tr {
		display: grid;
		grid-template-columns: auto 1fr; /* Two columns: 1fr for image, 1fr for text */
		grid-template-rows: auto auto; /* Two rows for the text */
		gap: 0.25rem 1rem;
		grid-template-areas:
			'area-icon area-label'
			'area-icon area-content';
		padding: 0.5rem;
	}
	td {
		display: flex;
		align-items: center;
	}
	.icon {
		grid-area: area-icon;
		// same as width of coinnetworkicon
		width: calc(32px + 0.5rem);
		justify-content: space-around;
		color: var(--mid);
		z-index: 1;
	}
	.label {
		grid-area: area-label;
	}
	.content {
		line-height: 1.2;
		flex-basis: 0;
		flex-grow: 1;
		grid-area: area-content;
		flex-wrap: wrap;
		gap: 0.25rem;
		:global(.lucide-equal-approximately) {
			min-width: 16px;
		}
	}
	.fee-loading {
		height: 20px;
		display: flex;
		align-items: center;
	}
	.swap-fee-detail {
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
	}
	.fee-protocol-label {
		color: var(--dash-text-secondary);
		font-size: var(--text-xs);
	}
	.fee-amounts-line {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		flex-wrap: wrap;
		:global(.lucide-equal-approximately) {
			min-width: 14px;
		}
	}
	li {
		display: flex;
		align-items: center;
		padding: 1rem 0.5rem;
		.label {
			width: min(12rem, 40%);
		}
	}
	li:first-child {
		padding-top: 0.5rem;
	}
	li:last-child {
		padding-bottom: 0.5rem;
	}
	li:not(:last-child) {
		border-bottom: 1px solid var(--dash-card-border);
	}
	@media screen and (max-width: 450px) {
		table,
		tbody,
		tr {
			width: 100%;
		}
		tr {
			padding: 0.5rem 0;
		}
		.dashed-line {
			translate: calc(3px + 1rem) 0;
		}
	}

	.popup-buttons {
		display: flex;
		gap: 0.75rem;
		justify-content: flex-end;
		padding-top: 1rem;
		margin-top: 1rem;
		border-top: 1px solid var(--dash-card-border);
	}
</style>
