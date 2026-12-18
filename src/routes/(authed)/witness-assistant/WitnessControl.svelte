<!--
	Enable / disable your own witness.

	This exists because of one consensus rule: a consensus bond cannot be
	unstaked while the witness is still an electable committee candidate. On
	mainnet there is NO node-config toggle for `witness.enabled` — it is derived
	from libp2p reachability — so an on-chain `account_update` is the only way
	to take a seat out of the running, and until now OsaSwap could not send one.

	The second half of the rule is the part that catches people, so the UI says
	it rather than leaving it to be discovered: the halt also holds the bond
	while there has been ANY announcement inside the window, including the one
	that sets `enabled: false`. magid re-announces on a 24h cron AND immediately
	on every startup, with no "only if changed" guard, so a node left running
	republishes `enabled: true` and resets the clock — the window can never
	elapse while it is up.
-->
<script lang="ts">
	import { getAuth } from '$lib/auth/store';
	import HiveLogin from '$lib/auth/HiveLogin.svelte';
	import { Notice, Button, Segmented, Spinner } from '$lib/ui';
	import Card from '$lib/cards/Card.svelte';
	import OsaGlow from '$lib/osa/OsaGlow.svelte';
	import { Radio, RadioTower, PowerOff } from '@lucide/svelte';
	import {
		fetchWitnessState,
		fetchHeadHeight,
		estimateExitHalt,
		poaExitHaltBlocks,
		type WitnessState,
		type ExitHaltEstimate
	} from '$lib/witness/control/witnessState';
	import {
		fetchWitnessAccountMetadata,
		getWitnessToggleOp,
		WitnessToggleError
	} from '$lib/witness/control/witnessToggle';
	import { executeTx } from '$lib/magiTransactions/hive';
	import { awaitL2Result } from '$lib/magiTransactions/l2Result';

	const auth = $derived(getAuth()());
	const username = $derived(auth.value?.username);

	let witness = $state<WitnessState | null>(null);
	let head = $state<number | null>(null);
	let loading = $state(true);
	/** The read failed, as opposed to "this account is not a witness". */
	let readFailed = $state(false);

	/** What the reader has selected, which may differ from what is on chain
	 *  until they press the button. */
	let choice = $state<'enabled' | 'disabled'>('enabled');
	let busy = $state(false);
	let error = $state('');
	let status = $state('');
	/** Set after a disable lands, so the shutdown instruction stays on screen
	 *  instead of vanishing with the status line. */
	let justDisabled = $state(false);

	const halt = $derived<ExitHaltEstimate>(estimateExitHalt(witness, head));
	const onChain = $derived(witness?.enabled === true ? 'enabled' : 'disabled');
	const isWitness = $derived(witness?.registered === true);
	const dirty = $derived(isWitness && choice !== onChain);

	async function refresh() {
		if (!username) return;
		loading = true;
		const [w, h] = await Promise.all([fetchWitnessState(username), fetchHeadHeight()]);
		readFailed = w === null;
		witness = w;
		head = h;
		// Only follow the chain while the reader has not made a choice of their
		// own, so a refresh mid-edit cannot silently undo their selection.
		if (!busy && !dirty) choice = w?.enabled === true ? 'enabled' : 'disabled';
		loading = false;
	}

	$effect(() => {
		if (username) refresh();
	});

	const dateFmt = new Intl.DateTimeFormat(undefined, {
		dateStyle: 'medium',
		timeStyle: 'short'
	});
	/** The earliest the silence window can run out, counted from the LAST
	 *  announcement — not from now. Phrased as "about" everywhere it is shown:
	 *  the real release also waits for an election to stamp the exit height. */
	const silentUntilText = $derived(
		halt.silentUntil
			? dateFmt.format(halt.silentUntil)
			: 'about three days from the last announcement'
	);

	async function apply() {
		if (!username || !auth.value?.aioha) return;
		const target = choice === 'enabled';
		busy = true;
		error = '';
		status = '';
		justDisabled = false;
		try {
			status = 'Reading your announcement from Hive…';
			// Read-modify-write against the LIVE metadata. Everything but the one
			// boolean has to survive: without the BLS proof-of-possession, the
			// peer id proof and the `vsc.network` service tag, the node is
			// de-registered rather than disabled.
			const { metadata, memoKey } = await fetchWitnessAccountMetadata(username);
			const op = getWitnessToggleOp(username, metadata, memoKey, target);
			status = 'Waiting for Hive wallet approval…';
			const res = await executeTx(auth.value.aioha, [op]);
			if (!res.success) {
				error = res.error || 'The broadcast was rejected.';
				return;
			}
			status = 'Broadcast. Waiting for the Magi node to pick it up…';
			// `account_update` is an L1 op the Magi node ingests; it has no L2
			// transaction of its own to fail, so a pending result here is the
			// normal outcome and must not read as an error.
			const l2 = await awaitL2Result(res.result as string, { timeoutMs: 30_000 });
			if (l2.state === 'failed') {
				error = l2.error;
				return;
			}
			status = target ? 'Witness enabled.' : 'Witness disabled.';
			justDisabled = !target;
			await refresh();
		} catch (e) {
			error =
				e instanceof WitnessToggleError
					? e.message
					: e instanceof Error
						? e.message
						: 'Something went wrong.';
		} finally {
			busy = false;
		}
	}
</script>

