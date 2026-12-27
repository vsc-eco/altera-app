<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import QRCode from 'qrcode';
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
	import Clipboard from '$lib/zag/Clipboard.svelte';
	import PillButton from '$lib/PillButton.svelte';
	import DepositAddressNotice from '$lib/sendswap/components/DepositAddressNotice.svelte';
	import BtcSenderNotice from '$lib/sendswap/components/BtcSenderNotice.svelte';
	import { isVscTestnet } from '$lib/../client';
	import {
		btcAddressNetwork,
		buildBtcSwapInstruction,
		hiveAccountExists,
		isOwnHiveAccount,
		requestBtcSwapDepositAddress
	} from '$lib/magiTransactions/bitcoin/swapDeposit';
	import { ethPayoutGasLimit } from '$lib/magiTransactions/eth/payoutFee';

	// A swap paid with Bitcoin from the connected wallet. Same flow as the
	// QuickSwap card's "Send Bitcoin" dialog: get a deposit address bound to the
	// swap from the mapping bot, then the user sends BTC to it from the wallet
	// (or by hand). See magiTransactions/bitcoin/swapDeposit.ts.
	let {
		fromAmount,
		recipient,
		toCoin,
		toNetwork,
		fallbackAddress,
		walletCanSend = false,
		refundTo,
		minAmountOut,
		payoutMaxFee,
		callerDid,
		onback,
		ondone
	}: {
		/** BTC amount as entered (e.g. "0.0001"). */
		fromAmount: string;
		recipient: string | undefined;
		toCoin: Coin;
		toNetwork: Network;
		fallbackAddress?: string;
		/**
		 * Whether the signed-in login can send the BTC from the app. Only a
		 * Bitcoin wallet login can; a Hive or EVM login pays the address by hand
		 * or by scanning the QR, which is why this component renders both.
		 */
		walletCanSend?: boolean;
		/** The sender's own hive: account or Bitcoin address: where a swap that
		 *  does not complete goes back to. */
		refundTo?: string;
		/** The quote's smallest accepted output, in the output's smallest units. */
		minAmountOut?: string;
		/** The most an Ethereum payout may pay for gas, in wei (payoutFeeLimit). */
		payoutMaxFee?: string;
		/** The logged-in account (for the bridge's vault, to size an ETH payout's gas). */
		callerDid?: string;
		/** Back to the review. */
		onback: () => void;
		/** Close the flow. */
		ondone: () => void;
	} = $props();

	// The amount the address is made for: its minimum belongs to it.
	const amount = untrack(() => new CoinAmount(fromAmount || '0', Coin.btc));
	const minimum = untrack(() => minAmountOut);
	const maxFee = untrack(() => payoutMaxFee);

	let loading = $state(true);
	let address = $state<string | null>(null);
	let error = $state<string | null>(null);
	let sending = $state(false);
	let status = $state('');
	let sentTxId = $state<string | null>(null);
	let qr = $state<string | null>(null);

	onMount(async () => {
		// An ETH payout carries the gas its recipient needs (+20%).
		const to = (recipient ?? '').trim();
		const payoutGasLimit =
			toNetwork.value === Network.ethMainnet.value &&
			toCoin.value === Coin.eth.value &&
			/^0x[0-9a-fA-F]{40}$/.test(to) &&
			callerDid
				? await ethPayoutGasLimit(callerDid, to, BigInt(minimum || '1'))
				: null;
		const built = buildBtcSwapInstruction({
			recipient,
			toCoin: toCoin.value,
			toNetwork: toNetwork.value,
			amountSats: amount.amount,
			refundTo,
			minAmountOut: minimum,
			payoutGasLimit,
			payoutMaxFee: maxFee,
			testnet: isVscTestnet()
		});
		if (!built.ok) {
			error = built.error;
			loading = false;
			return;
		}
		try {
			// A payout to a name Hive has no account for fails at the gateway and
			// holds every Hive withdrawal behind it: never issue an address for one.
			// Kept on Magi it credits hive:<name> for whoever registers it.
			// The connected account itself is not asked about (it signed in).
			if (
				(toNetwork.value === Network.hiveMainnet.value ||
					(toNetwork.value === Network.magi.value && built.recipient.startsWith('hive:'))) &&
				!isOwnHiveAccount(built.recipient, callerDid)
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
			address = await requestBtcSwapDepositAddress(
				built.instruction,
				isVscTestnet() ? 'testnet' : 'mainnet'
			);
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		} finally {
			loading = false;
		}
	});

	// BIP21 URI with the amount, so a scanning wallet fills in both fields.
	$effect(() => {
		const addr = address;
		const btcAmount = amount.toAmountString();
		if (!addr) {
			qr = null;
			return;
		}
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
				qr = url;
			})
			.catch(() => {
				qr = null;
			});
	});

	/**
	 * Pay from a Bitcoin extension that is NOT the login.
	 *
	 * The deposit address can be paid from anywhere, so a Hive user with
	 * Leather or Xverse in the same browser was being told to copy an address
	 * and pay it by hand — for a wallet sitting one click away. It signs this
	 * one transfer and is disconnected again; the login does not change
	 * (sideBtcWallet.ts).
	 */
	async function sendWithSideWallet() {
		if (!address || sending || sentTxId) return;
		error = null;
		sending = true;
		status = 'Choose a Bitcoin wallet…';
		try {
			const { sendBtcFromSideWallet } = await import(
				'$lib/magiTransactions/bitcoin/sideBtcWallet'
			);
			sentTxId = await sendBtcFromSideWallet({
				amountSats: amount.amount,
				recipient: address,
				onStage: (stage) => {
					status =
						stage === 'connecting'
							? 'Choose a Bitcoin wallet…'
							: 'Waiting for Bitcoin wallet approval…';
				}
			});
			status = '';
		} catch (err) {
			status = '';
			error = err instanceof Error ? err.message : String(err);
		} finally {
			sending = false;
		}
	}

	async function sendWithWallet() {
		if (!address || sending || sentTxId) return;
		error = null;
		sending = true;
		status = 'Waiting for Bitcoin wallet approval…';
		try {
			const { sendBtcFromConnectedWallet } =
				await import('$lib/magiTransactions/bitcoin/walletSend');
			sentTxId = await sendBtcFromConnectedWallet({
				amountSats: amount.amount,
				recipient: address,
				fallbackAddress
			});
			status = '';
		} catch (err) {
			status = '';
			error = err instanceof Error ? err.message : String(err);
		} finally {
			sending = false;
		}
	}
