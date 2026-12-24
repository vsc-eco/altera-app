<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { getAuth } from '$lib/auth/store';
	import { sendCalls } from '$lib/magiTransactions/contractCalls';
	import { awaitL2Result } from '$lib/magiTransactions/l2Result';
	import { callFor, DEPLOY_FEE, deployBuild } from '$lib/migrate/calls';
	import { filesOpen } from '$lib/migrate/files';
	import { fetchTokenFacts } from '$lib/pools/listing';
	import StakeDialog, { type StakeToken } from '$lib/staking/StakeDialog.svelte';
	import { fetchStaking } from '$lib/staking/staking';
	import Button from '$lib/ui/Button.svelte';
	import Card from '$lib/ui/Card.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import PageHeader from '$lib/ui/PageHeader.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import { getHbdAssetName } from '../../client';
	import {
		nameProblem,
		NEW,
		ownTokens,
		readNewToken,
		setUp,
		type Form,
		type NewToken,
		type Own,
		type Step
	} from './state';

	const auth = $derived(getAuth()());
	const me = $derived(auth.value?.aioha ? auth.value.username : undefined);
	const hbd = getHbdAssetName();

	let tokens = $state.raw<Own[] | null>(null);
	/** One of `tokens`, or null: a new one. */
	let own = $state.raw<Own | null>(null);
	let t = $state.raw<NewToken | null>(null);
	let form = $state<Form>({ symbol: '', name: '', decimals: '3', max: '', now: '' });
	let nameNote = $state('');
	let busy = $state(false);
	/** Has the picked token staking? Null while that is not known. */
	let staked = $state<boolean | null>(null);
	let staking = $state<StakeToken | null>(null);
	/** Of what was signed, and of the last look at the chain, which mends itself. */
	let error = $state('');
	let trouble = $state('');

	const STEPS: Array<{ title: string; at: Step[] }> = [
		{ title: 'Create the token contract', at: ['deploy_token'] },
		{ title: 'Set the name and the amounts', at: ['init_token'] },
		{ title: 'Ask for the listing', at: ['list_token'] },
		{ title: 'magi.dao approves the name', at: ['approval'] },
		{ title: 'Create the pool', at: ['deploy_pool'] },
		{ title: 'Set up the pool', at: ['init_pool'] },
		{ title: 'List the pool', at: ['list_pool'] }
	];
	const current = $derived(
		t?.step === 'done' ? STEPS.length : STEPS.findIndex((s) => t && s.at.includes(t.step))
	);
	const BUTTON: Partial<Record<Step, string>> = {
		deploy_token: `Create the token contract (${DEPLOY_FEE} ${hbd})`,
		init_token: 'Set up the token',
		list_token: 'Ask for the listing',
		deploy_pool: `Create the pool (${DEPLOY_FEE} ${hbd})`,
		init_pool: 'Set up the pool',
		list_pool: 'List the pool'
	};
	const TEXT: Partial<Record<Step, string>> = {
		closed: 'Listing new tokens is not open yet.',
		deploy_token: `You own the contract. Nobody can stop its transfers, you included. It costs ${DEPLOY_FEE} ${hbd} now, and ${DEPLOY_FEE} ${hbd} for the pool once magi.dao has said yes, both from your Hive wallet.`,
		init_token: 'The contract is there. This gives it its name for good.',
		list_token: 'This asks magi.dao to let the token onto OsaSwap.',
		approval:
			'magi.dao looks at the name and at who asks. Until it says yes the token cannot be traded on OsaSwap. You can already send it. Nothing to do for you.',
		deploy_pool: 'magi.dao said yes. Now the token needs a pool with HBD.',
		init_pool: 'This ties the pool to your token.',
		list_pool: 'The pool starts empty. The first person who adds liquidity sets the price.',
		done: 'The token and its pool are on OsaSwap. Add liquidity, and people can trade it.'
	};

	const making = $derived(t?.step === 'deploy_token' || t?.step === 'init_token');
	const ready = $derived(setUp(form));
	const waiting = $derived(!!t?.sent || t?.step === 'approval');
	const words = (err: unknown) => (err instanceof Error ? err.message : String(err));
	const same = (a: NewToken, b: NewToken) =>
		a.step === b.step && a.token === b.token && a.pool === b.pool && !a.sent === !b.sent;

	async function look() {
		const [asked, account] = [own, me];
		if (!account) return;
		try {
			const now = await readNewToken(asked, `hive:${account}`);
			if (asked !== own || account !== me) return;
			trouble = '';
			return (t = now);
		} catch (err) {
			trouble = words(err);
		}
	}

	async function pick(next: Own | null) {
		[own, t, error, trouble, nameNote] = [next, null, '', '', ''];
		await look();
	}

	async function lookForStaking(id: string) {
		staked = null;
		try {
			const found = !!(await fetchStaking([id]))[id];
			if (own?.id === id) staked = found;
		} catch (err) {
			console.error('Failed to look for staking', err);
		}
	}
	$effect(() => {
		const id = own?.id;
		if (id) untrack(() => void lookForStaking(id));
	});

	/** The amounts in the window need the token's decimals: without them it stays shut. */
	async function openStaking(x: Own) {
		error = '';
		const facts = await fetchTokenFacts(x.id);
		if (own !== x) return;
		if (facts) staking = { contractId: x.id, label: x.symbol, decimals: facts.decimals };
		else error = 'Could not read the token. Try again.';
	}

	let asking = 0;
	async function symbolTyped() {
		form.symbol = form.symbol.toUpperCase();
		const mark = ++asking;
		nameNote = '';
		if (!/^[A-Z0-9]{2,16}$/.test(form.symbol)) return;
		try {
			const note = await nameProblem(form.symbol.toLowerCase());
			if (mark === asking) nameNote = note;
		} catch {
			// asked again before anything is signed
		}
	}

	async function next() {
		const shown = t;
		const account = me;
		if (!shown || !account || busy) return;
		[busy, error] = [true, ''];
		try {
			if (making) {
				if ('problem' in ready) throw new Error(ready.problem);
				const no = await nameProblem(form.symbol.toLowerCase());
				if (no) throw new Error(no);
			}
			// The screen can be behind the chain, and a second deploy costs a second fee.
			const now = await look();
			if (now && same(now, shown)) {
				const tx = await sign(shown, account);
				if (tx) await arrived(tx, shown);
			}
		} catch (err) {
			error = words(err);
		}
		await look();
		busy = false;
	}

	async function sign(shown: NewToken, account: string): Promise<string | void> {
		switch (shown.step) {
			case 'deploy_token':
				return deployBuild(auth.value!.aioha!, account, 'new', NEW, {
					name: form.symbol,
					description: form.name.trim()
				});
			case 'deploy_pool':
				return deployBuild(auth.value!.aioha!, account, 'pool', shown.name, {
					name: `${shown.name} pool`,
					description: `HBD pool of ${shown.name}`
				});
			case 'init_token':
				return sendCalls(auth.value, 'calls' in ready ? ready.calls(shown.token!) : []);
			case 'list_token':
			case 'init_pool':
			case 'list_pool':
				return sendCalls(auth.value, [callFor({ ...shown, step: shown.step, list: '' })!]);
		}
	}

	/** Until the chain shows what was signed: the same button again is a second signature. */
	async function arrived(tx: string, shown: NewToken) {
		for (const end = Date.now() + 120_000; Date.now() < end; ) {
			const res = await awaitL2Result(tx, { timeoutMs: 0 });
			if (res.state === 'failed') throw new Error(`Magi refused it: ${res.error}`);
			if (shown.step === 'init_token') {
				const list = await ownTokens(`hive:${me}`);
				const made = list.find((x) => x.id === shown.token);
				if (made) {
					tokens = list;
					own = made;
					form = { symbol: '', name: '', decimals: '3', max: '', now: '' };
					return;
				}
			} else {
				const now = await look();
				if (now && !same(now, shown)) return;
			}
			await new Promise((r) => setTimeout(r, 3000));
		}
		throw new Error('Magi has not carried this out yet. Look again in a minute before you retry.');
	}

	async function load(account: string) {
		[tokens, own, t] = [null, null, null];
		try {
			const list = await ownTokens(`hive:${account}`);
			if (account !== me) return;
			tokens = list;
			await pick(null);
		} catch (err) {
			trouble = words(err);
		}
	}

	$effect(() => {
		const account = me;
		if (!filesOpen() || !account) return;
		untrack(() => void load(account));
	});

	onMount(() => {
		const timer = setInterval(() => {
			if (busy || !(waiting || trouble)) return;
			if (tokens) look();
			else if (me) load(me);
		}, 6000);
		return () => clearInterval(timer);
	});
