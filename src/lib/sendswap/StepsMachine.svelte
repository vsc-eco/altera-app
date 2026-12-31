<script lang="ts">
	import { getAuth } from '$lib/auth/store';
	import { openConnect } from '$lib/auth/connectModal';
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
	import { getTxSessionId, send } from '$lib/sendswap/utils/sendUtils';
	import { useTxState } from '$lib/sendswap/utils/txState.svelte';
	import V4VPopup from '$lib/sendswap/V4VPopup.svelte';
	import { addLocalTransaction } from '$lib/stores/localStorageTxs';
	import { sleep } from 'aninest';
	import NavButtons from '$lib/sendswap/components/NavButtons.svelte';
	import { goto } from '$app/navigation';
	import { decideBroadcast, type TxType } from '$lib/sendswap/utils/broadcastDecision';
	import type { StatusAction } from '$lib/sendswap/utils/swapToHbd';
	import { untrack, type Component, type ComponentProps } from 'svelte';

	type TransferComponentTypes =
		| { editStage: (complete: boolean) => void }
		| {
				status: { message: string; isError: boolean; action?: StatusAction };
				waiting?: boolean;
				abort?: () => void;
		  }
		| { txId: string; close?: () => void };
	interface StepData<T extends TransferComponentTypes = TransferComponentTypes> {
		value: string;
		component: Component<T>;
		/** When true, the previous stage stays visible (popup-style) and the
		 *  bottom NavBar is hidden — the stage component is responsible for
		 *  rendering its own confirm/cancel buttons inside its dialog/overlay. */
		popup?: boolean;
	}
	export type MixedStepsArray = Array<StepData<any>>;
	type Props = {
		size: 'page' | 'dialog';
		minHeight?: number;
		txType: string;
		/** Called when the user resets back to step 0 from the complete screen. */
		resetState?: () => void;
		stepsData: MixedStepsArray;
		extraProps?: { [key: string]: any };
		onSubmit?: (
			setStatus: (s: string, isError?: boolean, action?: StatusAction) => void,
			signal: AbortSignal
		) => Promise<Error | { id: string }>;
	};

	let { size, minHeight, txType, resetState, stepsData, extraProps, onSubmit }: Props = $props();

	const txState = useTxState();

	const auth = $derived(getAuth()());
	let sessionId = $state(getTxSessionId());
	let status: { message: string; isError: boolean; action?: StatusAction } = $state({
		message: '',
		isError: false
	});
	let waiting = $state(false);
	let txId = $state('');
	let showV4VModal = $state.raw(false);

	function openV4V() {
		showV4VModal = false;
		sleep(0).then(() => {
			showV4VModal = true;
		});
	}
	/** `action` is the way out a failure offers, when it has one (not enough RC
	 *  → swap into HBD). Cleared with every other status, so one failure's
	 *  button never outlives it. */
	function setStatus(s: string, isError = false, action?: StatusAction) {
		status = { message: s, isError: isError, action };
	}
	// send() and onSubmit report failures by returning an Error, but some paths
	// throw instead. Without this the "Waiting for signature" overlay stayed up
	// for good, with no message and no wallet prompt.
	function failSend(err: unknown) {
		console.error(err);
		setStatus(err instanceof Error ? err.message : String(err), true);
		waiting = false;
	}

	// stages and navigation
	//
	// Historically a Zag steps machine drove a visible stepper UI; after the
	// review/complete stages became popups the machine was only ever used as
	// an integer step counter (no triggers, no indicator list), so it IS one
	// now. The `data-part` / `data-state` attributes it used to stamp are kept
	// as plain attributes — this component's CSS and the flow pages' :global
	// overrides target them.

	let step = $state(0);
	const lastStep = $derived(stepsData.length - 1);

	let onHomePage = $state(true);
	let stepComplete = $state(false);
	function editStage(complete: boolean) {
		stepComplete = complete;
	}
	function next() {
		if (step === lastStep) {
			if (extraProps && 'close' in extraProps) {
				extraProps.close();
			} else {
				goto('/transactions');
			}
		} else if (stepsData[step].value === 'review') {
			if (waiting) return; // two quick presses are one payment
			abortSend = new AbortController(); // a cancel ends the payment it was pressed for
			setStatus('');
			if (onSubmit) {
				waiting = true;
				const press = thisPress();
				onSubmit(press.say, abortSend.signal).then(press.done).catch(press.fail);
			} else {
				initSend();
			}
		} else {
			step = Math.min(step + 1, lastStep);
		}
	}
	function previous() {
		if (txId) {
			txId = '';
		}
		if (step === 0) {
			// Leaving a task used to land on `/dashboard`, the OLD shell — so
			// Back out of Deposit and you were in a different app (L7). The
			// wallet's Assets tab is where these flows belong; a swap backs out
			// to the swap screen, which is now the front door.
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- static route; resolve() not exported in this kit version
			goto(txType === 'swap' ? '/' : '/portfolio');
		} else if (step === lastStep) {
			step = 0;
			sessionId = getTxSessionId();
			resetState?.();
		} else {
			step = Math.max(step - 1, 0);
			setStatus('');
		}
	}

	const nextLabel = $derived(
		stepsData[step].value === 'review'
			? `${txType.at(0)?.toUpperCase() + txType.slice(1)}`
			: step === lastStep
				? 'Done'
				: `Review ${txType.at(0)?.toUpperCase() + txType.slice(1)}`
	);
	let customButtons: ComponentProps<typeof NavButtons>['buttons'] | undefined = $state();

	/**
	 * Logged out, the only move is to connect.
	 *
	 * The swap screen is the app's front door now and renders for anonymous
	 * visitors, so the card is reachable with no account behind it. The CTA
	 * ladder in the handoff starts at "Connect wallet" for exactly this, and
	 * it takes precedence over everything below: without an account there is
	 * no balance to validate and nothing to sign, so offering "Review swap"
	 * would be an invitation to a dead end.
	 *
	 * This gates the button only. None of the swap-safety logic below is
	 * touched — it simply never runs until there is an account.
	 */
	const connected = $derived(!!auth.value);

	const buttons = $derived(
		!connected
			? { fwd: { label: 'Connect wallet', action: openConnect } }
			: (customButtons ?? {
					fwd: {
						label: nextLabel,
						action: next,
						disabled: !stepComplete
					},
					back:
						step !== 0
							? {
									label: 'Back',
									action: previous
								}
							: undefined
				})
	);
	$effect(() => {
		if (status.message.includes('cancel') || status.message.includes('reject')) {
			waiting = false;
		}
	});
	// tracks current ID and resets if it changes
	let oldId = '';
	$effect(() => {
		if (txId && txId !== untrack(() => oldId)) {
			setStatus('');
			step = lastStep;
			oldId = txId;
		}
	});

	// START TRANSACTION
	function initSend() {
		if (!txState) return new Error('initSend() called without a TxState provider');
		// `txType` is `string` because pool dialogs / QuickSend pass display
		// labels ('add liquidity', 'send'). initSend() only fires when no
		// `onSubmit` override is provided — those code paths reach here with
		// txType ∈ {swap, transfer, deposit, withdraw}. Cast at the boundary.
		const decision = decideBroadcast(txState, txType as TxType);
		if (decision.action === 'error') return new Error(decision.message);
		// Apply the default-to mutation that decideBroadcast computed but
		// (deliberately) didn't apply — keeps decideBroadcast pure.
		if (decision.defaultedTo) txState.to = decision.defaultedTo;
		if (decision.action === 'v4v') {
			setStatus('Generating Lightning transfer');
			openV4V();
			return;
		}

		waiting = true;
		// console.log('waiting for signature');
		const press = thisPress();
		send(txState, auth, decision.intermediary, press.say, abortSend.signal)
			.then(press.done)
			.catch(press.fail);
		return;
	}

	// Abort Controls
	let abortSend = new AbortController();
	// A cancelled payment ends only when its wallet window does, maybe after the next
	// press: then only that it was sent is shown, the rest is not about the new one.
	function thisPress() {
		const mine = abortSend;
		return {
			say: (s: string, isError = false, action?: StatusAction) => {
				if (mine === abortSend) setStatus(s, isError, action);
			},
			done: (res: Error | { id: string }) => {
				if (res instanceof Error) console.error(res.message);
				else txId = res.id;
				if (mine === abortSend) waiting = false;
			},
			fail: (err: unknown) => {
				if (mine === abortSend) failSend(err);
				else console.error(err);
			}
		};
	}
	function cancelTransaction() {
		abortSend.abort();
		waiting = false;
		status = {
			message: 'Transaction canceled by the user',
			isError: true
		};
	}