</script>

<div class="btc-deposit">
	<p class="btc-deposit-intro">
		Send exactly the amount below to the address shown. The mapping bot observes the transaction and
		forwards the swap to <strong>{recipient ?? ''}</strong> as {toCoin.label} on {toNetwork.label}.
	</p>

	{#if loading}
		<p class="btc-deposit-loading">Requesting deposit address…</p>
	{:else if !address}
		<p class="btc-deposit-error">{error}</p>
		<div class="btc-deposit-actions">
			<PillButton styleType="outline" onclick={onback}>Back</PillButton>
		</div>
	{:else if sentTxId}
		<p class="btc-deposit-status">
			Bitcoin sent. The swap runs once the deposit is confirmed on Bitcoin.
		</p>
		<div class="btc-deposit-field">
			<span class="btc-deposit-label">Bitcoin transaction</span>
			<Clipboard value={sentTxId} label="Bitcoin transaction" disabled={false} />
		</div>
		<div class="btc-deposit-actions">
			<PillButton styleType="invert submit" onclick={ondone}>Done</PillButton>
		</div>
	{:else}
		<DepositAddressNotice />
		<BtcSenderNotice hasBtcRefundFallback={!!btcAddressNetwork(refundTo)} />
		{#if qr}
			<div class="btc-deposit-qr">
				<img src={qr} alt="Deposit address QR code" width="220" height="220" />
				<span class="btc-deposit-qr-hint"
					>Scan with a Bitcoin wallet to prefill address &amp; amount</span
				>
			</div>
		{/if}
		<div class="btc-deposit-field">
			<span class="btc-deposit-label">Amount</span>
			<Clipboard value={amount.toAmountString()} label="Amount (BTC)" disabled={false} />
		</div>
		<div class="btc-deposit-field">
			<span class="btc-deposit-label">Deposit address</span>
			<Clipboard value={address} label="Bitcoin address" disabled={false} />
		</div>

		<div class="btc-deposit-actions">
			<!-- Either way there is a wallet to send from: the login's, or one
			     connected for this transfer alone. Paying the address by hand
			     stays on offer beside it, because the address is the whole
			     point — it can be paid from a phone, an exchange, anywhere. -->
			{#if walletCanSend}
				<PillButton styleType="invert submit" onclick={sendWithWallet} disabled={sending}>
					Send with connected wallet
				</PillButton>
			{:else}
				<PillButton styleType="invert submit" onclick={sendWithSideWallet} disabled={sending}>
					Send with a Bitcoin wallet
				</PillButton>
			{/if}
			<PillButton styleType="outline" onclick={ondone} disabled={sending}>
				I'll send manually
			</PillButton>
		</div>
		{#if status}
			<p class="btc-deposit-status">{status}</p>
		{/if}
		{#if error}
			<p class="btc-deposit-error">{error}</p>
		{/if}
	{/if}
</div>

<style lang="scss">
	.btc-deposit {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		min-width: min(22rem, 100%);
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
</style>
