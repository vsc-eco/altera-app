<!--
	Open a POA seat-admission round — the `vsc.admit_vote` op with a candidate
	and the vetted beneficial-owner reference.

	There is no separate "create" op on chain: every vote for the same
	(candidate, ubo_id) pair derives the SAME proposal id, so the first vote IS
	the proposal. This card is therefore just "cast the first vote", with the
	two consequences of going first made explicit: it starts the round's window
	(~3 days on mainnet), and the exact ubo_id becomes the thing every other
	seat must pass to vote on the same round.
-->
<script lang="ts">
	import { FindGovernanceProposalsStore, CurrentElectionStore } from '$houdini';
	import { getAuth } from '$lib/auth/store';
	import { queryOnce } from '$lib/queryOnce';
	import Card from '$lib/cards/Card.svelte';
	import PillButton from '$lib/PillButton.svelte';
	import { Hint, Notice, Spinner } from '$lib/ui';
	import { UserPlus } from '@lucide/svelte';
	import { admitSeatVoteTx } from '$lib/magiTransactions/hive';
	import {
		admitSeatProposalId,
		admitVoteWindowBlocks,
		canonicalUboId,
		isPlausibleHiveAccount,
		isPlausibleUboId,
		normalizeAccount
	} from '$lib/witness/admitSeat';
	import { vscNetworkId } from '../../../client';

	let auth = $derived(getAuth()());
	let username = $derived(auth.value?.username);

	// Seat gate. The electorate for an admission is the POA SEAT REGISTRY, which
	// has no GraphQL query, so we fall back to the current committee: every seat
	// is normally in it, and the node refuses the op from an unseated account
	// anyway. Fails CLOSED while unknown (`null`), like GovernanceProposals.
	let seatedAccounts = $state<Set<string> | null>(null);
	let seatLoadError = $state(false);
	$effect(() => {
		queryOnce(new CurrentElectionStore(), { policy: 'NetworkOnly' })
			.then((res) => {
				if (res.errors?.length) throw new Error(res.errors[0].message);
				const members = res.data?.electionByBlockHeight?.members ?? [];
				seatedAccounts = new Set(
					members.map((m: { account: string }) => normalizeAccount(m.account))
				);
				seatLoadError = false;
			})
			.catch((e) => {
				seatLoadError = true;
				console.error('Failed to load the current election members', e);
			});
	});

	let isSeated = $derived(!!username && seatedAccounts?.has(normalizeAccount(username)) === true);
	// Opening a round is an Active-key custom_json: Hive account (Aioha), seated.
	let canVote = $derived(!!username && !!auth.value?.aioha && isSeated);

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
		if (!username || !auth.value?.aioha || !ready) return;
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
				status = '';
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
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
		busy = false;
	}
</script>

<Card>
	<header class="head">
		<h3>
			<UserPlus size={18} />
			Admit an operator to the seat registry
			<Hint size={16}>
				Candidacy for the committee is an allowlist: only an account with a ratified POA seat can be
				elected, however much it stakes. A seat is added by a ceil(2/3) vote of the existing seats
				and can never be removed, so admission is permanent.
			</Hint>
		</h3>
		<p class="lead">
			There is no separate proposal step — your vote opens the round. Everything below is the
			payload the other seats have to match.
		</p>
	</header>

	{#if !canVote}
		<Notice tone="info">
			{#if !username}
				Opening an admission round requires a seated Hive account.
			{:else if !auth.value?.aioha}
				This needs your Hive Active key — connect with a Hive wallet (Keychain, PeakVault, …).
			{:else if seatLoadError}
				Couldn't verify your seat — retrying. The action stays disabled until it loads.
			{:else if seatedAccounts === null}
				Verifying your seat…
			{:else}
				Only an account holding a POA seat can open an admission round, and <code>@{username}</code> isn't
				in the current committee.
			{/if}
		</Notice>
	{:else}
		<div class="form">
			<label>
				<span>Candidate account</span>
				<input
					type="text"
					spellcheck="false"
					autocomplete="off"
					placeholder="e.g. jef-001.magi"
					bind:value={candidate}
				/>
				{#if candidate.trim() && !accountOk}
					<small class="bad">
						Not a valid Hive account name (3–16 chars, a–z 0–9 . -, never starting or ending with .
						or -). The node would drop this vote.
					</small>
				{/if}
			</label>

			<label>
				<span>
					UBO id
					<Hint size={14}>
						The off-chain vetting reference for the candidate's ultimate beneficial owner. The chain
						enforces that it is present and unique across seats — one operator, one seat — but it
						cannot verify that it is true. That is what your vetting before this vote is for.
					</Hint>
				</span>
				<input
					type="text"
					spellcheck="false"
					autocomplete="off"
					placeholder="e.g. ubo-2026-0007"
					bind:value={uboId}
				/>
				{#if uboId.trim() && !uboOk}
					<small class="bad">
						Must be 1–128 printable ASCII characters with no spaces. The node would drop this vote.
					</small>
				{/if}
			</label>

			{#if derivedId}
				<p class="derived">
					Proposal id <code>{derivedId}</code>
					<Hint size={14}>
						Derived locally as the node does: sha256(candidate ‖ 0x00 ‖ ubo id). Share the exact UBO
						id with the other seats — the API does not return it, and a different string votes on a
						different round.
					</Hint>
				</p>
			{/if}

			<Notice tone="warn">
				Going first starts the clock: the round closes after {windowBlocks.toLocaleString()} blocks (~{windowDays}
				day{windowDays === 1 ? '' : 's'}) and needs ceil(2/3) of all seats to approve within it. An
				expired round is not fatal — a later vote opens a fresh one — but the deliberation time is
				spent, so line the other seats up first.
			</Notice>

			{#if existing}
				<Notice tone="info">
					A round for this exact candidate and UBO id is already open ({existing}). Use the vote
					button on it in the proposals list below instead of opening another.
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
		</div>
	{/if}
</Card>

<style>
	.head h3 {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		margin: 0;
		font-size: 1rem;
	}
	.lead {
		margin: 0.35rem 0 0;
		font-size: 0.85rem;
		color: var(--dash-text-secondary);
	}
	.form {
		display: flex;
		flex-direction: column;
		gap: 0.9rem;
		margin-top: 1rem;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	label > span {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		font-size: 0.8rem;
		color: var(--dash-text-secondary);
	}
	input {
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
