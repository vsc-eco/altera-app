<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type { Aioha } from '@aioha/aioha';
	import { openConnect } from '$lib/auth/connectModal';
	import { getAuth } from '$lib/auth/store';
	import { sendCalls } from '$lib/magiTransactions/contractCalls';
	import { explain, HELP, Problem } from '$lib/magiTransactions/problem';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import { canMend } from '$lib/magiTransactions/mend';
	import { callFor, DEPLOY_FEE, deployBuild } from '$lib/migrate/calls';
	import { filesOpen } from '$lib/migrate/files';
	import { Flow } from '$lib/migrate/flow.svelte';
	import LongWait from '$lib/migrate/LongWait.svelte';
	import { fetchTokenFacts, formatUnits } from '$lib/pools/listing';
	import StakeDialog, { type StakeToken } from '$lib/staking/StakeDialog.svelte';
	import { fetchStaking, toUnits } from '$lib/staking/staking';
	import { rereads } from '$lib/tokens/rereads';
	import Button from '$lib/ui/Button.svelte';
	import Card from '$lib/ui/Card.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import PageHeader from '$lib/ui/PageHeader.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import { getHbdAssetName, vscNetworkId } from '../../client';
	import {
		markOf,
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
	const EMPTY: Form = { symbol: '', name: '', decimals: '3', max: '', now: '' };
	let form = $state<Form>({ ...EMPTY });
	/** What was typed stays in this browser until the token is set up: the fee is paid before that. */
	const draftKey = (account: string) => `new-token-form:${vscNetworkId}:${account}`;
	function draft(account: string): Form {
		try {
			return { ...EMPTY, ...JSON.parse(localStorage.getItem(draftKey(account)) ?? '{}') };
		} catch {
			return { ...EMPTY };
		}
	}
	/** Whose form this is. Another account's must not be written over it. */
	let formOf = '';
	$effect(() => {
		const typed = JSON.stringify(form);
		if (!formOf) return;
		try {
			localStorage.setItem(draftKey(formOf), typed);
		} catch {
			// a full or closed storage: this page still knows
		}
	});
	let nameNote = $state('');
	/** Has the picked token staking? Null while that is not known. */
	let staked = $state<boolean | null>(null);
	let staking = $state<StakeToken | null>(null);
	let stakingProblem = $state.raw<Problem | null>(null);
	/** A notice signs what was missing. */
	let mending = $state(false);

	const flow = new Flow<NewToken>({
		read: async () => {
			const [asked, account] = [own, me];
			if (!account) return;
			const now = await readNewToken(asked, `hive:${account}`);
			return asked === own && account === me ? now : undefined;
		},
		mark: markOf,
		scope: () => `${me}:new:${own?.id ?? ''}`
	});
	const t = $derived(flow.now);
	const busy = $derived(!!flow.busy || mending);

	const STEPS: Array<{ title: string; at: Step[] }> = [
		{ title: 'Create the token contract', at: ['deploy_token'] },
		{ title: 'Set the name and the amounts', at: ['init_token'] },
		{ title: 'Ask for the listing', at: ['list_token'] },
		{ title: 'magi.dao approves the name', at: ['approval', 'declined'] },
		{ title: 'Create the pool', at: ['deploy_pool'] },
		{ title: 'Set up the pool', at: ['init_pool'] },
		{ title: 'List the pool', at: ['list_pool'] }
	];
	const current = $derived(
		t?.step === 'done' ? STEPS.length : STEPS.findIndex((s) => t && s.at.includes(t.step))
	);
	const BUTTON: Partial<Record<Step, string>> = {
		deploy_token: `Create the token contract (${DEPLOY_FEE} ${hbd})`,
		init_token: 'Set up the token, for good',
		list_token: 'Ask for the listing',
		declined: 'Ask again',
		deploy_pool: `Create the pool (${DEPLOY_FEE} ${hbd})`,
		init_pool: 'Set up the pool',
		list_pool: 'List the pool'
	};
	const TEXT: Partial<Record<Step, string>> = {
		closed: 'Listing new tokens is not open yet.',
		deploy_token: `You own the contract. Nobody can stop its transfers, you included. It costs ${DEPLOY_FEE} ${hbd} now, and ${DEPLOY_FEE} ${hbd} for the pool once magi.dao has said yes, both from your Hive wallet.`,
		init_token: 'The contract is there. This gives it its name and its numbers.',
		list_token: 'This asks magi.dao to let the token onto OsaSwap.',
		approval:
			'magi.dao looks at the name and at who asks. Nothing to do for you, come back in a day or two. Until it says yes the token cannot be traded on OsaSwap. You can already send it. If there is no answer in two days, write to us.',
		deploy_pool: 'magi.dao said yes. Now the token needs a pool with HBD.',
		init_pool: 'This ties the pool to your token.',
		list_pool: 'The pool starts empty. The first person who adds liquidity sets the price.',
		done: 'The token and its pool are on OsaSwap. The pool is still empty: add the first liquidity, and people can trade it.'
	};
	const words = $derived.by(() => {
		if (!t) return '';
		if (t.step === 'declined')
			return `magi.dao said no to trading it on OsaSwap: "${t.why}" The token is still yours. You can send it and people can stake it. When the reason is out of the way, ask again.`;
		if (t.step === 'refused')
			return `${t.why} So this token cannot be traded on OsaSwap. You can still send it, and people can stake it. For OsaSwap, make a token with another name.`;
		return TEXT[t.step] ?? '';
	});

	const making = $derived(t?.step === 'deploy_token' || t?.step === 'init_token');
	const deploying = $derived(t?.step === 'deploy_token' || t?.step === 'deploy_pool');
	const ready = $derived(setUp(form));
	const waiting = $derived(!!flow.sent || !!t?.sent || t?.step === 'approval');

	async function pick(next: Own | null) {
		[own, nameNote, staked, stakingProblem] = [next, '', null, null];
		flow.reset();
		await flow.look();
	}

	async function lookForStaking(id: string) {
		try {
			const found = !!(await fetchStaking([id]))[id];
			if (own?.id === id) staked = found;
		} catch (err) {
			console.error('Failed to look for staking', err);
			// The window reads the chain itself, and says so when it cannot.
			if (own?.id === id) staked ??= false;
		}
	}
	$effect(() => {
		const id = own?.id;
		staked = null;
		if (id) untrack(() => void lookForStaking(id));
	});
	const reread = rereads(() => own && void lookForStaking(own.id));

	/** The amounts in the window need the token's decimals: without them it stays shut. */
	async function openStaking(x: Own) {
		stakingProblem = null;
		const facts = await fetchTokenFacts(x.id);
		if (own !== x) return;
		if (facts) staking = { contractId: x.id, label: x.symbol, decimals: facts.decimals };
		else stakingProblem = explain('The Magi node did not answer.');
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
		const [shown, wallet, account] = [flow.now, auth.value?.aioha, me];
		if (!shown || !wallet || !account || flow.busy) return;
		const done = await flow.act('next', shown, () => sign(shown, wallet, account));
		if (!done || shown.step !== 'init_token') return;
		try {
			const list = await ownTokens(`hive:${account}`);
			const made = list.find((x) => x.id === shown.token);
			if (account !== me || !made) return;
			tokens = list;
			form = { ...EMPTY };
			await pick(made);
		} catch (err) {
			flow.trouble = explain(err);
		}
	}

	async function sign(shown: NewToken, wallet: Aioha, account: string): Promise<string | void> {
		if (shown.step === 'deploy_token' || shown.step === 'init_token') {
			if ('problem' in ready) throw new Problem(ready.problem);
			const no = await nameProblem(form.symbol.toLowerCase());
			if (no) throw new Problem(no, 'Nothing was sent. Take another symbol.');
		}
		switch (shown.step) {
			case 'deploy_token':
				return deployBuild(wallet, account, 'new', NEW, {
					name: form.symbol,
					description: form.name.trim()
				});
			case 'deploy_pool':
				return deployBuild(wallet, account, 'pool', shown.name, {
					name: `${shown.name} pool`,
					description: `HBD pool of ${shown.name}`
				});
			case 'init_token':
				return sendCalls(auth.value, 'calls' in ready ? ready.calls(shown.token!) : []);
			case 'list_token':
			case 'declined':
			case 'init_pool':
			case 'list_pool':
				return sendCalls(auth.value, [callFor({ ...shown, step: shown.step, list: '' })!]);
		}
	}

	async function load(account: string) {
		[tokens, own] = [null, null];
		if (formOf !== account) {
			[formOf, form] = [account, draft(account)];
			void symbolTyped();
		}
		flow.reset();
		try {
			const list = await ownTokens(`hive:${account}`);
			if (account !== me) return;
			tokens = list;
			// Set up already, and the page was closed before it saw that.
			if (list.some((x) => x.symbol === form.symbol)) form = { ...EMPTY };
			await pick(await unfinished(list, account));
		} catch (err) {
			if (account === me) flow.trouble = explain(err);
		}
	}

	/** Somebody who comes back wants to go on with the token that is not on OsaSwap yet. */
	async function unfinished(list: Own[], account: string): Promise<Own | null> {
		const open = await Promise.all(
			list.slice(-5).map(async (x) => {
				const step = (await readNewToken(x, `hive:${account}`).catch(() => null))?.step;
				return step && !['done', 'refused', 'closed'].includes(step) ? x : null;
			})
		);
		return open.findLast((x) => x) ?? null;
	}
	const lookAgain = () => (tokens ? flow.look() : me ? load(me) : undefined);

	$effect(() => {
		const account = me;
		if (!filesOpen() || !account) return;
		untrack(() => void load(account));
	});

	async function disconnect() {
		const here = location.pathname + location.search;
		await auth.value?.logout();
		// Signing out goes to the front page. The person is not done here.
		location.href = here;
	}

	onMount(() => {
		let n = 0;
		const timer = setInterval(() => {
			n++;
			// Money on its way is no reason to stand still: what was signed before it shows up.
			if (flow.busy || !(waiting || flow.trouble || t?.renewing)) return;
			// The DAO takes hours or days.
			if (t?.step === 'approval' && !flow.trouble && n % 10) return;
			void lookAgain();
		}, 6000);
		return () => clearInterval(timer);
	});

	const count = (text: string) => {
		const units = toUnits(text.trim() || '0', +form.decimals);
		return units === null ? '' : formatUnits(units, +form.decimals);
	};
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
		{#if auth.status === 'pending'}
			<Spinner show label="Looking for your wallet" />
		{:else if auth.value}
			<Notice tone="warn" title="This needs a Hive account. The token will belong to it.">
				You are connected with another kind of wallet.
				{#snippet actions()}
					<Button variant="soft" onclick={disconnect}>Disconnect it</Button>
				{/snippet}
			</Notice>
		{:else}
			<Notice tone="warn" title="Connect a Hive account. The token will belong to it." />
			<Button variant="primary" onclick={() => openConnect()}>Connect</Button>
		{/if}
	{:else}
		{#if flow.trouble}
			<ProblemNotice problem={flow.trouble} onretry={lookAgain} />
		{/if}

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

		{#if !t && !flow.trouble}
			<Spinner show label="Reading the chain" />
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
					<div class="said"><Notice tone="warn" title={nameNote}>Take another symbol.</Notice></div>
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
				{#if 'calls' in ready && !nameNote}
					<p class="sum">
						<b>{form.symbol}</b>, {form.name.trim()}, with {+form.decimals} decimals. {count(
							form.max
						)} at most, {count(form.now)} of them now, to @{me}. None of this can be changed once it
						is set up.
					</p>
				{/if}
				<p class="note">
					Staking is optional. You can add it here as soon as the token is set up, or later.
				</p>
				{#if t.step === 'deploy_token'}
					<div class="said">
						<Notice title="magi.dao can say no.">
							It does when a name lives off another project or a large coin. Then the token is still
							yours to send and to stake, but it is not traded on OsaSwap, and the {DEPLOY_FEE}
							{hbd} do not come back. Not sure about the name? Ask us before you pay.
							{#snippet actions()}
								<Button variant="soft" href={HELP.href} target="_blank" rel="noopener"
									>{HELP.label}</Button
								>
							{/snippet}
						</Notice>
					</div>
				{/if}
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
				<p class="text">{words}</p>
				{#if deploying && t.failed === 'refused' && !t.sent}
					<p class="text">
						Magi did not take the last contract. Its {DEPLOY_FEE}
						{hbd} are on your Magi account, nothing is lost. Try again: if your Hive wallet needs them,
						the page brings them over.
					</p>
				{:else if deploying && t.failed === 'never' && !t.sent}
					<p class="text">Hive did not take the last try, and nothing was paid. Sign again.</p>
				{/if}

				{#if flow.problem}
					<div class="said">
						<ProblemNotice
							problem={flow.problem}
							onretry={next}
							inline={!waiting}
							bind:busy={mending}
						/>
					</div>
				{/if}

				{#if flow.sent && !flow.busy}
					<Spinner show label="Signed. Waiting for Magi to carry it out" />
				{:else if t.sent}
					<Spinner show label="The contract is on its way. This takes about a minute" />
				{:else if t.renewing && deploying}
					<Spinner show label="Magi changed its witnesses. New files come within minutes" />
				{:else if waiting && !flow.busy}
					<Spinner show label="Waiting for magi.dao" />
				{:else if BUTTON[t.step]}
					<Button
						variant={canMend(flow.problem?.fix) ? 'secondary' : 'primary'}
						full
						loading={!!flow.busy}
						disabled={busy || !!flow.trouble || (making && ('problem' in ready || !!nameNote))}
						onclick={next}>{BUTTON[t.step]}</Button
					>
					{#if making && 'problem' in ready}
						<p class="note">{form.symbol ? ready.problem : 'Fill in the token above first.'}</p>
					{/if}
				{:else if t.step === 'done'}
					<Button variant="primary" href="/pools?kind=custom">Add the first liquidity</Button>
				{/if}
				{#if !flow.busy && (flow.sent || t.sent || (t.renewing && deploying))}
					<LongWait what={markOf(t)} />
				{/if}
				{#if ['approval', 'declined', 'refused'].includes(t.step)}
					<div class="after">
						<Button variant="soft" href={HELP.href} target="_blank" rel="noopener"
							>{HELP.label}</Button
						>
					</div>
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
				{#if stakingProblem}
					<div class="said">
						<ProblemNotice problem={stakingProblem} onretry={() => openStaking(token)} />
					</div>
				{/if}
				<Button disabled={busy} onclick={() => openStaking(token)}
					>{staked ? 'Open staking' : 'Add staking'}</Button
				>
			</Card>
		{/if}
	{/if}
	<StakeDialog bind:token={staking} onchange={reread} />
</div>

<style>
	.stack {
		line-height: 1.45;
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
	.sum {
		margin: 0 0 12px;
		overflow-wrap: anywhere;
	}
	.after {
		margin-top: 0.75rem;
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
