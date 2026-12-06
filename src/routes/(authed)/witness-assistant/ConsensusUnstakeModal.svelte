<script lang="ts">
	import { getAuth } from '$lib/auth/store';
	import { Lock } from '@lucide/svelte';
	import PillButton from '$lib/PillButton.svelte';
	import Amount from '$lib/currency/OldAmountInput.svelte';
	import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
	import { sleep } from 'aninest';
	import { consensusUnstakeTx } from '$lib/magiTransactions/hive';
	import { addLocalTransaction, type PendingTx } from '$lib/stores/localStorageTxs';
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { Notice } from '$lib/ui';
	import {
		fetchWitnessState,
		fetchHeadHeight,
		estimateExitHalt,
		unstakeBlockedReason,
		type WitnessState
	} from '$lib/witness/control/witnessState';
	import { awaitL2Result } from '$lib/magiTransactions/l2Result';
	let auth = $derived(getAuth()());
	let username = $derived(auth.value?.username);
	// Locked to the signed-in account: the on-chain op's `to` must equal `from`.
	// There is no delegation feature yet, so you can only unstake HIVE staked on
	// the account you're signed in as. Derive (not just UI-lock) so the value can
	// never be anything but the logged-in user.
	let nodeRunnerAccount = $derived(username);
	let amount: string | undefined = $state('');
	let status = $state('');
	let error = $state('');

	/**
	 * Whether the chain will accept an unstake at all.
	 *
	 * A consensus bond is held by the POA collateral exit-halt while the
	 * witness is still an electable candidate, and for a full silence window
	 * after its last announcement. That check runs BEFORE the 5-epoch
	 * maturity, so a seated witness's unstake is refused outright — it used to
	 * be broadcast anyway, burn the RC, and report success.
	 */
	let witness = $state<WitnessState | null>(null);
	let head = $state<number | null>(null);
	let checked = $state(false);

	$effect(() => {
		const account = username;
		if (!account) return;
		let live = true;
		Promise.all([fetchWitnessState(account), fetchHeadHeight()]).then(([w, h]) => {
			if (!live) return;
			witness = w;
			head = h;
			checked = true;
		});
		return () => {
			live = false;
		};
	});

	const blockedReason = $derived(
		checked ? unstakeBlockedReason(witness, estimateExitHalt(witness, head)) : null
	);
	const sendTransaction = async (amount: string, nodeRunnerAccount: string) => {
		if (!username || !auth.value?.aioha)
			return {
				success: false,
				error: 'Error: not authenticated.',
				errorCode: 1
			};
		status = 'Awaiting transaction approval…';
		if (Number(amount) == 0)
			return {
				success: false,
				error: 'Error: cannot stake 0 HIVE.',
				errorCode: 1
			};
		const res = await consensusUnstakeTx(amount, nodeRunnerAccount, username, auth.value.aioha);
		if (res.success) {
			addLocalTransaction({
				ops: [
					{
						data: {
							amount: new CoinAmount(amount, Coin.hive).toAmountString(),
							asset: Coin.hive.unit.toLowerCase(),
							from: username,
							to: nodeRunnerAccount,
							type: 'consensus_unstake'
						},
						type: 'consensus_unstake',
						index: 0
					}
				],
				timestamp: new Date(),
				id: res.result,
				type: 'hive'
			});
		}
		return res;
	};
</script>

