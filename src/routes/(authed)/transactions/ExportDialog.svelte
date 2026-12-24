<!--
	"Export" — a tax export of this account's history on Magi, Hive L1 and Hive
	Engine, in one file.

	Modelled on Hive Keychain's Settings → Export transactions: pick a date
	range, press Download, get one CSV with one row per value movement. The
	differences are Magi's, not taste — see the header of $lib/tax/taxRows.ts.
	Hive and Hive Engine are in the same file on purpose: nobody should have to
	run three exports and stitch them together for one tax year.

	The account is not a field here, unlike Keychain's dropdown: the
	transactions page already decides whose history is on screen (`?account=`),
	and exporting anything other than the account the page is showing would be a
	second, contradictory answer to the same question.
-->
<script lang="ts">
	import Dialog from '$lib/zag/Dialog.svelte';
	import PillButton from '$lib/PillButton.svelte';
	import { Hint, Spinner } from '$lib/ui';
	import { Download } from '@lucide/svelte';
	import { getAccountNameFromDid } from '$lib/getAccountName';
	import {
		buildTaxExport,
		downloadCsv,
		hiveAccountOf,
		type TaxProgress
	} from '$lib/tax/fetchTaxExport';
	import { formatDay, taxFileName, toCsv } from '$lib/tax/taxRows';

	let { did }: { did: string } = $props();

	const accountName = $derived(getAccountNameFromDid(did) || did);
	/**
	 * The Hive account behind this DID, if there is one.
	 *
	 * An Ethereum or Bitcoin DID has no Hive L1 and no Hive Engine history at
	 * all, so those two options are not offered rather than offered and empty.
	 */
	const hiveAccount = $derived(hiveAccountOf(did));

	// ── Range ────────────────────────────────────────────────────────────────
	// Defaults to the current calendar year, the range a tax export is asked for
	// nine times in ten. Both fields can be emptied for "everything".
	const today = new Date();
	let startText = $state(formatDay(new Date(today.getFullYear(), 0, 1)));
	let endText = $state(formatDay(today));
	// All three on by default: the point of one export is that nobody has to run
	// this, Keychain's and a Hive Engine tool and stitch the three together.
	let includeContractAssets = $state(true);
	let includeHive = $state(true);
	let includeHiveEngine = $state(true);

	/** `YYYY-MM-DD` → local midnight, the day's first instant. */
	function startOfDay(text: string): Date | null {
		const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
		if (!m) return null;
		return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
	}
	/** `YYYY-MM-DD` → local 23:59:59.999, so the end day is INCLUDED. */
	function endOfDay(text: string): Date | null {
		const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
		if (!m) return null;
		return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
	}

	const start = $derived(startOfDay(startText));
	const end = $derived(endOfDay(endText));
	const datesBackwards = $derived(!!start && !!end && start.getTime() > end.getTime());

	function thisYear() {
		const now = new Date();
		startText = formatDay(new Date(now.getFullYear(), 0, 1));
		endText = formatDay(now);
	}
	function lastYear() {
		const y = new Date().getFullYear() - 1;
		startText = formatDay(new Date(y, 0, 1));
		endText = formatDay(new Date(y, 11, 31));
	}
	function allTime() {
		startText = '';
		endText = '';
	}

	// ── Running ──────────────────────────────────────────────────────────────
	let busy = $state(false);
	let cancelled = $state(false);
	let progress = $state<TaxProgress | null>(null);
	let error = $state('');
	let result = $state('');
	let warnings = $state<string[]>([]);

	const phaseLabel: Record<TaxProgress['phase'], string> = {
		ledger: 'Reading the Magi ledger',
		transactions: 'Filling in counterparties',
		tokens: 'Reading Magi tokens and BTC',
		hive: 'Reading Hive',
		'hive-engine': 'Reading Hive Engine',
		done: 'Done'
	};

	async function download() {
		if (busy || !did) return;
		if (datesBackwards) {
			error = 'The start date is after the end date.';
			return;
		}
		error = '';
		result = '';
		warnings = [];
		cancelled = false;
		busy = true;
		progress = { phase: 'ledger', percent: 0, records: 0 };
		try {
			const built = await buildTaxExport({
				did,
				start,
				end,
				includeContractAssets,
				includeHive,
				includeHiveEngine,
				onProgress: (p) => (progress = p),
				isCancelled: () => cancelled
			});
			if (cancelled) {
				result = 'Stopped. Nothing was downloaded.';
				return;
			}
			if (built.rows.length === 0) {
				// Still a file: an empty range is an answer, and a tax ledger with
				// a proven-empty year in it is worth keeping.
				error =
					'No movements in that range. Widen the dates, or use "All time" to check the whole history.';
				return;
			}
			downloadCsv(toCsv(built.rows), taxFileName(accountName, start, end));
			// A plain record, not a Map: svelte/prefer-svelte-reactivity flags every
			// mutable Map in a component, and this one is a local tally, not state.
			const byNetwork: Record<string, number> = {};
			for (const row of built.rows) byNetwork[row.network] = (byNetwork[row.network] ?? 0) + 1;
			const parts = [`${built.rows.length.toLocaleString()} movements exported`];
			parts.push(
				Object.entries(byNetwork)
					.map(([net, n]) => `${net} ${n.toLocaleString()}`)
					.join(', ')
			);
			if (built.oldestUtc) parts.push(`oldest ${built.oldestUtc.slice(0, 10)}`);
			result = parts.join(' · ');
			// Every shortfall, in the words of whatever could not be read in full.
			warnings = built.warnings;
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			busy = false;
			progress = null;
		}
	}
