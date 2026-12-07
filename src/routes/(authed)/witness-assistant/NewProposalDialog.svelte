<!--
	"New proposal" — the dialog behind the button on the governance card.

	Step one is the TYPE, because the chain has several governance proposal
	kinds and only one of them can be opened by a seat from here: a seat
	admission. Reserve payouts and slash restorations are raised by the
	protocol/elsewhere and only ever voted on in the list, so they are not
	offered. The selector is still shown (preselected) rather than skipped —
	the type decides the whole payload, and more will be openable later.

	A seat admission has no separate "create" op on chain: every vote for the
	same (candidate, ubo_id) pair derives the SAME proposal id, so the first
	vote IS the proposal. This dialog is therefore "cast the first vote", with
	the two consequences of going first made explicit: it starts the round's
	window (~3 days on mainnet), and the exact ubo_id becomes the thing every
	other seat must pass to vote on the same round.
-->
<script lang="ts">
	import { FindGovernanceProposalsStore } from '$houdini';
	import { getAuth } from '$lib/auth/store';
	import { queryOnce } from '$lib/queryOnce';
	import Dialog from '$lib/zag/Dialog.svelte';
	import PillButton from '$lib/PillButton.svelte';
	import { Hint, Notice, Segmented, Spinner, type SegmentedItem } from '$lib/ui';
	import { Plus, UserPlus } from '@lucide/svelte';
	import { admitSeatVoteTx } from '$lib/magiTransactions/hive';
	import {
		ADMIT_SEAT_TYPE,
		admitSeatProposalId,
		admitVoteWindowBlocks,
		canonicalUboId,
		isPlausibleHiveAccount,
		isPlausibleUboId,
		normalizeAccount
	} from '$lib/witness/admitSeat';
	import { vscNetworkId } from '../../../client';

	let {
		/**
		 * Whether this account may open a round — the card's own gate (Hive
		 * Active key + member of the current committee). Kept as a prop so the
		 * election is queried once, by the card, and both gates agree.
		 */
		canOpen,
		/** Refresh the open-proposals list once a round has been opened. */
		onOpened
	}: { canOpen: boolean; onOpened?: () => void } = $props();

	let auth = $derived(getAuth()());
	let username = $derived(auth.value?.username);

	const types: SegmentedItem[] = [
		{
			value: ADMIT_SEAT_TYPE,
			label: 'Seat admission',
			hint: 'Add an operator to the POA seat registry so they can stand for election.',
			icon: UserPlus
		}
	];
	// Preselected: it is the only type that can be opened here today.
	let type = $state<string>(ADMIT_SEAT_TYPE);

	let candidate = $state('');
	let uboId = $state('');
	let busy = $state(false);
	let status = $state('');
	let error = $state('');
	/** Set when a round for this exact pair is already open — vote on it instead. */
	let existing = $state<string | null>(null);

	let account = $derived(normalizeAccount(candidate));
	let ubo = $derived(canonicalUboId(uboId));
	let accountOk = $derived(account.length > 0 && isPlausibleHiveAccount(account));
	let uboOk = $derived(ubo.length > 0 && isPlausibleUboId(ubo));
	let ready = $derived(accountOk && uboOk);

	// Live preview of the id the chain will derive, so the value can be shared
	// with the other seats and checked against what lands on chain.
	let derivedId = $state('');
	$effect(() => {
		if (!ready) {
			derivedId = '';
			return;
		}
		let cancelled = false;
		admitSeatProposalId(account, ubo).then((id) => {
			if (!cancelled) derivedId = id;
		});
		return () => {
			cancelled = true;
		};
	});

	const windowBlocks = admitVoteWindowBlocks(vscNetworkId);
	const windowDays = Math.round((windowBlocks * 3) / 86400);

	async function openRound() {
		if (!username || !auth.value?.aioha || !ready || !canOpen) return;
		busy = true;
		error = '';
		status = '';
		existing = null;
		try {
			// A round for this pair may already exist (someone else went first):
			// voting is the same op either way, but the operator should know
			// whether they are opening a round or joining one.
			const id = await admitSeatProposalId(account, ubo);
			const found = await queryOnce(new FindGovernanceProposalsStore(), {
				variables: { filterOptions: { byProposalId: id, limit: 1 } },
				policy: 'NetworkOnly'
			});
			const open = found.data?.findGovernanceProposals?.[0];
			if (open && open.status === 'open') {
				existing = id;
				busy = false;
				return;
			}
			const res = await admitSeatVoteTx(username, account, ubo, auth.value.aioha);
			if (!res.success) {
				error = res.error;
				busy = false;
				return;
			}
			status = `Broadcast. The round is open and your vote is the first — it closes in ~${windowDays} day${windowDays === 1 ? '' : 's'} (${windowBlocks.toLocaleString()} blocks).`;
			onOpened?.();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
		busy = false;
	}
</script>

<Dialog>
	{#snippet children()}
		<Plus size={16} /> New proposal
	{/snippet}
	{#snippet title()}
		New governance proposal
	{/snippet}
	{#snippet content()}
		<div class="body">
			<label class="group">
				<span class="group-label">Proposal type</span>
				<Segmented items={types} bind:value={type} ariaLabel="Proposal type" />
			</label>
			<p class="lead">
				Reserve payouts and slash restorations are raised elsewhere — they can only be voted on in
				the list.
			</p>

			{#if type === ADMIT_SEAT_TYPE}
				{#if !canOpen}
					<Notice tone="info">
						Only an account holding a POA seat can open an admission round, with its Hive Active
						key. The card behind this dialog says which part is missing.
					</Notice>
				{:else}
					<Notice tone="info">
						There is no separate proposal step — your vote opens the round, and everything below is
						the payload the other seats have to match.
					</Notice>

					<label>
						<span>
							Candidate account
							<Hint size={14}>
								The account that will OPERATE the seat and stand for election — the one running the
								node, e.g. <code>tibfox.vsc</code>.
							</Hint>
						</span>
						<input
							type="text"
							spellcheck="false"
							autocomplete="off"
							placeholder="e.g. tibfox.vsc"
							bind:value={candidate}
						/>
						{#if candidate.trim() && !accountOk}
							<small class="bad">
								Not a valid Hive account name (3–16 chars, a–z 0–9 . -, never starting or ending
								with . or -). The node would drop this vote.
							</small>
						{/if}
					</label>

					<label>
						<span>
							Beneficial owner reference (ubo_id)
							<Hint size={14}>
								Who is BEHIND the operator — not the proposal id, and not something to generate per
								candidate. A seat run by <code>tibfox.vsc</code> on behalf of tibfox takes
								<code>tibfox</code>, the owner's main account: the strongest identity the other
								seats can actually check, and one they can reconstruct without a side channel — the
								API never returns this value. The chain enforces that it is present and UNIQUE
								across seats, which is what makes "one operator, one seat" structural: reuse the
								same reference for the same owner and the second seat is refused. It cannot verify
								that the reference is TRUE — that is what your vetting before this vote is for.
							</Hint>
						</span>
						<input
							type="text"
							spellcheck="false"
							autocomplete="off"
							placeholder="e.g. tibfox"
							bind:value={uboId}
						/>
						{#if uboId.trim() && !uboOk}
							<small class="bad">
								Must be 1–128 printable ASCII characters with no spaces. The node would drop this
								vote.
							</small>
						{/if}
					</label>

					{#if derivedId}
						<p class="derived">
							Proposal id <code>{derivedId}</code>
							<Hint size={14}>
								Derived locally as the node does: sha256(candidate ‖ 0x00 ‖ ubo id). Share the exact
								reference with the other seats — the API does not return it, and a different string
								votes on a different round.
							</Hint>
						</p>
					{/if}

					<Notice tone="warn">
						Going first starts the clock: the round closes after {windowBlocks.toLocaleString()}
						blocks (~{windowDays} day{windowDays === 1 ? '' : 's'}) and needs ceil(2/3) of all seats
						to approve within it. An expired round is not fatal — a later vote opens a fresh one —
						but the deliberation time is spent, so line the other seats up first. A ratified seat
						can never be removed.
					</Notice>

					{#if existing}
						<Notice tone="info">
							A round for this exact candidate and reference is already open ({existing}). Use the
							vote button on it in the proposals list instead of opening another.
						</Notice>
					{/if}
					{#if error}<p class="bad">{error}</p>{/if}
					{#if status}<p class="good">{status}</p>{/if}

					<div class="actions">
						<PillButton
							styleType="invert"
							theme="primary"
							disabled={!ready || busy}
							onclick={openRound}
						>
							{#if busy}
								<Spinner size={15} inline label="Loading" /> Signing…
							{:else}
								Open round &amp; cast first vote
							{/if}
						</PillButton>
					</div>
				{/if}
			{/if}
		</div>
	{/snippet}
</Dialog>

<style>
	/* The dialog positioner is `width: max-content`, so the width lives here —
	   and it has to be a DEFINITE length. `min(32rem, 100%)` resolved to 32rem
	   for layout but still contributed the unwrapped max-content width of the
	   prose to the positioner, which came out ~950px around a 512px column. */
	.body {
		box-sizing: border-box;
		width: 32rem;
		max-width: 100%;
		display: flex;
		flex-direction: column;
		gap: 0.9rem;
	}
	.lead {
		margin: -0.5rem 0 0;
		line-height: 1.4;
		font-size: 0.8rem;
		color: var(--dash-text-secondary);
	}
	/* `base.scss` styles every `label` as a max-content, centred, indented row
	   (a caption beside its control). This one is a column that owns the full
	   width of the dialog, so all four of those are overridden — `width` is
	   the one that matters: max-content sized each field to its caption. */
	label {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		width: auto;
		margin: 0;
		gap: 0.35rem;
	}
	label > span {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		font-size: 0.8rem;
		color: var(--dash-text-secondary);
	}
	.group-label {
		font-weight: 600;
	}
	input {
		box-sizing: border-box;
		width: 100%;
		padding: 0.5rem 0.65rem;
		font: inherit;
		font-size: 0.9rem;
		color: var(--dash-text);
		background: var(--dash-chip-hover);
		border: 1px solid var(--dash-card-border);
		border-radius: 6px;
	}
	input:focus-visible {
		outline: 2px solid var(--dash-accent, #6f6af8);
		outline-offset: 1px;
	}
	.derived {
		margin: 0;
		font-size: 0.78rem;
		color: var(--dash-text-secondary);
		overflow-wrap: anywhere;
	}
	.derived code {
		font-size: 0.75rem;
	}
	.bad {
		color: var(--dash-danger, #ff8080);
		font-size: 0.78rem;
		margin: 0;
	}
	.good {
		color: var(--dash-success, #86e6c4);
		font-size: 0.82rem;
		margin: 0;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
	}
</style>
