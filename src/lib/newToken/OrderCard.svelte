<!-- One new token somebody asked for and paid: where it stands, and the money if it is a no. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { getAuth } from '$lib/auth/store';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import { HELP } from '$lib/magiTransactions/problem';
	import { send } from '$lib/migrate/calls';
	import { Flow } from '$lib/migrate/flow.svelte';
	import LongWait from '$lib/migrate/LongWait.svelte';
	import Button from '$lib/ui/Button.svelte';
	import Card from '$lib/ui/Card.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import { DEX_ROUTER_CONTRACT_ID, getHbdAssetName } from '../../client';
	import { inHbd, orderMemo } from './ask';
	import { heldFor, markOf, readNewToken, TAKEN_BACK, type Mine, type NewToken } from './state';

	let {
		order,
		me,
		onagain,
		onover
	}: {
		order: Mine;
		me: string;
		/** Fill the form in with this one. */
		onagain: () => void;
		/** Nothing more to say about it. */
		onover: () => void;
	} = $props();

	const auth = $derived(getAuth()());
	const NAME = $derived(order.name.toUpperCase());
	const hbd = getHbdAssetName();

	/** What the mover holds for it, null when we cannot tell. */
	let held = $state<number | null>(null);
	/** Looks in a row at which there was no payment for it. */
	let unpaid = $state(0);

	const flow = new Flow<NewToken>({
		read: async () => {
			const [now, money] = await Promise.all([
				readNewToken(order, me),
				heldFor(order, order.since)
			]);
			held = money;
			unpaid = now.step === 'approval' && money === 0 ? unpaid + 1 : 0;
			return now;
		},
		mark: markOf,
		scope: () => `${me}:back:${orderMemo(order)}`
	});
	const t = $derived(flow.now);
	const mine = $derived(t?.why === TAKEN_BACK);

	const money = $derived(
		held === null
			? 'Everything you paid goes back to your Hive wallet by itself.'
			: held
				? `${inHbd(held)} ${hbd} are on their way back to your Hive wallet.`
				: 'Everything you paid is back in your Hive wallet.'
	);
	const TITLE = $derived({
		closed: NAME,
		none: NAME,
		approval: `${NAME} waits for magi.dao`,
		making: `Making ${NAME}`,
		declined: mine ? `You took ${NAME} back` : `magi.dao said no to ${NAME}`,
		taken: `${NAME} went to another token`,
		done: `${NAME} is on OsaSwap`,
		over: ''
	});

	async function takeBack() {
		const aioha = auth.value?.aioha;
		if (!aioha || !t) return;
		await flow.act('back', t, () =>
			send(aioha, me, {
				contract: DEX_ROUTER_CONTRACT_ID,
				action: 'decline_listing',
				payload: JSON.stringify({ name: order.name, contract: order.ask, reason: TAKEN_BACK })
			})
		);
	}

	$effect(() => {
		if (t?.step === 'over') onover();
	});

	onMount(() => {
		flow.reset();
		void flow.look();
		let n = 0;
		const timer = setInterval(() => {
			n++;
			if (flow.busy) return;
			const soon = flow.sent || flow.trouble || t?.step === 'making';
			// magi.dao takes hours or days, a payment back some minutes.
			if (soon || n % 10 === 0) void flow.look();
		}, 6000);
		return () => clearInterval(timer);
	});
</script>

{#if t && !['none', 'closed', 'over'].includes(t.step)}
	<Card title={TITLE[t.step]}>
		{#if t.step === 'approval'}
			<p>
				{#if unpaid > 2}
					There is no payment for it, so it cannot be made. Take it back and create it again.
				{:else}
					That takes a day or two, and you can close this page. After a yes it is made by itself.
					After a no, everything you paid comes back.
				{/if}
			</p>
		{:else if t.step === 'making'}
			<p>
				magi.dao said yes. Nothing more to do for you: it takes some minutes, and you can close this
				page.
			</p>
			<Spinner show label="Creating it and opening its pool" />
			<LongWait what={t.step} minutes={40} />
		{:else if t.step === 'declined'}
			<p>{mine ? '' : `"${t.why}" `}{money}</p>
		{:else if t.step === 'taken'}
			<p>magi.dao gave that name to another token. {money}</p>
		{:else}
			<p>
				It is yours. Trading starts with the first liquidity, and whoever adds it sets the price.
			</p>
		{/if}

		{#if flow.problem}
			<div class="problem"><ProblemNotice problem={flow.problem} onretry={takeBack} inline /></div>
		{/if}
		{#if flow.busy && !flow.sent}
			<Spinner show label="Confirm in your wallet" />
		{:else if flow.sent}
			<Spinner show label="Signed. Waiting for Magi to carry it out" />
		{:else if t.step === 'approval'}
			<Button variant="soft" onclick={takeBack}>Take it back</Button>
		{:else if t.step === 'done'}
			<Button variant="primary" full href={`/pools?kind=custom&add=${order.name}`}
				>Add the first liquidity</Button
			>
		{:else if t.step !== 'making'}
			<div class="buttons">
				<Button variant="soft" onclick={onagain}
					>{t.step === 'taken' ? 'Take another symbol' : 'Try again'}</Button
				>
				{#if !mine}
					<Button variant="ghost" href={HELP.href} target="_blank" rel="noopener"
						>{HELP.label}</Button
					>
				{/if}
			</div>
		{/if}
	</Card>
{:else if flow.trouble}
	<ProblemNotice problem={flow.trouble} onretry={() => flow.look()} />
{/if}

<style>
	p {
		margin: 0 0 1rem;
		overflow-wrap: anywhere;
	}
	.problem {
		margin: 0 0 12px;
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
</style>
