<!--
	Hive Engine tokens our list does not know yet, or knows with another issuer. A name on
	the list moves without a further approval, so a member picks each one.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { getAuth } from '$lib/auth/store';
	import { explain, type Problem } from '$lib/magiTransactions/problem';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import { canMend } from '$lib/magiTransactions/mend';
	import { readState } from '$lib/migrate/state';
	import Button from '$lib/ui/Button.svelte';
	import Card from '$lib/ui/Card.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import type { Desk } from './approvals';
	import { behind, reserve, type Row } from './names';
	import { Signing } from './signing.svelte';
	import SigningNotice from './SigningNotice.svelte';

	let { desk, me }: { desk: Desk; me?: string } = $props();
	const auth = $derived(getAuth()());

	let found = $state.raw<Awaited<ReturnType<typeof behind>> | null>(null);
	let trouble = $state.raw<Problem | null>(null);
	let picked = $state<string[]>([]);
	const rows = $derived([...(found?.moved ?? []), ...(found?.fresh ?? [])]);
	const chosen = $derived(rows.filter((r) => picked.includes(r.symbol)));
	const next = $derived(found ? reserve(found.list, chosen) : null);

	async function load() {
		try {
			found = await behind();
			trouble = null;
			picked = picked.filter((s) => rows.some((r) => r.symbol === s));
		} catch (err) {
			trouble = explain(err);
		}
	}

	/** What the list says of the names that are signed. */
	let asked: Row[] = [];
	const signing = new Signing<string>({
		key: () => 'names',
		read: async () => {
			if (!found) return;
			const keys = asked.map((r) => `r|${r.symbol.replaceAll('.', '').toLowerCase()}`);
			return JSON.stringify(await readState(found.list, keys.slice(0, 100)));
		},
		mark: (s) => s,
		desk: () => desk,
		who: () => ({ aioha: auth.value?.aioha, me }),
		done: load
	});
	let shown = $state('');
	let mending = $state(false);
	const flow = signing.flow;
	const busy = $derived(!!flow.busy || !!flow.sent || signing.refreshing || mending);

	async function sign() {
		if (!next || !next.count) return;
		asked = chosen.slice(0, next.count);
		shown = (await flow.look()) ?? '';
		if (shown) await signing.sign('New names', shown, next.call);
	}

	onMount(() => {
		void load();
		return signing.start();
	});
</script>

{#if trouble}
	<ProblemNotice problem={trouble} onretry={load} />
{:else if !found}
	<Spinner show label="Comparing our list with Hive Engine" />
{:else if rows.length || flow.problem || flow.sent}
	<h2>Hive Engine tokens our list lacks: {rows.length}</h2>
	<Card>
		<p>
			Their issuers cannot move them yet. A name you add moves over <b>without another approval</b>,
			so add what is a project of its own, and leave out a name that only gets around the approval.
		</p>
		<ul>
			{#each rows as r (r.symbol)}
				<li>
					<label>
						<input
							type="checkbox"
							value={r.symbol}
							bind:group={picked}
							disabled={busy || desk.mine === 'no'}
						/>
						<span>
							<a
								href={`https://he.dtools.dev/richlist/${r.symbol}`}
								target="_blank"
								rel="noopener noreferrer"><b>{r.symbol}</b></a
							>
							of
							<a href="https://peakd.com/@{r.issuer}" target="_blank" rel="noopener noreferrer"
								>@{r.issuer}</a
							>{r.was ? `, our list still says @${r.was}` : ', new'}
						</span>
					</label>
				</li>
			{/each}
		</ul>
		<SigningNotice {signing} {shown} others={desk.others} bind:busy={mending} />
		{#if desk.mine !== 'no' && !signing.waits(shown)}
			<Button
				variant={canMend(signing.flow.problem?.fix) ? 'secondary' : 'primary'}
				full
				disabled={busy || !chosen.length}
				loading={!!flow.busy}
				onclick={sign}
				>{chosen.length ? `Put ${next?.count} on the list` : 'Pick what goes on the list'}</Button
			>
		{/if}
	</Card>
{/if}

<style>
	h2 {
		margin: 0.5rem 0 0;
		font-size: 1rem;
	}
	p {
		margin: 0 0 0.75rem;
		color: var(--dash-text-secondary);
	}
	ul {
		max-height: 20rem;
		margin: 0 0 0.75rem;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}
	label {
		display: flex;
		gap: 0.6rem;
		align-items: baseline;
		padding: 0.35rem 0;
		width: auto;
		overflow-wrap: anywhere;
	}
	a {
		color: var(--dash-text-primary);
	}
</style>
