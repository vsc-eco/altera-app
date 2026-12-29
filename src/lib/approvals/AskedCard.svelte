<!-- One token that asked, with the facts to decide by. -->
<script lang="ts">
	import { canMend } from '$lib/magiTransactions/mend';
	import { onMount } from 'svelte';
	import { getAuth } from '$lib/auth/store';
	import type { Call } from '$lib/magiTransactions/contractCalls';
	import { formatUnits } from '$lib/pools/listing';
	import Button from '$lib/ui/Button.svelte';
	import Card from '$lib/ui/Card.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import StatRow from '$lib/ui/StatRow.svelte';
	import {
		approve,
		decline,
		fetchOne,
		markOf,
		MAX_REASON,
		reasonProblem,
		suspend,
		type Asked,
		type Desk
	} from './approvals';
	import { Signing } from './signing.svelte';
	import SigningNotice from './SigningNotice.svelte';

	let {
		a,
		desk,
		me,
		onchange
	}: { a: Asked; desk: Desk; me?: string; onchange: () => Promise<void> } = $props();

	const auth = $derived(getAuth()());
	const NAME = $derived(a.name.toUpperCase());
	let saying = $state(false);
	let reason = $state('');
	const wrong = $derived(reasonProblem(reason));

	const signing = new Signing<Asked>({
		key: () => `${a.name}:${a.token}`,
		read: () => fetchOne(a.name, a.token),
		mark: markOf,
		desk: () => desk,
		who: () => ({ aioha: auth.value?.aioha, me }),
		done: () => onchange()
	});
	onMount(() => signing.start());
	const flow = signing.flow;
	let mending = $state(false);
	const busy = $derived(!!flow.busy || !!flow.sent || signing.refreshing || mending);
	const waits = $derived(signing.waits(a));
	const sign = (what: string, call: Call) => signing.sign(what, a, call);
</script>

<Card title={a.title && a.title !== NAME ? `${NAME} (${a.title})` : NAME}>
	{#if a.bigCoin}
		<Notice tone="warn" title={`${NAME} is on our list of large and wrapped coins.`}>
			Approve it only if this token has a right to that name.
		</Notice>
	{/if}
	{#if a.facts}
		<StatRow
			label="Comes from"
			value={a.facts.migrated ? 'Hive Engine, with its holders' : 'New, made on Magi'}
		/>
		<StatRow label={a.facts.migrated ? 'Issuer' : 'Made by'} value={`@${a.facts.owner}`} />
		<StatRow label="Exists" value={formatUnits(a.facts.supply, a.facts.decimals)} />
		<StatRow
			label="The owner can still make"
			value={a.facts.mintable > 0n ? formatUnits(a.facts.mintable, a.facts.decimals) : 'None'}
		/>
	{:else}
		<p>The token contract cannot be read right now. It is asked again by itself.</p>
	{/if}
	<StatRow label="Contract" value={a.token} />
	{#if a.state === 'declined'}<p>The answer was no: "{a.reason}"</p>{/if}
	{#if a.state === 'suspended'}<p>Swaps and deposits are stopped. Taking money out works.</p>{/if}
	<p>
		{#if a.facts}
			<a href="https://peakd.com/@{a.facts.owner}" target="_blank" rel="noopener noreferrer"
				>Who is @{a.facts.owner}?</a
			>
		{/if}
		{#if a.heSymbol}
			<a
				href="https://he.dtools.dev/richlist/{encodeURIComponent(a.heSymbol)}"
				target="_blank"
				rel="noopener noreferrer">On Hive Engine</a
			>
		{/if}
	</p>

	<SigningNotice {signing} shown={a} others={desk.others} bind:busy={mending} />

	{#if desk.mine !== 'no' && !waits}
		{#if saying}
			<label>
				Why not? The owner reads this, in public.
				<textarea bind:value={reason} rows="3" maxlength={MAX_REASON} disabled={busy}></textarea>
			</label>
			{#if reason && wrong}<p class="wrong">{wrong}</p>{/if}
			<div class="buttons">
				<Button
					variant={canMend(signing.flow.problem?.fix) ? 'secondary' : 'primary'}
					full
					disabled={busy || !!wrong}
					loading={!!flow.busy}
					onclick={() => sign('Decline', decline(a, reason))}>Decline {NAME}</Button
				>
				<Button variant="ghost" disabled={busy} onclick={() => (saying = false)}>Back</Button>
			</div>
		{:else}
			<div class="buttons">
				{#if a.state === 'pending' || a.state === 'declined'}
					<Button
						variant={canMend(signing.flow.problem?.fix) ? 'secondary' : 'primary'}
						full
						disabled={busy || !a.facts}
						loading={flow.busy === 'Approve'}
						onclick={() => sign('Approve', approve(a))}>Approve {NAME}</Button
					>
				{/if}
				{#if a.state === 'pending'}
					<Button variant="soft" disabled={busy} onclick={() => (saying = true)}>Decline</Button>
				{:else if a.state === 'live'}
					<Button
						variant="soft"
						disabled={busy}
						loading={!!flow.busy}
						onclick={() => sign('Stop swaps', suspend(a, true))}>Stop swaps of {NAME}</Button
					>
				{:else if a.state === 'suspended'}
					<Button
						variant="soft"
						disabled={busy}
						loading={!!flow.busy}
						onclick={() => sign('Allow swaps', suspend(a, false))}>Allow swaps of {NAME}</Button
					>
				{/if}
			</div>
		{/if}
	{/if}
</Card>

<style>
	p {
		margin: 0.5rem 0;
		color: var(--dash-text-secondary);
		overflow-wrap: anywhere;
	}
	a {
		margin-right: 1rem;
		color: var(--dash-text-primary);
	}
	label {
		display: block;
		width: 100%;
		margin: 0.75rem 0 0.25rem;
	}
	textarea {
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
	.wrong {
		color: var(--dash-accent-amber, #e0a94a);
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}
</style>