{#if auth.value == undefined || auth.value!.username != undefined}
	<form
		onsubmit={(e) => {
			e.preventDefault();
			sendTransaction(amount!, nodeRunnerAccount!).then(async (res) => {
				if (!res.success) {
					status = '';
					error = res.error;
					return;
				}
				// A successful Hive broadcast only means the L1 op was accepted.
				// Magi processes it afterwards and can REFUSE it, with a written
				// reason that is genuinely actionable — and which the block
				// explorer does not show either. Claiming success here is what
				// made a refused unstake look like a bug in the app.
				status = 'Broadcast. Waiting for the Magi chain to process it…';
				// `sendTransaction`'s early returns widen the result to a union
				// whose error member has no `result`, and `success` is not a
				// literal on it, so TypeScript cannot narrow on the check above.
				const txId = 'result' in res ? String(res.result) : '';
				if (!txId) {
					status = '';
					error = 'The wallet returned no transaction id, so the result cannot be checked.';
					return;
				}
				const result = await awaitL2Result(txId);
				if (result.state === 'failed') {
					status = '';
					error = result.error;
					return;
				}
				if (result.state === 'unknown') {
					status = '';
					error = `${result.reason} Check the transaction before sending another.`;
					return;
				}
				status =
					result.state === 'pending'
						? 'Broadcast. The Magi chain has not processed it yet — check back shortly.'
						: 'Unstake accepted. The HIVE lands in your liquid balance after five elections.';
				await sleep(4);
				status = '';
				amount = '';
			});
		}}
	>
		<!-- No heading here: the card head in `StakeUnstakeTabsModal` names the
		     section once, for both tabs, and carries the explanation. -->
		<!-- Two different delays apply and they are a MAX, not a sequence. The
		     notice used to name only the second one ("about a day"), which is
		     the smaller of the two for anyone who actually runs a witness —
		     the binding gate there is the ~3-day exit halt, measured from an
		     exit that has not happened yet. -->
		{#if blockedReason}
			<Notice tone="warn" title="The chain will refuse this right now">
				{blockedReason}
			</Notice>
		{:else}
			<Notice
				tone="warn"
				hint="Unstaking takes effect over five elections so the committee can't be drained
				      between two blocks. Your stake is removed straight away — it stops counting
				      and stops earning now — and the HIVE lands in your liquid balance when the
				      cooldown ends. A witness that held a seat also waits out the POA exit halt,
				      which is longer; the two run as a maximum, not one after the other."
			>
				Unstaked HIVE returns after at least five elections (about a day).
			</Notice>
		{/if}
		{#if error}<p class="error">{error}</p>{/if}
		<div class="account-lock">
			<span class="account-label">Witness Account</span>
			<div class="account-value">
				<Lock size={14} />
				<span>@{username ?? '—'}</span>
			</div>
			<span class="account-hint">
				Locked to the account you're signed in with — you can only unstake your own account.
			</span>
		</div>
		<div class="amount-flex">
			<Amount
				selectItems={[Coin.hive]}
				id="unstake-amount"
				label="Unstake Amount:"
				coin={Coin.hive}
				network={Network.magi}
				bind:amountOfOriginalCoin={amount}
				required
				maxField={'hive_consensus'}
			/>
		</div>
		<PillButton
			disabled={!!status || !!blockedReason}
			styleType="invert"
			theme="primary"
			onclick={() => {}}>Intialize Unstake</PillButton
		>
		<span class="status">{status}</span>
	</form>
{:else}
	<p class="error">
		Consensus staking with an EVM wallet is currently unsupported. Please <a href="/logout"
			>logout</a
		> and login with a hive account instead.
	</p>
{/if}

<style>
	form {
		box-sizing: border-box;
		/* Breathing room under the tab row — the card head above it names the
		   section, so the form no longer starts with a heading of its own. */
		padding-top: 0.85rem;
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
	}
	.amount-flex {
		display: flex;
	}
	.account-lock {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.account-label {
		font-size: 0.9rem;
	}
	.account-value {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		max-width: 16rem;
		box-sizing: border-box;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--border-color, #444);
		border-radius: 8px;
		font-family: 'Noto Sans Mono Variable', monospace;
		opacity: 0.85;
	}
	.account-hint {
		font-size: 0.8rem;
		opacity: 0.6;
	}
	.status {
		color: var(--dash-accent-purple);
	}
	p {
		margin: 0;
	}
</style>
