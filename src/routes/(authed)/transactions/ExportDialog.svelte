<!--
	"Export CSV" — a tax export of this account's Magi history.

	Modelled on Hive Keychain's Settings → Export transactions: pick a date
	range, press Download, get one CSV with one row per value movement. The
	differences are Magi's, not taste — see the header of $lib/tax/taxRows.ts.

	The account is not a field here, unlike Keychain's dropdown: the
	transactions page already decides whose history is on screen (`?account=`),
	and exporting anything other than the account the page is showing would be a
	second, contradictory answer to the same question.
-->
<script lang="ts">
	import Dialog from '$lib/zag/Dialog.svelte';
	import PillButton from '$lib/PillButton.svelte';
	import { Spinner } from '$lib/ui';
	import { Download } from '@lucide/svelte';
	import { getAccountNameFromDid } from '$lib/getAccountName';
	import { buildTaxExport, downloadCsv, type TaxProgress } from '$lib/tax/fetchTaxExport';
	import { formatDay, taxFileName, toCsv } from '$lib/tax/taxRows';

	let { did }: { did: string } = $props();

	const accountName = $derived(getAccountNameFromDid(did) || did);

	// ── Range ────────────────────────────────────────────────────────────────
	// Defaults to the current calendar year, the range a tax export is asked for
	// nine times in ten. Both fields can be emptied for "everything".
	const today = new Date();
	let startText = $state(formatDay(new Date(today.getFullYear(), 0, 1)));
	let endText = $state(formatDay(today));
	let includeContractAssets = $state(true);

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

	const phaseLabel: Record<TaxProgress['phase'], string> = {
		ledger: 'Reading the ledger',
		transactions: 'Filling in counterparties',
		tokens: 'Reading Magi tokens and BTC',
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
		cancelled = false;
		busy = true;
		progress = { phase: 'ledger', percent: 0, records: 0 };
		try {
			const built = await buildTaxExport({
				did,
				start,
				end,
				includeContractAssets,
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
			const parts = [`${built.rows.length.toLocaleString()} movements exported`];
			if (built.oldestUtc) parts.push(`oldest ${built.oldestUtc.slice(0, 10)}`);
			if (built.truncated) {
				parts.push(
					'⚠ the history was longer than one export can walk - the file holds the NEWEST part only, so run it again in smaller date ranges'
				);
			}
			if (built.indexerFailed) {
				parts.push(
					'⚠ the indexer did not answer, so Magi token and BTC movements are NOT in this file'
				);
			}
			result = parts.join(' · ');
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
				One CSV row per value movement in or out of <strong>{accountName}</strong> - HIVE, HBD and sHBD
				transfers, deposits, withdrawals, swap legs, stake and unstake, HBD interest, pendulum payouts,
				Magi tokens and BTC. Amounts are signed: negative left the account.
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
				Both days are included, counted in your own timezone. Empty means no limit on that side.
			</p>
			{#if datesBackwards}
				<p class="bad">The start date is after the end date.</p>
			{/if}

			<label class="check">
				<input type="checkbox" bind:checked={includeContractAssets} disabled={busy} />
				<span>
					Include Magi tokens and BTC. These live in their own contracts rather than the core
					ledger, so they come from the indexer - a node without one returns nothing, and the export
					says so instead of implying there was none.
				</span>
			</label>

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
				A long history is read 100 records at a time - the node's own cap - so a full year can take
				a minute. Leave this open while it runs. This covers Magi only, not your Hive L1 account
				(Keychain exports that one), and not ETH or USDC: the indexer records their deposits but not
				their withdrawals, and a file holding inflows alone would be wrong in the direction that
				matters.
			</p>
		</div>
	{/snippet}
</Dialog>

<style>
	/* The dialog positioner is `width: max-content`, so the width lives here and
	   has to be a DEFINITE length (see NewProposalDialog for the bug that is). */
	.body {
		box-sizing: border-box;
		width: 30rem;
		max-width: 100%;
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
	.check {
		display: flex;
		align-items: flex-start;
		width: auto;
		margin: 0;
		padding: 0;
		gap: 0.5rem;
		font-size: 0.75rem;
		line-height: 1.4;
		color: var(--dash-text-muted);
	}
	.check input {
		margin: 0.15rem 0 0;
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