<OsaGlow>
	<Card>
		<div class="head">
			<h2><RadioTower size={18} aria-hidden="true" /> Witness status</h2>
			{#if isWitness}
				<span class={['badge', onChain]}>
					<Radio size={13} aria-hidden="true" />
					{onChain === 'enabled' ? 'Enabled' : 'Disabled'}
				</span>
			{/if}
		</div>

		{#if !username}
			<Notice tone="warn" title="Connect a Hive wallet to manage your witness.">
				{#snippet actions()}<HiveLogin label="Connect Hive wallet" />{/snippet}
			</Notice>
		{:else if loading && witness === null}
			<div class="loading"><Spinner /></div>
		{:else if readFailed}
			<div class="stack">
				<Notice tone="error" title="Couldn't read your witness registration">
					The Magi node didn't answer. Nothing has changed on chain.
				</Notice>
				<div><Button variant="secondary" onclick={refresh}>Try again</Button></div>
			</div>
		{:else if !isWitness}
			<Notice tone="info" title="@{username} has no witness announcement">
				This control enables and disables an announced VSC node. Run magid and let it announce
				first; there is nothing to toggle until then.
			</Notice>
		{:else}
			<div class="stack">
				<p class="lead">
					Disabling takes your seat out of the running for the committee. It is the first step of
					getting a consensus bond back - the chain refuses to unstake one while the witness can
					still be elected.
				</p>

				<Segmented
					items={[
						{ value: 'enabled', label: 'Enabled', hint: 'Electable for the committee' },
						{ value: 'disabled', label: 'Disabled', hint: 'Not electable; bond can be released' }
					]}
					bind:value={choice}
					ariaLabel="Witness enabled"
					disabled={busy}
				/>

				{#if choice === 'disabled' && onChain === 'enabled'}
					<!-- Shown BEFORE broadcasting, not only after: the node has to be
				     stopped for this to achieve anything, and someone who learns
				     that afterwards has already restarted the 3-day clock. -->
					<Notice tone="warn" title="Stop the node too - disabling alone is not enough">
						magid re-announces every 24 hours and again the moment it starts, and on mainnet it
						derives <code>enabled</code> from its own reachability. A node left running will
						republish
						<code>enabled: true</code> and reset the clock, so the window can never elapse while it is
						up.
					</Notice>
				{/if}

				{#if error}
					<Notice tone="error" title="The chain refused this">{error}</Notice>
				{/if}

				{#if justDisabled}
					<Notice
						tone="warn"
						title="Now shut the node down - keep it off until about {silentUntilText}"
					>
						Stop magid now and leave it stopped. The exit halt holds your bond while the chain has
						seen <em>any</em> announcement from you inside the last {poaExitHaltBlocks().toLocaleString()}
						blocks - including the one you just sent - so a single restart puts the full wait back on
						the clock.
					</Notice>
					<p class="reassure">
						Being offline is not slashable. Only double block signing and invalid block proposals
						are; downtime costs you block rewards until the next election drops the seat, nothing
						more.
					</p>
				{:else if onChain === 'disabled'}
					{#if halt.windowElapsed}
						<Notice tone="success" title="The silence window has passed">
							No announcement has been seen for a full window, so the exit halt should no longer
							hold your bond. Unstaking still waits five elections after that.
						</Notice>
					{:else}
						<Notice tone="warn" title="Keep the node off until about {silentUntilText}">
							Your witness is disabled, but it announced recently - block
							{witness?.height?.toLocaleString() ?? '-'}, about
							{halt.blocksRemaining?.toLocaleString() ?? '-'} blocks ago by the window's reckoning. The
							bond stays locked until the chain has seen nothing from you for
							{poaExitHaltBlocks().toLocaleString()} blocks.
						</Notice>
					{/if}
				{/if}

				<div class="actions">
					<Button variant="primary" disabled={!dirty || busy} loading={busy} onclick={apply}>
						{#if choice === 'disabled'}
							<PowerOff size={16} aria-hidden="true" /> Disable witness
						{:else}
							<Radio size={16} aria-hidden="true" /> Enable witness
						{/if}
					</Button>
					{#if status && !error}<span class="status">{status}</span>{/if}
				</div>

				{#if witness?.height != null}
					<p class="meta">
						Last announced at Hive block {witness.height.toLocaleString()}.
						{#if head != null}Chain head {head.toLocaleString()}.{/if}
					</p>
				{/if}
			</div>
		{/if}
	</Card>
</OsaGlow>

<style lang="scss">
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		flex-wrap: wrap;
		margin-bottom: 0.75rem;
	}
	h2 {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin: 0;
		font-size: 1rem;
		font-weight: 700;
		color: var(--dash-text-primary);
	}
	.badge {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.2rem 0.6rem;
		border-radius: 999px;
		font-size: 0.78rem;
		font-weight: 600;
		border: 1px solid transparent;
	}
	.badge.enabled {
		color: #6ee7b7;
		background: rgba(16, 185, 129, 0.12);
		border-color: rgba(16, 185, 129, 0.35);
	}
	.badge.disabled {
		color: var(--alt-tx-2, #9ca3af);
		background: rgba(148, 163, 184, 0.12);
		border-color: rgba(148, 163, 184, 0.3);
	}
	.lead {
		margin: 0;
		font-size: 0.9rem;
		line-height: 1.45;
		color: var(--dash-text-secondary);
	}
	/* `Card` lays its children out as a grid, which would stretch each block
	   into an equal-height row. A single flow child keeps every notice at its
	   own height. */
	.stack {
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
		min-width: 0;
	}
	.actions {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
	}
	.status {
		font-size: 0.85rem;
		color: var(--dash-accent-purple);
	}
	.reassure,
	.meta {
		margin: 0;
		font-size: 0.8rem;
		line-height: 1.45;
		color: var(--dash-text-muted, var(--alt-mut));
	}
	code {
		font-family: 'Noto Sans Mono Variable', monospace;
		font-size: 0.85em;
	}
</style>
