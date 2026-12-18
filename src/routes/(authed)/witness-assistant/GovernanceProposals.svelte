<!--
	Governance Proposals panel — lists the currently OPEN witness-vote
	governance proposals (reserve payouts + slash restorations) from the
	`FindGovernanceProposals` Houdini query and lets a signed-in witness
	approve each one with a single Active-key custom_json — `vsc.reserve_vote`
	for reserve payouts, `vsc.slash_restore` for restorations (built in
	$lib/magiTransactions/hive, same signing path as every other Hive op). Only
	elected witnesses can vote (gated against the current election); other Hive
	accounts and EVM logins see a notice.
-->
<script lang="ts">
	import { Spinner } from '$lib/ui';
	import {
		FindGovernanceProposalsStore,
		CurrentElectionStore,
		type FindGovernanceProposals$result
	} from '$houdini';
	import { getAuth } from '$lib/auth/store';
	import { queryOnce } from '$lib/queryOnce';
	import Card from '$lib/cards/Card.svelte';
	import OsaGlow from '$lib/osa/OsaGlow.svelte';
	import PillButton from '$lib/PillButton.svelte';
	// `Hint`, not `InfoTooltip`: the old tooltip portals its popover to <body>,
	// which lands outside `.alt-root` and renders in the old dashboard palette.
	import { Hint, Notice } from '$lib/ui';
	import { admitSeatVoteTx, reserveVoteTx, slashRestoreVoteTx } from '$lib/magiTransactions/hive';
	import { ADMIT_SEAT_TYPE, admitVoteExpiryBlock, requiredVotes } from '$lib/witness/admitSeat';
	import { vscNetworkId } from '../../../client';
	import { Landmark, Check } from '@lucide/svelte';
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { Coin } from '$lib/sendswap/utils/sendOptions';
	import { getHiveExplorerTxUrl } from '$lib/constants';
	import WaveLoading from '$lib/components/WaveLoading.svelte';
	import NewProposalDialog from './NewProposalDialog.svelte';

	type Proposal = FindGovernanceProposals$result['findGovernanceProposals'][number];

	let auth = $derived(getAuth()());
	let username = $derived(auth.value?.username);

	// Match accounts the way the node does (governance.NormalizeAccount): lowercase
	// + strip any `hive:` prefix. Used for BOTH the witness gate and the "voted"
	// check so neither silently fails if the API or wallet returns a different
	// casing/prefix than the bare account name.
	const normalizeAccount = (a: string) =>
		a
			.trim()
			.toLowerCase()
			.replace(/^hive:/, '');
	const isKnownType = (t: string) =>
		t === 'reserve_payout' || t === 'slash_restore' || t === ADMIT_SEAT_TYPE;

	// A seat admission carries no amount and needs the ubo_id the round was
	// opened with, which the API does not return — so each such row takes it as
	// input and admitSeatVoteTx proves it hashes to this proposal id.
	let uboInput = $state<Record<string, string>>({});
	const isAdmitSeat = (t: string) => t === ADMIT_SEAT_TYPE;

	// Elected witness set for the current consensus election. Only its members
	// may cast a governance vote — the on-chain reserve_vote op rejects everyone
	// else, so we gate the UI to match (and explain why). `null` = not yet
	// loaded; we fail CLOSED (no vote until membership is confirmed).
	let witnessAccounts = $state<Set<string> | null>(null);
	let witnessLoadError = $state(false);
	async function fetchWitnesses() {
		try {
			const res = await queryOnce(new CurrentElectionStore(), { policy: 'NetworkOnly' });
			if (res.errors?.length) throw new Error(res.errors[0].message);
			const members = res.data?.electionByBlockHeight?.members ?? [];
			witnessAccounts = new Set(members.map((m) => normalizeAccount(m.account)));
			witnessLoadError = false;
		} catch (e) {
			witnessLoadError = true;
			console.error('Failed to load current election members', e);
		}
	}

	let isWitness = $derived(!!username && witnessAccounts?.has(normalizeAccount(username)) === true);
	// Approval bar: ceil(2/3) of the POA SEATS. The API exposes no seat-registry
	// query, so we size it from the current committee — identical today (16 of
	// 16) but an under-count if a seat is temporarily out of the election, so it
	// is shown as an approximation, never used to block a vote.
	let approxRequired = $derived(witnessAccounts ? requiredVotes(witnessAccounts.size) : 0);
	// A reserve_vote is a Hive Active-key custom_json — needs a Hive account
	// (Aioha provider, not EVM) AND membership in the elected witness set.
	let canVote = $derived(!!username && !!auth.value?.aioha && isWitness);

	let load = $state<'loading' | 'loaded' | 'error'>('loading');
	let loadError = $state('');
	let proposals = $state<Proposal[]>([]);

	// Per-proposal vote UI state, keyed by proposalId.
	type VoteUi = { busy: boolean; status: string; error: string };
	let voteState = $state<Record<string, VoteUi>>({});
	const uiFor = (id: string): VoteUi => voteState[id] ?? { busy: false, status: '', error: '' };

	async function fetchProposals() {
		await queryOnce(new FindGovernanceProposalsStore(), {
			variables: { filterOptions: { byStatus: 'open', limit: 10 } },
			policy: 'NetworkOnly'
		})
			.then((res) => {
				if (res.errors?.length) throw new Error(res.errors[0].message);
				proposals = [...(res.data?.findGovernanceProposals ?? [])];
				load = 'loaded';
			})
			.catch((e) => {
				loadError = e instanceof Error ? e.message : String(e);
				load = 'error';
			});
	}

	// ── Past proposals (read-only history) ──
	// Same query, no `byStatus` filter → returns ALL proposals newest-first; we
	// keep the settled/expired ones and paginate via limit/offset (there's no
	// height param — load in blocks, per milo). Visible to everyone, no voting.
	const HISTORY_PAGE = 10;
	let pastProposals = $state<Proposal[]>([]);
	let historyOffset = $state(0);
	let historyLoad = $state<'loading' | 'loaded' | 'error'>('loading');
	let historyError = $state('');
	let historyHasMore = $state(false);
	let historyLoading = $state(false);

	async function fetchHistory(reset = false) {
		if (historyLoading) return;
		historyLoading = true;
		const offset = reset ? 0 : historyOffset;
		try {
			const res = await queryOnce(new FindGovernanceProposalsStore(), {
				variables: { filterOptions: { limit: HISTORY_PAGE, offset } },
				policy: 'NetworkOnly'
			});
			if (res.errors?.length) throw new Error(res.errors[0].message);
			const page = res.data?.findGovernanceProposals ?? [];
			// Open proposals live in the votable section above — keep only closed.
			const closed = page.filter((p) => p.status !== 'open');
			pastProposals = reset ? closed : [...pastProposals, ...closed];
			historyOffset = offset + page.length;
			historyHasMore = page.length === HISTORY_PAGE; // full page → maybe more
			historyLoad = 'loaded';
		} catch (e) {
			historyError = e instanceof Error ? e.message : String(e);
			historyLoad = 'error';
		} finally {
			historyLoading = false;
		}
	}

	// One poll tick: refresh proposals, and keep retrying the election fetch
	// until the committee loads (so a transient failure self-heals).
	function tick() {
		fetchProposals();
		if (witnessAccounts === null) fetchWitnesses();
	}

	$effect(() => {
		tick();
		fetchHistory(true); // history is fetched once (not polled); paginated on demand
		let intervalId: ReturnType<typeof setInterval> | undefined;
		const start = () => (intervalId ??= setInterval(tick, 2000));
		const stop = () => {
			clearInterval(intervalId);
			intervalId = undefined;
		};
		// Pause polling while the tab is hidden; resume (with an immediate
		// refresh) when it returns, so we don't churn the API in the background.
		const onVisibility = () => {
			if (document.hidden) stop();
			else {
				tick();
				start();
			}
		};
		start();
		document.addEventListener('visibilitychange', onVisibility);
		return () => {
			stop();
			document.removeEventListener('visibilitychange', onVisibility);
		};
	});

	function hasVoted(p: Proposal): boolean {
		if (!username) return false;
		const me = normalizeAccount(username);
		return p.votes.some((v) => normalizeAccount(v.voter) === me);
	}

	async function vote(p: Proposal) {
		if (!username || !auth.value?.aioha) return;
		// Defensive: only the two known types map to a vote op. A future/unknown
		// type must NOT silently fall through to reserve_vote (wrong op).
		if (!isKnownType(p.type)) {
			voteState[p.proposalId] = {
				busy: false,
				status: '',
				error: `Unsupported proposal type: ${p.type}`
			};
			return;
		}
		voteState[p.proposalId] = { busy: true, status: 'Awaiting signature…', error: '' };
		// Reserve payouts and slash restorations use DIFFERENT custom_json ops:
		// reserve_vote is keyed by proposalId; slash_restore is keyed by the
		// slash's tx id + slashed account (same op proposes and votes).
		const res = isAdmitSeat(p.type)
			? await admitSeatVoteTx(
					username,
					p.beneficiary,
					uboInput[p.proposalId] ?? '',
					auth.value.aioha,
					// Bind the vote to THIS round: a mistyped ubo_id would open a
					// second one for the same candidate rather than add a vote.
					p.proposalId
				)
			: p.type === 'slash_restore'
				? await slashRestoreVoteTx(username, p.slashTxId, p.slashedAccount, auth.value.aioha)
				: await reserveVoteTx(username, p.proposalId, auth.value.aioha);
		if (!res.success) {
			voteState[p.proposalId] = { busy: false, status: '', error: res.error };
			return;
		}
		voteState[p.proposalId] = { busy: false, status: 'Vote broadcasted!', error: '' };
		// Refetch so the new vote (and any resulting status change) is reflected —
		// including history, since this vote may have just settled the proposal.
		fetchProposals();
		fetchHistory(true);
	}

	function shortId(id: string): string {
		return id.length > 24 ? `${id.slice(0, 16)}…${id.slice(-6)}` : id;
	}

	function typeLabel(type: string): string {
		if (type === 'reserve_payout') return 'Reserve payout';
		if (type === 'slash_restore') return 'Slash restoration';
		if (type === ADMIT_SEAT_TYPE) return 'Seat admission';
		return type;
	}
