<!-- A brand-new token: one form, one price, one signature. The rest is done for its owner. -->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { openConnect } from '$lib/auth/connectModal';
	import { getAuth } from '$lib/auth/store';
	import { canMend } from '$lib/magiTransactions/mend';
	import { explain, Problem } from '$lib/magiTransactions/problem';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import { askToMake } from '$lib/migrate/calls';
	import { filesOpen } from '$lib/migrate/files';
	import { Flow } from '$lib/migrate/flow.svelte';
	import LongWait from '$lib/migrate/LongWait.svelte';
	import { oneTab } from '$lib/migrate/oneTab';
	import LogoField from '$lib/tokens/LogoField.svelte';
	import Button from '$lib/ui/Button.svelte';
	import Card from '$lib/ui/Card.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import PageHeader from '$lib/ui/PageHeader.svelte';
	import Segmented from '$lib/ui/Segmented.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import StatRow from '$lib/ui/StatRow.svelte';
	import { getHbdAssetName, vscNetworkId } from '../../client';
	import { DEPLOY_FEE, formOf, inHbd, orderMemo, priceOf, readAsk, wish } from './ask';
	import type { Form, Order } from './ask';
	import OrderCard from './OrderCard.svelte';
	import {
		markOf,
		moverOf,
		nameProblem,
		ordersOf,
		readNewToken,
		type Mine,
		type NewToken
	} from './state';

	const auth = $derived(getAuth()());
	const me = $derived(auth.value?.aioha ? auth.value.username : undefined);
	const hbd = getHbdAssetName();

	/** Paid by the user, holds it until magi.dao answers. '' while this is not open. */
	let mover = $state<string | null>(null);
	/** What this account asked for lately. */
	let orders = $state.raw<Mine[] | null>(null);
	/** The form is there although there are some. */
	let another = $state(false);

	const EMPTY: Form = {
		...{ symbol: '', name: '', decimals: '3', max: '', now: '' },
		...{ staking: 'no', days: '28', parts: '4', logo: '' }
	};
	let form = $state<Form>({ ...EMPTY });
	/** What was typed stays in this browser until Magi has it. */
	const draftKey = (account: string) => `new-token-form:${vscNetworkId}:${account}`;
	function draft(account: string): Form {
		try {
			return { ...EMPTY, ...JSON.parse(localStorage.getItem(draftKey(account)) ?? '{}') };
		} catch {
			return { ...EMPTY };
		}
	}
	/** Whose form this is. Another account's must not be written over it. */
	let formOwner = $state('');
	$effect(() => {
		const typed = JSON.stringify(form);
		if (!formOwner) return;
		try {
			localStorage.setItem(draftKey(formOwner), typed);
		} catch {
			// a full or closed storage: this page still knows
		}
	});
	let nameNote = $state('');
	/** A notice signs what was missing. */
	let mending = $state(false);

	const ready = $derived(wish(form, me ?? ''));
	const price = $derived(priceOf({ parts: form.staking === 'yes' ? 1 : 0 }));
	/** What the button was clicked for. */
	let order = $state.raw<Order | null>(null);

	const flow = new Flow<NewToken>({
		read: async () => {
			const [asked, account] = [order, me];
			if (!asked || !account) return;
			const now = await readNewToken(asked, account);
			return asked === order && account === me ? now : undefined;
		},
		mark: markOf,
		scope: () => `${me}:new:${order ? orderMemo(order) : ''}`
	});
	const signed = $derived(!!flow.sent);
	const busy = $derived(!!flow.busy || mending || signed);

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

	/** The one signature. */
	async function create() {
		const [wallet, account, to, w] = [auth.value?.aioha, me, mover, ready];
		if (!wallet || !account || !to || busy || 'problem' in w) return;
		[order, flow.problem] = [w.order, null];
		const now = await flow.look();
		// Else it is there already, asked for from another tab, or the name is gone.
		if (now?.step === 'taken') void symbolTyped();
		if (!now || !['none', 'declined'].includes(now.step)) return;
		const logo = form.logo;
		await flow.act('create', now, () =>
			oneTab(account, async () => {
				const no = await nameProblem(w.order.name);
				if (no) throw new Problem(no, 'Nothing was sent. Take another symbol.');
				return askToMake(wallet, account, w.order, price, to, logo);
			})
		);
	}

	/** Magi has it: from here on it is a card. */
	$effect(() => {
		const [now, asked] = [flow.now, order];
		if (!now || !asked || flow.busy || flow.sent || flow.problem) return;
		if (!['approval', 'making', 'done'].includes(now.step)) return;
		untrack(() => {
			const rest = (orders ?? []).filter((o) => o.name !== asked.name);
			orders = [{ ...asked, since: 0 }, ...rest];
			[form, order, another] = [{ ...EMPTY }, null, false];
			flow.reset();
		});
	});

	const drop = (o: Mine) => (orders = (orders ?? []).filter((x) => x !== o));
	function again(o: Mine) {
		const w = readAsk(o);
		if (w) form = formOf(w);
		drop(o);
		another = true;
		void symbolTyped();
	}

	async function load(account: string) {
		[orders, mover, another] = [null, null, false];
		if (formOwner !== account) {
			form = draft(account);
			formOwner = account;
			void symbolTyped();
		}
		const w = wish(form, account);
		order = 'order' in w ? w.order : null;
		flow.reset();
		// Signed, and the page was closed before Magi had it.
		if (flow.sent) void flow.look();
		else order = null;
		try {
			const [to, mine] = await Promise.all([moverOf(), ordersOf(account)]);
			if (account === me) [mover, orders] = [to, mine];
		} catch (err) {
			if (account === me) flow.trouble = explain(err);
		}
	}
	const lookAgain = () => (orders ? flow.look() : me ? load(me) : undefined);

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
		const timer = setInterval(() => {
			if (!flow.busy && (flow.sent || flow.trouble)) void lookAgain();
		}, 6000);
		return () => clearInterval(timer);
	});