</script>

<PageHeader
	title="Make a new token"
	subtitle="Yours, on Magi, with its own pool on OsaSwap."
	spacing="page"
/>

<div class="stack">
	{#if !filesOpen() || t?.step === 'closed'}
		<Notice title={TEXT.closed} />
	{:else if !me}
		<Notice tone="warn" title="Connect a Hive account. The token will belong to it." />
	{:else}
		{#each [error, trouble].filter(Boolean) as text (text)}
			<Notice tone="error">{text}</Notice>
		{/each}

		{#if tokens?.length}
			<Card title="Your tokens">
				<div class="tokens">
					{#each tokens as x (x.id)}
						<button
							type="button"
							class="token"
							aria-pressed={x === own}
							disabled={busy}
							onclick={() => pick(x)}>{x.symbol}</button
						>
					{/each}
					<button
						type="button"
						class="token"
						aria-pressed={own === null}
						disabled={busy}
						onclick={() => pick(null)}>New token</button
					>
				</div>
			</Card>
		{/if}

		{#if !t && !trouble}
			<Spinner label="Reading the chain" />
		{/if}

		{#if t && making}
			<Card title="The token">
				<label class="field">
					<span>Symbol, the name it trades under</span>
					<input
						autocomplete="off"
						maxlength="16"
						placeholder="MYCOIN"
						bind:value={form.symbol}
						oninput={symbolTyped}
					/>
				</label>
				{#if nameNote}
					<div class="said"><Notice tone="warn" title={nameNote} /></div>
				{/if}
				<label class="field">
					<span>Full name</span>
					<input autocomplete="off" maxlength="64" placeholder="My coin" bind:value={form.name} />
				</label>
				<label class="field">
					<span>Decimals</span>
					<input inputmode="numeric" autocomplete="off" maxlength="2" bind:value={form.decimals} />
				</label>
				<label class="field">
					<span>How many there can ever be</span>
					<input
						inputmode="decimal"
						autocomplete="off"
						placeholder="1000000"
						bind:value={form.max}
					/>
				</label>
				<label class="field">
					<span>How many you make now. You can make the rest later, with + on the tokens page.</span
					>
					<input inputmode="decimal" autocomplete="off" placeholder="0" bind:value={form.now} />
				</label>
				<p class="note">
					Staking is optional. You can add it here as soon as the token is set up, or later.
				</p>
			</Card>
		{/if}

		{#if t}
			<Card title={own ? own.symbol : 'Steps'}>
				{#if current >= 0}
					<ol>
						{#each STEPS as s, i (s.title)}
							<li class:past={i < current} aria-current={i === current ? 'step' : undefined}>
								{s.title}
							</li>
						{/each}
					</ol>
				{/if}
				<p class="text">
					{t.why ?? TEXT[t.step]}
					{#if t.sent}The contract is on its way.{/if}
					{#if t.lost}
						The last try did not come through. If your Hive account paid for it, the {DEPLOY_FEE}
						{hbd} are on your Magi account now.
					{/if}
				</p>
				{#if waiting}
					<Spinner label="Waiting" />
				{:else if BUTTON[t.step]}
					<Button
						variant="primary"
						loading={busy}
						disabled={busy || !!trouble || (making && ('problem' in ready || !!nameNote))}
						onclick={next}>{BUTTON[t.step]}</Button
					>
					{#if making && form.symbol && 'problem' in ready}
						<p class="note">{ready.problem}</p>
					{/if}
				{:else if t.step === 'done'}
					<Button variant="primary" href="/pools?kind=custom">Open the pools</Button>
				{/if}
			</Card>
		{/if}

		{#if own && staked !== null}
			{@const token = own}
			<Card title="Staking">
				<p class="text">
					{staked
						? `Holders can stake ${token.symbol}. You set what they earn.`
						: `Optional, now or any time later. Holders lock ${token.symbol} and earn what you pay out. It needs a contract of its own (${DEPLOY_FEE} ${hbd}), and the time an unstake takes cannot be changed afterwards.`}
				</p>
				<Button disabled={busy} onclick={() => openStaking(token)}
					>{staked ? 'Open staking' : 'Add staking'}</Button
				>
			</Card>
		{/if}
	{/if}
	<StakeDialog bind:token={staking} onchange={() => own && lookForStaking(own.id)} />
</div>

<style>
	.stack {
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}
	.tokens {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.token {
		padding: 0.5rem 0.85rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 0.75rem;
		background: none;
		color: var(--dash-text-primary);
		font: inherit;
		cursor: pointer;
	}
	.token[aria-pressed='true'] {
		border-color: var(--dash-text-primary);
	}
	.field {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 6px;
		width: 100%;
		margin: 0 0 12px;
		text-align: left;
		font-size: 13px;
		color: var(--dash-text-muted);
	}
	input {
		box-sizing: border-box;
		width: 100%;
		max-width: none;
		margin: 0;
		padding: 12px 14px;
		border: 1px solid var(--dash-card-border);
		border-radius: 14px;
		background: none;
		color: var(--dash-text-primary);
		font: inherit;
		font-size: 18px;
	}
	.said {
		margin: 0 0 12px;
	}
	ol {
		margin: 0 0 1rem;
		padding-left: 1.5rem;
		list-style: decimal;
		color: var(--dash-text-muted);
		line-height: 1.8;
	}
	li.past {
		text-decoration: line-through;
	}
	li[aria-current] {
		color: var(--dash-text-primary);
		font-weight: 700;
	}
	.text {
		margin: 0 0 1rem;
	}
	.note {
		margin: 0.75rem 0 0;
		font-size: 13px;
		color: var(--dash-text-muted);
	}
</style>
