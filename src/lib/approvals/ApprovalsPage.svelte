<!--
	For the members of magi.dao: which tokens ask to be traded on OsaSwap, what is known of
	them, and yes or no. Anybody can read it, only a member gets buttons.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { openConnect } from '$lib/auth/connectModal';
	import { getAuth } from '$lib/auth/store';
	import { explain, type Problem } from '$lib/magiTransactions/problem';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import Button from '$lib/ui/Button.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import PageHeader from '$lib/ui/PageHeader.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import { deskOf, fetchAsked, type Asked, type Desk } from './approvals';
	import AskedCard from './AskedCard.svelte';
	import NamesCard from './NamesCard.svelte';

	const auth = $derived(getAuth()());
	const me = $derived(auth.value?.username);

	let desk = $state.raw<Desk | null>(null);
	let rows = $state.raw<Asked[] | null>(null);
	let more = $state(0);
	let trouble = $state.raw<Problem | null>(null);

	/** Part of a name, to get at the ones that are not shown. */
	let part = $state('');

	async function load() {
		const [account, wanted] = [me, part];
		try {
			const [d, found] = await Promise.all([deskOf(account), fetchAsked(wanted)]);
			if (account !== me || wanted !== part) return;
			[desk, rows, more, trouble] = [d, found.rows, found.more, null];
		} catch (err) {
			if (account === me) trouble = explain(err);
		}
	}
	$effect(() => {
		void me;
		desk = null;
		untrack(() => void load());
	});
	onMount(() => {
		const timer = setInterval(load, 30_000);
		return () => clearInterval(timer);
	});

	const groups = $derived([
		{
			title: 'Waiting',
			rows: rows?.filter((r) => r.state === 'pending' || r.state === 'making') ?? []
		},
		{ title: 'Declined', rows: rows?.filter((r) => r.state === 'declined') ?? [] },
		{
			title: 'On OsaSwap',
			rows: rows?.filter((r) => r.state === 'live' || r.state === 'suspended') ?? []
		}
	]);
</script>

<PageHeader
	title="Tokens waiting for approval"
	subtitle="What owners listed themselves, and what magi.dao says to it."
	spacing="page"
/>

<div class="stack">
	{#if trouble}<ProblemNotice problem={trouble} onretry={load} />{/if}

	{#if desk && desk.mine === 'no'}
		<Notice
			title={me
				? `@${me} cannot sign for @${desk.owner}.`
				: `Only members of @${desk.owner} can answer.`}
		>
			You can read what is waiting. To approve or decline, connect an account that signs for @{desk.owner}.
			{#snippet actions()}
				{#if !me}<Button variant="soft" onclick={() => openConnect()}>Connect</Button>{/if}
			{/snippet}
		</Notice>
	{:else if desk?.mine === 'shared'}
		<Notice title={`An answer of @${desk.owner} needs a second signature.`}>
			You sign first. Keychain then asks {desk.others.map((o) => `@${o}`).join(' and ')}, and it
			goes out with the next signature. They have 24 hours and need Multisig switched on in the
			settings of their Keychain.
		</Notice>
	{/if}

	{#if !rows || !desk}
		{#if !trouble}<Spinner show label="Asking Magi" />{/if}
	{:else}
		{#if more || part}
			<label>
				Find a token
				<input
					type="search"
					bind:value={part}
					oninput={load}
					autocomplete="off"
					spellcheck="false"
				/>
			</label>
		{/if}
		{#each groups as g (g.title)}
			{#if g.rows.length || g.title === 'Waiting'}
				<h2>{g.title}{g.rows.length ? `: ${g.rows.length}` : ''}</h2>
				{#each g.rows as a (a.name + a.token)}
					<AskedCard {a} {desk} {me} onchange={load} />
				{:else}
					<p>{part ? `Nothing with "${part}" is waiting.` : 'Nothing is waiting.'}</p>
				{/each}
			{/if}
		{/each}
		{#if more}
			<p>
				And {more} more. The ones that wait longest are shown first. Search for another one above.
			</p>
		{/if}
		<NamesCard {desk} {me} />
	{/if}
</div>

<style>
	.stack {
		line-height: 1.45;
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}
	h2 {
		margin: 0.5rem 0 0;
		font-size: 1rem;
	}
	p {
		margin: 0;
		color: var(--dash-text-secondary);
	}
	label {
		display: block;
		width: 100%;
		margin: 0;
	}
	input {
		display: block;
		box-sizing: border-box;
		width: 100%;
		max-width: none;
		margin-top: 0.35rem;
		padding: 0.6rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 0.6rem;
		background: transparent;
		color: var(--dash-text-primary);
		font: inherit;
	}
</style>