</script>

<OsaGlow>
	<Card>
		<header class="head">
			<div>
				<h3>
					<Landmark size={18} />
					Governance proposals
					<Hint size={16}>
						Open witness-vote proposals - reserve disbursements and wrongful-slash restorations.
						Voting signs a custom_json with your witness account's Active key. Only elected
						witnesses can vote.
						<a href="https://docs.magiprotocol.com" target="_blank" rel="noopener">Learn more →</a>
					</Hint>
				</h3>
				<p class="lead">
					Review each open proposal and cast your approval vote. A vote is final once broadcast.
				</p>
			</div>
			<!-- Opening a round is the same op as voting on one (the first
			     `vsc.admit_vote` IS the proposal), so it belongs on this card
			     rather than in a panel of its own. Gated by the card's own
			     election query so there is a single source of truth. -->
			<NewProposalDialog canOpen={canVote} onOpened={fetchProposals} />
		</header>

		{#if !canVote}
			<!-- `Notice` carries no outer margin of its own (it takes the gap of
			     whatever lays it out); this card stacks its children with plain
			     margins, so the spacing lives here. -->
			<div class="notice-slot">
				<Notice tone="info">
					{#if !username || !auth.value?.aioha}
						Connect a Hive wallet to vote.
					{:else if witnessLoadError}
						Couldn't verify your witness status - retrying. Voting stays disabled until the current
						election loads.
					{:else if witnessAccounts === null}
						Verifying witness status…
					{:else}
						Only elected witnesses can vote on governance proposals. Your account (<code
							>@{username}</code
						>) isn't in the current consensus committee.
					{/if}
				</Notice>
			</div>
		{/if}

		{#if load === 'loading'}
			<p class="empty loading">
				<WaveLoading />Loading open proposals…
			</p>
		{:else if load === 'error'}
			<p class="empty error">Couldn't load governance proposals: {loadError}</p>
		{:else if proposals.length === 0}
			<p class="empty">No open governance proposals right now.</p>
		{:else}
			<ul class="list">
				{#each proposals as p (p.proposalId)}
					{@const ui = uiFor(p.proposalId)}
					{@const voted = hasVoted(p)}
					<li class="row">
						<div class="row-main">
							<div class="row-head">
								<span class="kind kind-{p.type}">{typeLabel(p.type)}</span>
								{#if !isAdmitSeat(p.type)}
									<strong class="amount"
										>{new CoinAmount(p.amount, Coin.hive, true).toPrettyString()}</strong
									>
								{/if}
								<span class="votes"
									>{p.votes.length} vote{p.votes.length === 1
										? ''
										: 's'}{#if isAdmitSeat(p.type) && approxRequired}
										<span class="of">of ~{approxRequired} needed</span>
									{/if}</span
								>
							</div>
							<div class="row-meta">
								{#if p.type === 'reserve_payout'}
									<span>to <code>@{p.recipient}</code></span>
									{#if p.reason}<span class="dot">·</span><span class="reason">{p.reason}</span
										>{/if}
								{:else if p.type === 'slash_restore'}
									<span>restore <code>@{p.slashedAccount}</code></span>
									{#if p.evidenceKind}<span class="dot">·</span><span>{p.evidenceKind}</span>{/if}
								{:else if isAdmitSeat(p.type)}
									<span>admit <code>@{p.beneficiary}</code> to the seat registry</span>
									<span class="dot">·</span>
									<span title="A round that expires is not fatal - a later vote starts a fresh one."
										>round closes at block {admitVoteExpiryBlock(
											Number(p.creationBlock),
											vscNetworkId
										).toLocaleString()}</span
									>
								{/if}
								<span class="dot">·</span>
								<span title={p.proposalId}>id <code>{shortId(p.proposalId)}</code></span>
							</div>
							{#if isAdmitSeat(p.type) && canVote && !voted}
								<label class="ubo">
									<span class="ubo-label">
										UBO id
										<Hint size={14}>
											The vetting reference for the candidate's ultimate beneficial owner. It is
											part of the proposal id, so it must be exactly the value this round was opened
											with - we check that it hashes to this proposal before signing. Ask whoever
											opened the round.
										</Hint>
									</span>
									<input
										type="text"
										spellcheck="false"
										autocomplete="off"
										placeholder="e.g. ubo-2026-0007"
										value={uboInput[p.proposalId] ?? ''}
										oninput={(e) => (uboInput[p.proposalId] = e.currentTarget.value)}
									/>
								</label>
							{/if}
							{#if ui.error}<p class="row-error">{ui.error}</p>{/if}
							{#if ui.status}<p class="row-status">{ui.status}</p>{/if}
						</div>
						<div class="row-action">
							{#if voted}
								<span class="voted"><Check size={15} /> Voted</span>
							{:else}
								<PillButton
									styleType="invert"
									theme="primary"
									disabled={!canVote ||
										ui.busy ||
										!isKnownType(p.type) ||
										(isAdmitSeat(p.type) && !(uboInput[p.proposalId] ?? '').trim())}
									onclick={() => vote(p)}
								>
									{#if ui.busy}
										<Spinner size={15} inline label="Loading" /> Signing…
									{:else}
										Vote
									{/if}
								</PillButton>
							{/if}
						</div>
					</li>
				{/each}
			</ul>
		{/if}

		<!-- Past proposals — read-only history (settled / expired), visible to all,
		     paginated on demand. No vote action. -->
		<div class="history">
			<h4 class="history-title">Past proposals</h4>
			{#if historyLoad === 'loading' && pastProposals.length === 0}
				<p class="empty loading"><WaveLoading />Loading history…</p>
			{:else if historyLoad === 'error' && pastProposals.length === 0}
				<p class="empty error">Couldn't load past proposals: {historyError}</p>
			{:else if pastProposals.length === 0}
				<p class="empty">No past proposals yet.</p>
			{:else}
				<ul class="list">
					{#each pastProposals as p (p.proposalId)}
						<li class="row">
							<div class="row-main">
								<div class="row-head">
									<span class="kind kind-{p.type}">{typeLabel(p.type)}</span>
									<strong class="amount"
										>{new CoinAmount(p.amount, Coin.hive, true).toPrettyString()}</strong
									>
									<span class="outcome outcome-{p.status}"
										>{p.status === 'applied' ? 'Approved' : 'Expired'}</span
									>
								</div>
								<div class="row-meta">
									{#if p.type === 'reserve_payout'}
										<span>to <code>@{p.recipient}</code></span>
									{:else if p.type === 'slash_restore'}
										<span>restore <code>@{p.slashedAccount}</code></span>
									{/if}
									<span class="dot">·</span>
									<span>{p.votes.length} vote{p.votes.length === 1 ? '' : 's'}</span>
									{#if p.appliedBlock}<span class="dot">·</span><span>block {p.appliedBlock}</span
										>{/if}
									{#if p.appliedTxId}
										<span class="dot">·</span>
										<a
											class="explorer-link"
											href={getHiveExplorerTxUrl(p.appliedTxId)}
											target="_blank"
											rel="noopener">view tx ↗</a
										>
									{/if}
								</div>
							</div>
						</li>
					{/each}
				</ul>
				{#if historyHasMore}
					<div class="more-button">
						<PillButton
							styleType="text-subtle"
							disabled={historyLoading}
							onclick={() => fetchHistory()}
						>
							<span class="sm-caption">{historyLoading ? 'Loading…' : 'Load more'}</span>
						</PillButton>
					</div>
				{/if}
			{/if}
		</div>
	</Card>
</OsaGlow>

<style lang="scss">
	.head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
		flex-wrap: wrap;
		margin-bottom: 1.25rem;
	}
	h3 {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin: 0 0 0.25rem;
		font-size: 1.1rem;
		font-family: 'Nunito Sans', sans-serif;
	}
	.lead {
		margin: 0;
		font-size: 0.88rem;
		color: var(--dash-text-secondary);
		max-width: 38rem;
		line-height: 1.45;
	}
	.notice-slot {
		margin-bottom: 1rem;
	}

	.list {
		list-style: none;
		padding: 0;
		margin: 0;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}
	.row {
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: center;
		gap: 0.75rem;
		padding: 0.85rem 1rem;
		border-radius: 12px;
		border: 1px solid var(--dash-card-border);
		background: var(--dash-chip);
	}
	.row-main {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		min-width: 0;
	}
	.row-head {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	.amount {
		font-size: 0.98rem;
		color: var(--dash-text-primary);
	}
	.votes {
		font-size: 0.78rem;
		color: var(--dash-text-secondary);
	}
	.kind {
		font-size: 0.66rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		padding: 0.18rem 0.5rem;
		border-radius: 4px;
		background: var(--dash-chip-hover);
		color: var(--dash-text-secondary);
	}
	.kind.kind-reserve_payout {
		background: rgba(111, 106, 248, 0.22);
		color: #b0acff;
	}
	.kind.kind-slash_restore {
		background: rgba(230, 150, 60, 0.22);
		color: #ffc48a;
	}
	.kind.kind-admit_seat {
		background: rgba(80, 200, 160, 0.22);
		color: #86e6c4;
	}
	.of {
		margin-left: 0.3rem;
		opacity: 0.8;
	}
	/* UBO id entry on an admission row: the one field a follow-on voter must
	   supply, since the API does not return the ubo_id of an open round. */
	.ubo {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.55rem;
		margin-top: 0.55rem;
	}
	.ubo-label {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		font-size: 0.78rem;
		color: var(--dash-text-secondary);
	}
	.ubo input {
		flex: 1 1 14rem;
		min-width: 0;
		padding: 0.4rem 0.6rem;
		font: inherit;
		font-size: 0.85rem;
		color: var(--dash-text);
		background: var(--dash-chip-hover);
		border: 1px solid var(--dash-card-border);
		border-radius: 6px;
	}
	.ubo input:focus-visible {
		outline: 2px solid var(--dash-accent, #6f6af8);
		outline-offset: 1px;
	}
	/* ── Past proposals (history) ── */
	.history {
		margin-top: 1.5rem;
		padding-top: 1.25rem;
		border-top: 1px solid var(--dash-card-border);
	}
	.history-title {
		margin: 0 0 0.75rem;
		font-size: 0.95rem;
		font-weight: 600;
		font-family: 'Nunito Sans', sans-serif;
		color: var(--dash-text-primary);
	}
	.outcome {
		font-size: 0.66rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		padding: 0.18rem 0.5rem;
		border-radius: 4px;
		margin-left: auto;
	}
	.outcome-applied {
		background: rgba(143, 220, 155, 0.18);
		color: #8fdc9b;
	}
	.outcome-expired {
		background: var(--dash-chip-hover);
		color: var(--dash-text-muted);
	}
	.explorer-link {
		color: var(--dash-accent-purple, #b0acff);
		text-decoration: none;
		white-space: nowrap;
	}
	.explorer-link:hover {
		text-decoration: underline;
	}
	.row-meta {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-wrap: wrap;
		font-size: 0.78rem;
		color: var(--dash-text-secondary);
	}
	.row-meta code {
		font-family: 'Noto Sans Mono', monospace;
		font-size: 0.78em;
		background: var(--dash-chip-hover);
		padding: 0.05rem 0.3rem;
		border-radius: 4px;
		color: var(--dash-text-primary);
	}
	.reason {
		font-style: italic;
	}
	.dot {
		opacity: 0.5;
	}
	.row-action {
		display: flex;
		align-items: center;
		justify-content: flex-end;
	}
	.voted {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		font-size: 0.85rem;
		color: #8fdc9b;
	}
	.row-error {
		margin: 0.2rem 0 0;
		font-size: 0.8rem;
		color: var(--error-text, #ff8585);
	}
	.row-status {
		margin: 0.2rem 0 0;
		font-size: 0.8rem;
		color: var(--dash-accent-purple, #b0acff);
	}

	.empty {
		margin: 0;
		font-size: 0.85rem;
		color: var(--dash-text-muted);
		font-style: italic;
	}
	.empty.loading {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		font-style: normal;
	}
	.empty.error {
		color: var(--error-text, #ff8585);
		font-style: normal;
	}

	@media (max-width: 600px) {
		.row {
			grid-template-columns: 1fr;
		}
		.row-action {
			justify-content: flex-start;
		}
	}
</style>
