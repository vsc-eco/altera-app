<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import type { Aioha } from '@aioha/aioha';
	import { openConnect } from '$lib/auth/connectModal';
	import { getAuth } from '$lib/auth/store';
	import { sendCalls } from '$lib/magiTransactions/contractCalls';
	import { explain, HELP, Problem } from '$lib/magiTransactions/problem';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import { canMend } from '$lib/magiTransactions/mend';
	import { callFor, DEPLOY_FEE, deployBuild } from '$lib/migrate/calls';
	import { oneTab } from '$lib/migrate/oneTab';
	import { filesOpen } from '$lib/migrate/files';
	import { Flow } from '$lib/migrate/flow.svelte';
	import LongWait from '$lib/migrate/LongWait.svelte';
	import Button from '$lib/ui/Button.svelte';
	import Card from '$lib/ui/Card.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import PageHeader from '$lib/ui/PageHeader.svelte';
	import Segmented from '$lib/ui/Segmented.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import StatRow from '$lib/ui/StatRow.svelte';
	import { logoOp } from '$lib/tokens/logo';
	import LogoField from '$lib/tokens/LogoField.svelte';
	import { showLogo } from '$lib/tokens/migratedIcons';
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
	/** An older one that is not finished. The form stays the first thing: that is what was clicked. */
	let started = $state.raw<Own[]>([]);
	const EMPTY: Form = {
		...{ symbol: '', name: '', decimals: '3', max: '', now: '' },
		...{ staking: 'no', days: '28', parts: '4', logo: '' }
	};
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
	/** A notice signs what was missing. */
	let mending = $state(false);

	const flow = new Flow<NewToken>({
		read: async () => {
			const [asked, account] = [own, me];
			if (!account) return;
			const now = await readNewToken(asked, `hive:${account}`, form.staking === 'yes');
			if (asked !== own || account !== me) return;
			return now;
		},
		mark: markOf,
		scope: () => `${me}:new:${own?.id ?? ''}`
	});
	const t = $derived(flow.now);
	/** From the click until all of it is through or it stops. */
	let sending = $state(false);
	const busy = $derived(!!flow.busy || mending || sending);
	const working = $derived(sending && !flow.problem);

	/** Before the token has its name. All of these belong to one click. */
	const making = $derived(['deploy_token', 'deploy_stake', 'init_token'].includes(t?.step ?? ''));
	/** What follows a signature by itself, and what stands there meanwhile. */
	const DOING: Partial<Record<Step, string>> = {
		deploy_token: `Creating the token contract (${DEPLOY_FEE} ${hbd})`,
		deploy_stake: `Creating the staking contract (${DEPLOY_FEE} ${hbd})`,
		init_token: 'Setting it up',
		list_token: 'Asking magi.dao',
		declined: 'Asking magi.dao',
		deploy_pool: `Creating the pool (${DEPLOY_FEE} ${hbd})`,
		init_pool: 'Opening the pool',
		list_pool: 'Opening the pool'
	};
	const TITLE: Partial<Record<Step, string>> = {
		declined: 'magi.dao said no',
		deploy_pool: 'magi.dao said yes'
	};
	const TEXT: Partial<Record<Step, string>> = {
		closed: 'Listing new tokens is not open yet.',
		approval:
			'It is yours, and you can send it. Trading starts once magi.dao says yes, in a day or two.',
		deploy_pool: 'With a pool people can trade it.',
		done: 'Whoever adds the first liquidity sets the price.'
	};
	const words = $derived.by(() => {
		if (!t) return '';
		if (t.step === 'declined')
			return `"${t.why}" The token is still yours, and you can send it. When the reason is out of the way, ask again.`;
		if (t.step === 'refused')
			return `${t.why} So this token cannot be traded on OsaSwap. You can still send it.`;
		return TEXT[t.step] ?? '';
	});

	const deploying = $derived(
		['deploy_token', 'deploy_stake', 'deploy_pool'].includes(t?.step ?? '')
	);
	/** The contracts that are not there yet. The pool comes later, and only after a yes. */
	const missing = $derived(
		t?.step === 'deploy_pool'
			? 1
			: making
				? +(t?.step === 'deploy_token') + +(form.staking === 'yes' && !t?.stake)
				: 0
	);
	const label = $derived.by(() => {
		const what =
			t?.step === 'deploy_token'
				? `Create ${form.symbol || 'the token'}`
				: t?.step === 'deploy_pool'
					? 'Open the pool'
					: t?.step === 'declined'
						? 'Ask again'
						: 'Continue';
		return missing ? `${what} (${(missing * +DEPLOY_FEE).toFixed(3)} ${hbd})` : what;
	});
	const ready = $derived(setUp(form));
	/** Signed, and it shows up by itself. */
	const coming = $derived(!!flow.sent || !!t?.sent);
	const waiting = $derived(coming || t?.step === 'approval');

	// Staking yes or no: its contract may be there and paid for already.
	$effect(() => {
		void form.staking;
		untrack(() => {
			if (making && t?.token && !busy) void flow.look();
		});
	});

	async function pick(next: Own | null) {
		[own, nameNote] = [next, ''];
		flow.reset();
		await flow.look();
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

	/** The page is gone: nothing more is signed. */
	let left = false;
	onDestroy(() => (left = true));

	/** One click does all that can be done now. It stops at a problem and at a no in the wallet. */
	async function next() {
		const [wallet, account] = [auth.value?.aioha, me];
		if (!wallet || !account || flow.busy || sending) return;
		sending = true;
		try {
			await oneTab(account, () => run(wallet, account));
		} catch (err) {
			flow.problem = explain(err);
		} finally {
			sending = false;
		}
	}

	async function run(wallet: Aioha, account: string) {
		for (let last: NewToken | null = null; flow.now && !left && account === me; ) {
			const at: NewToken = flow.now;
			if (last) {
				if (flow.problem) return;
				if (coming || flow.trouble || at.renewing) {
					await new Promise((r) => setTimeout(r, 1000));
					continue;
				}
				if (last.step === 'init_token' && at.token !== last.token)
					return await land(last.token!, account);
				// A token and a pool are only begun by a click.
				const goesOn = ['deploy_stake', 'init_token', 'init_pool', 'list_pool'];
				if (!goesOn.includes(at.step) || markOf(at) === markOf(last)) return;
			}
			last = at;
			await flow.act('next', at, () => sign(at, wallet, account));
		}
	}

	/** It has its name now, so it is found like any other. */
	async function land(id: string, account: string) {
		try {
			const list = await ownTokens(`hive:${account}`);
			const made = list.find((x) => x.id === id);
			if (account !== me || !made) return;
			tokens = list;
			if (form.logo) showLogo(id, made.symbol, form.logo);
			form = { ...EMPTY };
			await pick(made);
		} catch (err) {
			flow.trouble = explain(err);
		}
	}

	async function sign(shown: NewToken, wallet: Aioha, account: string): Promise<string | void> {
		if (making) {
			if ('problem' in ready) throw new Problem(ready.problem);
			const no = await nameProblem(form.symbol.toLowerCase());
			if (no) throw new Problem(no, 'Nothing was sent. Take another symbol.');
		}
		switch (shown.step) {
			case 'deploy_token':
				return deployBuild(
					wallet,
					account,
					'new',
					NEW,
					{ name: form.symbol, description: form.name.trim() },
					missing // nobody should learn of the second fee after paying the first
				);
			case 'deploy_stake':
				return deployBuild(wallet, account, 'stake', shown.token!, {
					name: `${form.symbol} staking`,
					description: `Staking of ${form.symbol}`
				});
			case 'deploy_pool':
				return deployBuild(wallet, account, 'pool', shown.name, {
					name: `${shown.name} pool`,
					description: `HBD pool of ${shown.name}`
				});
			case 'init_token':
				return sendCalls(
					auth.value,
					'calls' in ready ? ready.calls(shown.token!, shown.stake) : [],
					form.logo ? [logoOp(account, shown.token!, form.logo)] : []
				);
			case 'list_token':
			case 'declined':
			case 'init_pool':
			case 'list_pool': {
				const call = (step: 'list_token' | 'init_pool' | 'list_pool') => callFor(step, shown);
				if (shown.step === 'init_pool')
					return sendCalls(auth.value, [call('init_pool'), call('list_pool')]);
				return sendCalls(auth.value, [
					call(shown.step === 'list_pool' ? 'list_pool' : 'list_token')
				]);
			}
		}
	}

	async function load(account: string) {
		[tokens, own, started] = [null, null, []];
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
			await pick(null);
			const open = await unfinished(list, account);
			if (account === me) started = open;
		} catch (err) {
			if (account === me) flow.trouble = explain(err);
		}
	}

	/** For somebody who comes back to a token that is not on OsaSwap yet. The newest is first. */
	async function unfinished(list: Own[], account: string): Promise<Own[]> {
		const open = await Promise.all(
			list.slice(0, 5).map(async (x) => {
				const step = (await readNewToken(x, `hive:${account}`).catch(() => null))?.step;
				return step && !['done', 'refused', 'closed'].includes(step) ? x : null;
			})
		);
		return open.filter((x) => !!x);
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
</script>

<PageHeader title="Make a new token" spacing="page" />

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

		{#if started.length && !own && !busy}
			<Notice title="Not finished yet:">
				{#snippet actions()}
					{#each started as x (x.id)}
						<Button variant="soft" disabled={busy} onclick={() => pick(x)}
							>Continue with {x.symbol}</Button
						>
					{/each}
				{/snippet}
			</Notice>
		{/if}

		{#if !t && !flow.trouble}
			<Spinner show label="Reading the chain" />
		{/if}

		{#if t}
			<Card
				title={t.step === 'done'
					? `${own?.symbol} is on OsaSwap`
					: t.step === 'approval'
						? `${own?.symbol} is made`
						: making && working
							? `Making ${form.symbol}`
							: (TITLE[t.step] ?? own?.symbol)}
			>
				{#if making && !working}
					<LogoField bind:logo={form.logo} symbol={form.symbol} />
					<div class="fields">
						<label class="field">
							<span>Symbol</span>
							<input
								autocomplete="off"
								maxlength="16"
								placeholder="MYCOIN"
								bind:value={form.symbol}
								oninput={symbolTyped}
							/>
						</label>
						<label class="field">
							<span>Name</span>
							<input
								autocomplete="off"
								maxlength="64"
								placeholder="My coin"
								bind:value={form.name}
							/>
						</label>
						{#if nameNote}
							<div class="wide">
								<Notice tone="warn" title={nameNote}>Take another symbol.</Notice>
							</div>
						{/if}
						<label class="field">
							<span>Maximum supply</span>
							<input
								autocomplete="off"
								inputmode="decimal"
								placeholder="1000000"
								bind:value={form.max}
							/>
						</label>
						<label class="field">
							<span>Supply now (yours)</span>
							<input autocomplete="off" inputmode="decimal" placeholder="0" bind:value={form.now} />
						</label>
						<label class="field">
							<span>Decimals</span>
							<input
								autocomplete="off"
								inputmode="numeric"
								maxlength="2"
								bind:value={form.decimals}
							/>
						</label>
						<div class="field">
							<span>Can people stake it?</span>
							<Segmented
								ariaLabel="Can people stake it?"
								bind:value={form.staking}
								items={[
									{ value: 'no', label: 'No' },
									{ value: 'yes', label: 'Yes' }
								]}
							/>
						</div>
						{#if form.staking === 'yes'}
							<label class="field">
								<span>Days to unstake</span>
								<input autocomplete="off" inputmode="numeric" bind:value={form.days} />
							</label>
							<label class="field">
								<span>Paid out in parts</span>
								<input autocomplete="off" inputmode="numeric" bind:value={form.parts} />
							</label>
						{/if}
					</div>
					<div class="said">
						{#if t.step === 'deploy_token'}
							<StatRow label="Token contract" value={`${DEPLOY_FEE} ${hbd}`} />
						{/if}
						{#if form.staking === 'yes' && !t.stake}
							<StatRow label="Staking contract" value={`${DEPLOY_FEE} ${hbd}`} />
						{/if}
						<StatRow
							label="Pool, once magi.dao says yes"
							hint="magi.dao says no when a name lives off another project or a large coin. You keep the token, but it is not traded on OsaSwap and the fees do not come back."
							value={`${DEPLOY_FEE} ${hbd}`}
						/>
					</div>
					<p class="text">This is for good. Only the supply can grow, up to the maximum.</p>
				{/if}
				{#if words}<p class="text">{words}</p>{/if}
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

				{#if t.renewing && deploying}
					<Spinner show label="Magi changed its witnesses. New files come within minutes" />
				{:else if coming || working}
					<Spinner
						show
						label={coming
							? (DOING[t.step] ?? 'One moment')
							: flow.busy
								? `${DOING[t.step]}. Confirm in your wallet`
								: 'One moment'}
					/>
				{:else if DOING[t.step] && !canMend(flow.problem?.fix)}
					<Button
						variant="primary"
						full
						disabled={busy || !!flow.trouble || (making && ('problem' in ready || !!nameNote))}
						onclick={next}>{label}</Button
					>
					{#if making && 'problem' in ready}
						<p class="note">{form.symbol ? ready.problem : ''}</p>
					{/if}
				{:else if t.step === 'done'}
					<Button
						variant="primary"
						full
						href={`/pools?kind=custom&add=${own?.symbol.toLowerCase()}`}
						>Add the first liquidity</Button
					>
				{/if}
				{#if !flow.busy && (coming || (t.renewing && deploying))}
					<LongWait what={markOf(t)} />
				{/if}
				{#if t.step === 'declined' || t.step === 'refused'}
					<div class="after">
						<Button variant="soft" href={HELP.href} target="_blank" rel="noopener"
							>{HELP.label}</Button
						>
					</div>
				{/if}
			</Card>
		{/if}
	{/if}
</div>

<style>
	.stack {
		line-height: 1.45;
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}
	.stack > :global(*) {
		width: 100%;
		max-width: 760px;
	}
	.fields {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		align-items: start;
		gap: 0 12px;
	}
	.wide {
		grid-column: 1 / -1;
		margin: 0 0 12px;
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
		color: var(--dash-text-secondary);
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
	.after {
		margin-top: 0.75rem;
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