</script>

<PageHeader title="Make a new token" spacing="page" />

<div class="stack">
	{#if !filesOpen() || mover === ''}
		<Notice title="Listing new tokens is not open yet." />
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
		{#each orders ?? [] as o (orderMemo(o))}
			<OrderCard order={o} {me} onagain={() => again(o)} onover={() => drop(o)} />
		{/each}

		{#if !orders || !mover}
			{#if !flow.trouble}<Spinner show label="Reading the chain" />{/if}
		{:else if signed}
			<Card title={`Creating ${form.symbol}`}>
				<Spinner show label="Signed. Waiting for Magi to carry it out" />
				<LongWait what={order ? orderMemo(order) : ''} />
			</Card>
		{:else if orders.length && !another}
			<div>
				<Button variant="soft" onclick={() => (another = true)}>Make another token</Button>
			</div>
		{:else}
			<Card title="Your token">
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
						<input autocomplete="off" maxlength="64" placeholder="My coin" bind:value={form.name} />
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
					<StatRow label="Token" value={`${DEPLOY_FEE} ${hbd}`} />
					{#if form.staking === 'yes'}
						<StatRow label="Staking" value={`${DEPLOY_FEE} ${hbd}`} />
					{/if}
					<StatRow label="Its pool on OsaSwap" value={`${DEPLOY_FEE} ${hbd}`} />
				</div>
				<p class="text">
					magi.dao looks at every new token first, in a day or two. If it says no, all {inHbd(
						price
					)}
					{hbd} come back. Names that live off another project or a large coin get a no.
				</p>
				<p class="text">Once made, only the supply can grow, up to the maximum.</p>

				{#if flow.problem}
					<div class="said">
						<ProblemNotice problem={flow.problem} onretry={create} inline bind:busy={mending} />
					</div>
				{/if}
				{#if flow.busy}
					<Spinner show label="Confirm in your wallet" />
				{:else if !canMend(flow.problem?.fix)}
					<Button
						variant="primary"
						full
						disabled={busy || !!flow.trouble || 'problem' in ready || !!nameNote}
						onclick={create}>Create {form.symbol || 'the token'} ({inHbd(price)} {hbd})</Button
					>
					{#if form.symbol && 'problem' in ready}<p class="note">{ready.problem}</p>{/if}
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
	.text {
		margin: 0 0 1rem;
	}
	.note {
		margin: 0.75rem 0 0;
		font-size: 13px;
		color: var(--dash-text-muted);
	}
</style>