</script>

<Dialog>
	<!-- Bare content, not a `children` snippet: Dialog renders it as the trigger
	     pill either way, and an explicit snippet is what
	     svelte/no-useless-children-snippet flags. -->
	<Download size={15} /> Export
	{#snippet title()}
		Export for tax
	{/snippet}
	{#snippet content()}
		<div class="body">
			<p class="lead">
				One row per value movement in or out of <strong>{accountName}</strong>, across every ledger
				it has.
				<Hint
					label="About the file"
					text="Plain CSV, newest first, one row per movement. Amounts are signed - negative left the account - and a Network column says which chain each row came from. Opens in Excel, Numbers or any tax tool."
				/>
			</p>

			<div class="presets">
				<button type="button" class="chip" onclick={thisYear} disabled={busy}>This year</button>
				<button type="button" class="chip" onclick={lastYear} disabled={busy}>Last year</button>
				<button type="button" class="chip" onclick={allTime} disabled={busy}>All time</button>
			</div>

			<div class="dates">
				<label>
					<span>From</span>
					<input type="date" bind:value={startText} disabled={busy} max={endText || undefined} />
				</label>
				<label>
					<span>To</span>
					<input type="date" bind:value={endText} disabled={busy} min={startText || undefined} />
				</label>
			</div>
			<p class="hint">
				Both days included, your own timezone.
				<Hint
					label="About the dates"
					text="Leave a date empty for no limit on that side - an empty From means the beginning of the account's history."
				/>
			</p>
			{#if datesBackwards}
				<p class="bad">The start date is after the end date.</p>
			{/if}

			<fieldset class="sources" disabled={busy}>
				<legend>Include</legend>
				<label class="check">
					<input type="checkbox" checked disabled />
					<span>
						Magi <em>(always)</em>
						<Hint
							label="About Magi rows"
							text="HIVE, HBD and sHBD transfers, deposits, withdrawals, swap and LP legs, stake and unstake, HBD interest and pendulum payouts. Always on: it is this page's own ledger."
						/>
					</span>
				</label>
				<label class="check">
					<input type="checkbox" bind:checked={includeContractAssets} />
					<span>
						Magi tokens and BTC
						<Hint
							label="About Magi tokens and BTC"
							text="Token mints, burns and transfers, and BTC deposits, transfers and unmaps. These live in their own contracts rather than the core ledger, so they come from the indexer. A node without one returns nothing, and the export says so instead of implying there was none."
						/>
					</span>
				</label>
				{#if hiveAccount}
					<label class="check">
						<input type="checkbox" bind:checked={includeHive} />
						<span>
							Hive
							<Hint
								label="About Hive rows"
								text="The L1 account's own history: transfers, power-up and power-down, savings interest, conversions, market fills, recurrent transfers and reward claims - the same operations Hive Keychain's own export writes."
							/>
						</span>
					</label>
					<label class="check">
						<input type="checkbox" bind:checked={includeHiveEngine} />
						<span>
							Hive Engine
							<Hint
								label="About Hive Engine rows"
								text="Token transfers and stakes, and author, curation and beneficiary rewards on the side chain. Curation is paid per vote per token, so an active poster's year can be tens of thousands of rows and take a while."
							/>
						</span>
					</label>
				{:else}
					<p class="hint">
						Hive and Hive Engine need a Hive account; this one is an Ethereum or Bitcoin address.
					</p>
				{/if}
			</fieldset>

			{#if busy && progress}
				<div class="progress" role="status" aria-live="polite">
					<div class="bar"><div class="fill" style="width: {progress.percent}%"></div></div>
					<p>
						{phaseLabel[progress.phase]} - {progress.percent}%
						{#if progress.records > 0}
							· {progress.records.toLocaleString()} movements so far
						{/if}
					</p>
				</div>
			{/if}

			{#if error}<p class="bad">{error}</p>{/if}
			{#if result}<p class="good">{result}</p>{/if}
			{#each warnings as warning (warning)}
				<p class="warn">⚠ {warning}</p>
			{/each}

			<div class="actions">
				{#if busy}
					<PillButton styleType="outline" onclick={() => (cancelled = true)}>Stop</PillButton>
				{/if}
				<PillButton
					styleType="invert"
					theme="primary"
					disabled={busy || datesBackwards}
					onclick={download}
				>
					{#if busy}
						<Spinner size={15} inline label="Loading" /> Exporting…
					{:else}
						Download CSV
					{/if}
				</PillButton>
			</div>

			<p class="hint">
				A full year can take a minute. Leave this open while it runs.
				<Hint
					label="About the wait, and what is left out"
					text="The node serves 100 ledger records at a time and Hive Engine 500, so a long history is many round trips. ETH and USDC are not in the file: the indexer records their deposits but not their withdrawals, and a file holding inflows alone would be wrong in the direction that matters."
				/>
			</p>
		</div>
	{/snippet}
</Dialog>

<style>
	/* The dialog positioner is `width: max-content`, so the width lives here and
	   has to be a DEFINITE length (see NewProposalDialog for the bug that is). */
	.body {
		box-sizing: border-box;
		/* `max-width: 100%` is NOT enough: the positioner is `width: max-content`,
		   so 100% resolves against this very width and a phone scrolls sideways.
		   The viewport is the only honest bound here (1.25rem of card padding
		   each side, 0.5rem of positioner padding each side). */
		width: min(30rem, calc(100vw - 4.75rem));
		/* `Hint` paints from the redesign's `--alt-*` tokens, which live on
		   `.alt-root`. This dialog is portalled out of it, so its (?) would fall
		   back to white-on-white in the light theme. Map them to this page's own
		   palette; custom properties still inherit into a popover, which sits in
		   the top layer but stays here in the DOM. */
		--alt-card-border: var(--dash-card-border);
		--alt-chip: var(--dash-chip);
		--alt-tx: var(--dash-text-primary);
		--alt-tx-2: var(--dash-text-secondary);
		--alt-modal: var(--dash-modal-bg);
		--alt-accent: var(--dash-accent-purple);
		--alt-acc-soft: var(--dash-accent-purple-light);
		--alt-acc-tx: #fff;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}
	.lead {
		margin: -0.5rem 0 0;
		line-height: 1.45;
		font-size: 0.8rem;
		color: var(--dash-text-secondary);
	}
	.hint {
		margin: -0.35rem 0 0;
		font-size: 0.72rem;
		line-height: 1.4;
		color: var(--dash-text-muted);
	}
	.presets {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.chip {
		font: inherit;
		font-size: 0.75rem;
		padding: 0.3rem 0.7rem;
		border-radius: 999px;
		border: 1px solid var(--dash-card-border);
		background: var(--dash-chip);
		color: var(--dash-text-secondary);
		cursor: pointer;
	}
	.chip:hover:not(:disabled) {
		color: var(--dash-text-primary);
		background: var(--dash-chip-hover);
	}
	.chip:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.dates {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem;
	}
	/* `base.scss` makes every `label` a max-content centred row; these are
	   columns that share the dialog's width. */
	.dates label {
		display: flex;
		flex: 1 1 10rem;
		flex-direction: column;
		align-items: stretch;
		width: auto;
		min-width: 0;
		margin: 0;
		padding: 0;
		gap: 0.25rem;
	}
	.dates span {
		font-size: 0.75rem;
		color: var(--dash-text-secondary);
	}
	.dates input {
		box-sizing: border-box;
		width: 100%;
		font: inherit;
		font-size: 0.85rem;
		padding: 0.45rem 0.6rem;
		border-radius: 10px;
		border: 1px solid var(--dash-input-border, var(--dash-card-border));
		background: var(--dash-swap-field-bg, var(--dash-chip));
		color: var(--dash-text-primary);
	}
	.sources {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin: 0;
		padding: 0.6rem 0.75rem 0.75rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 12px;
		min-width: 0;
	}
	.sources legend {
		padding: 0 0.35rem;
		font-size: 0.72rem;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--dash-text-muted);
	}
	.sources:disabled {
		opacity: 0.6;
	}
	.sources .hint {
		margin: 0;
	}
	.warn {
		margin: 0;
		font-size: 0.75rem;
		line-height: 1.4;
		color: var(--dash-warning, #e8b339);
	}
	/* One short name per source now, with the detail behind its (?) — so these
	   are a row of names, not four paragraphs on a phone. */
	.check {
		display: flex;
		align-items: center;
		width: auto;
		margin: 0;
		padding: 0;
		gap: 0.5rem;
		font-size: 0.82rem;
		line-height: 1.4;
		color: var(--dash-text-secondary);
		cursor: pointer;
	}
	.check span {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.check em {
		font-style: normal;
		font-size: 0.72rem;
		color: var(--dash-text-muted);
	}
	.check input {
		margin: 0;
		flex: none;
	}
	.progress .bar {
		height: 0.4rem;
		border-radius: 999px;
		background: var(--dash-card-border);
		overflow: hidden;
	}
	.progress .fill {
		height: 100%;
		background: var(--dash-accent-purple, #6f6af8);
		transition: width 200ms ease;
	}
	.progress p {
		margin: 0.4rem 0 0;
		font-size: 0.75rem;
		color: var(--dash-text-secondary);
	}
	.bad {
		margin: 0;
		font-size: 0.78rem;
		line-height: 1.4;
		color: var(--dash-negative, #ff6b6b);
	}
	.good {
		margin: 0;
		font-size: 0.78rem;
		line-height: 1.4;
		color: var(--dash-text-primary);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 0.5rem;
	}
</style>