</script>

{#key sessionId}
	<div
		data-part="root"
		data-variant={size}
		class={{ home: onHomePage, 'dialog-content': size === 'dialog' }}
		style="min-height: {minHeight}px;"
	>
		{#each stepsData as stage, index (stage.value)}
			{@const Component = stage.component}
			{@const activeIsPopup = !!stepsData[step]?.popup}
			{@const keepPrevVisible = (() => {
				if (!activeIsPopup) return false;
				if (index >= step) return false;
				// Visible if every stage strictly between this and the active one
				// is itself popup — i.e. there's an unbroken popup chain back.
				for (let i = index + 1; i <= step; i++) {
					if (!stepsData[i]?.popup) return false;
				}
				return true;
			})()}
			{@const isVisible = step === index || keepPrevVisible}
			<div
				data-part="content"
				data-state={step === index ? 'open' : 'closed'}
				hidden={!isVisible}
				tabindex="-1"
			>
				<Component
					{editStage}
					isActive={step === index}
					{status}
					{waiting}
					abort={cancelTransaction}
					{txId}
					popup={!!stage.popup}
					onSent={(id: string) => (txId = id)}
					next={step === index ? next : undefined}
					previous={step === index ? previous : undefined}
					goHome={() => {
						setStatus('');
						step = 0;
					}}
					{...extraProps}
					{close}
					bind:onHomePage
					bind:customButtons
				/>
			</div>
		{/each}
		{#if onHomePage && !stepsData[step]?.popup}
			<NavButtons {buttons} fixed={size === 'page'} />
		{/if}
	</div>
{/key}

{#if showV4VModal && txState.to && txState.fromAmount}
	{@const to = txState.to}
	{@const toAmount = txState.toAmount}

	<V4VPopup
		from={{ coin: Coin.sats, network: Network.lightning }}
		{to}
		{toAmount}
		{auth}
		toUsername={txState.toUsername}
		onerror={(v) => {
			if (v.includes('Bad request')) {
				setStatus('An error occured, please try again.', true);
			} else {
				setStatus(v.startsWith('Error: ') ? v.substring(7) : v, true);
			}
			showV4VModal = false;
		}}
		onsuccess={(id) => {
			setStatus('');
			// TODO: after success notify via a notification
			// store transaction as pending in local storage
			addLocalTransaction({
				ops: [
					{
						data: {
							amount: new CoinAmount(toAmount, to.coin).toAmountString(),
							asset: to.coin.unit.toLowerCase(),
							from: `v4vapp`,
							to: txState.toUsername,
							memo: `altera_id=${id}`,
							type: 'transfer'
						},
						type: 'transfer',
						index: 0
					}
				],
				timestamp: new Date(),
				id: id,
				type: 'v4v'
			});
			txId = id;
			setTimeout(() => {
				showV4VModal = false;
			}, 10000);
		}}
	/>
{/if}

<style lang="scss">
	[data-part='root'][data-variant='page'] {
		flex-grow: 1;
		overflow-y: auto;
		padding-bottom: 0;
		[data-part='content'] {
			margin: auto;
			padding: 0;
			overflow-y: auto;
		}
		/* NB: a [data-part='list'] block used to live here, styling the old
		   visible stepper indicators — removed; no element renders that part. */
	}
	/* In the new shell the page scrolls as a whole and these two boxes never
	   scroll by themselves; `overflow-y: auto` (which also clips sideways)
	   only cut off what sits past the swap card - the window glow, the wasp
	   trail, the Review button's own shadow - and drew scrollbars for it. */
	:global(.alt-page) [data-part='root'][data-variant='page'] {
		overflow: visible;
		[data-part='content'] {
			overflow: visible;
		}
	}
	[data-part='root'][data-variant='dialog'] {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		[data-part='content'] {
			max-width: 32rem;
			min-width: min-content;
		}
	}
	[data-part='content'] {
		cursor: default;
		&:focus-visible {
			outline: none;
		}
	}
	/*
	 * Popup-chain stages: when the active stage is a popup and the
	 * previous page-level stage (e.g. SwapOptions) stays rendered
	 * behind it via `keepPrevVisible`, zag-js sets the previous
	 * panel's data-state to "closed". The page-variant rules above
	 * give the content panel `margin: auto; overflow-y: auto`, which
	 * means the panel sizes to the ACTIVE stage's height — and the
	 * active stage is a popup (in-flow height ~0) — so the
	 * kept-visible panel collapses into a tiny inner-scroll box.
	 *
	 * Override that for closed-but-still-rendered panels: let the
	 * content drive its natural height and drop the nested overflow.
	 */
	[data-part='root'][data-variant='page'] [data-part='content'][data-state='closed']:not([hidden]) {
		display: block;
		height: auto;
		min-height: auto;
		max-height: none;
		overflow: visible;
		margin: 0;
	}
	@media screen and (max-width: 36rem) {
		/* NB: a `[data-vauriant='dialog'].home { padding-bottom: 3rem }` rule
		   lived here — the selector was typo'd ("vauriant") so it NEVER matched;
		   removed rather than fixed to preserve the actual shipped behavior. */
		.dialog-content {
			height: unset;
		}
	}
</style>
