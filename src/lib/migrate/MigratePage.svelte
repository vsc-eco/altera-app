<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import type { Aioha } from '@aioha/aioha';
	import { openConnect } from '$lib/auth/connectModal';
	import { getAuth } from '$lib/auth/store';
	import { sendCalls } from '$lib/magiTransactions/contractCalls';
	import { explain, HELP, MAGI_FULL } from '$lib/magiTransactions/problem';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import { canMend } from '$lib/magiTransactions/mend';
	import { formatUnits } from '$lib/pools/listing';
	import { heAgreed } from './heNodes';
	import { heRewards, rewardCalls, type HeReward } from '$lib/staking/rewards';
	import Button from '$lib/ui/Button.svelte';
	import Card from '$lib/ui/Card.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import PageHeader from '$lib/ui/PageHeader.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import StatRow from '$lib/ui/StatRow.svelte';
	import { getHbdAssetName } from '../../client';
	import {
		cancelCall,
		callFor,
		deploy,
		DEPLOY_FEE,
		rcLeft,
		send,
		sendBatches,
		tryLive
	} from './calls';
	import { turn } from './turns';
	import { fetchSnapshot, fetchStatus, filesOpen, type Line, type NameStatus } from './files';
	import { Flow } from './flow.svelte';
	import { preview, tokenNamed, tokensOf, type HeToken, type Preview } from './hiveEngine';
	import { checkLists, type Lists } from './lists';
	import LongWait from './LongWait.svelte';
	import PreviewCard from './PreviewCard.svelte';
	import { chainNow, markOf, readMigration, type Migration } from './state';
	import { button, delay, STEPS, text } from './words';

	const auth = $derived(getAuth()());
	/** Only a Hive wallet has a name here. */
	const me = $derived(auth.value?.username);
	const hbd = getHbdAssetName();

	/** This account's tokens, and the one of the link, whoever issued it. */
	let tokens = $state.raw<HeToken[] | null>(null);
	let symbol = $state('');
	let seen = $state.raw<Preview | null>(null);
	/** The published lists, once they match the chain. */
	let lists = $state.raw<(Lists & { excluded: Line[] }) | null>(null);
	let listsFor = '';
	/** Of the service, while the snapshot is on its way or can be asked for. */
	let status = $state.raw<NameStatus | null>(null);
	let head = $state(0);
	let sure = $state(false);
	let stopping = $state(false);
	/** A notice signs what was missing. */
	let mending = $state(false);
	/** What the last button was, for "try again" after a fix. */
	let again: () => unknown = () => flow.look();
	/** What goes on earning when the token goes live, and what cannot yet. */
	let earn = $state.raw<(Awaited<ReturnType<typeof rewardCalls>> & { failed?: boolean }) | null>(
		null
	);
	let withRewards = $state(true);

	const flow = new Flow<Migration>({
		read,
		mark: markOf,
		scope: () => `${me}:${symbol}`
	});
	const m = $derived(flow.now);
	/** From the click until the batches are through or it stops. */
	let sending = $state(false);
	/** Set while this list waits for its turn to send. */
	let queue = $state.raw<{ slots: number; lists: number } | null>(null);
	const busy = $derived(!!flow.busy || mending || sending);

	const rate = (r: HeReward) =>
		`${formatUnits(r.units, r.decimals)} ${r.pays} every ${r.hours === 1 ? 'hour' : `${r.hours} hours`}`;

	const token = $derived(tokens?.find((t) => t.symbol === symbol));
	const amount = (units: bigint) => formatUnits(units, m?.entry?.decimals ?? 0);
	const largest = $derived.by(() => {
		if (!lists) return [];
		const sum: Record<string, { liquid: bigint; staked: bigint }> = {};
		const of = (account: string) => (sum[account] ??= { liquid: 0n, staked: 0n });
		for (const r of lists.liquid) of(r.account).liquid += BigInt(r.value);
		for (const r of lists.staking) {
			const [kind, account] = r.account.split('|');
			// s: own stake, d: lent out, u and w: on their way back. An i row repeats what d rows say.
			if (kind !== 'i') of(account).staked += BigInt(r.value.split('/')[0]);
		}
		return Object.entries(sum)
			.sort(([, a], [, b]) => (a.liquid + a.staked < b.liquid + b.staked ? 1 : -1))
			.slice(0, 20);
	});

	const steps = $derived(
		STEPS.filter((s) => !s.staking || (m?.entry ? m.entry.stake : token?.stakingEnabled))
	);
	const current = $derived(
		m?.step === 'done' ? steps.length : steps.findIndex((s) => m && s.at.includes(m.step))
	);
	const deploying = $derived(m?.step === 'deploy_token' || m?.step === 'deploy_stake');
	/** Something is on its way that shows up by itself. */
	const waiting = $derived(
		!!flow.sent ||
			(!!m && (['snapshot', 'approval', 'pool'].includes(m.step) || (deploying && !!m.sent)))
	);
	/** A click that will get no answer, and is one that can be asked again now. */
	const unanswered = $derived(
		m?.step === 'snapshot' &&
			Number(status?.request) === m.block &&
			(status?.code === 'often' || status?.code === 'old')
	);
	const tooSoon = $derived(!!status?.next && status.next * 1000 > Date.now());
	const late = $derived(m?.step === 'snapshot' ? delay(status, m, head) : '');

	async function read(): Promise<Migration | undefined> {
		if (!symbol || !me) return;
		const [asked, account] = [symbol, me];
		const now = await readMigration(asked, account);
		const old = () => asked !== symbol || account !== me;
		if (old()) return;
		if (now.step === 'request' || now.step === 'snapshot') {
			const [s, at] = await Promise.all([
				fetchStatus(now.name),
				now.step === 'snapshot' ? chainNow() : null
			]);
			if (old()) return;
			[status, head] = [s, at?.block ?? 0];
		}
		if (now.step === 'request' && !seen) void lookAtHiveEngine(asked);
		if (now.step === 'finalize') {
			// Hive Engine being away must not keep the token from going live.
			const next = await heAgreed((find) => heRewards(asked, find))
				.then((r) => rewardCalls(now, account, r.stakers))
				.catch((err) => {
					console.error('Could not read the rewards', err);
					return { calls: [], starts: [], later: [], failed: true };
				});
			if (old()) return;
			earn = next;
		}
		const id = now.entry ? `${now.name}/${now.entry.block}` : '';
		if (id === listsFor || !now.entry) return now;
		const files = await fetchSnapshot(now.name, now.entry.block);
		const checked = checkLists(files.holders, files.staking, now.entry, now);
		if (old()) return;
		lists = { ...checked, excluded: files.excluded };
		listsFor = id;
		return now;
	}

	async function lookAtHiveEngine(asked: string) {
		try {
			const p = await preview(asked);
			if (asked === symbol) seen = p;
		} catch (err) {
			if (asked === symbol) flow.trouble = explain(err);
		}
	}

	async function pick(s: string) {
		symbol = s;
		[seen, earn, lists, listsFor, status, head] = [null, null, null, '', null, 0];
		[withRewards, sure, stopping] = [true, false, false];
		again = () => flow.look();
		flow.reset();
		const url = new URL(location.href);
		url.searchParams.set('token', s);
		history.replaceState(history.state, '', url);
		await flow.look();
	}

	const copies = (step?: string) => step === 'token_batches' || step === 'stake_batches';
	/** The page is gone, or the person pressed stop: no more batches. */
	let left = false;
	onDestroy(() => (left = true));

	/** The slot of the last batches. */
	let sentIn = 0;
	/** Waits for the list's turn (turns.ts). False when the person stopped it or left. */
	async function ourTurn(token: string, account: string) {
		const over = () => stopping || left || account !== me;
		// A stop counts at once.
		const rest = async (seconds: number) => {
			for (; seconds > 0 && !over(); seconds--) await new Promise((r) => setTimeout(r, 1000));
		};
		try {
			for (;;) {
				const t = await turn(token, sentIn);
				if (over()) return false;
				if (!t.slots) {
					sentIn = t.slot;
					return true;
				}
				queue = t;
				await rest(t.slots > 2 ? 20 : 3);
			}
		} catch {
			return !over(); // the node does not answer, and sending says so
		} finally {
			queue = null;
		}
	}

	/** One click sends all batches, one transaction after the other. */
	async function copyAll(wallet: Aioha, account: string) {
		if (sending) return;
		[stopping, sending] = [false, true];
		try {
			await copyOn(wallet, account);
		} finally {
			sending = false;
		}
	}

	async function copyOn(wallet: Aioha, account: string) {
		let full = 0;
		for (let shown = flow.now; shown && copies(shown.step); shown = flow.now) {
			const at = shown;
			const list = at.step === 'stake_batches' ? lists?.stake : lists?.token;
			if (!list) return;
			if (!(await ourTurn(at.token!, account))) return;
			await flow.act('next', at, () => sendBatches(wallet, account, at, list));
			// Says nothing about the batch: it goes again, at its next turn.
			if (flow.problem?.title !== MAGI_FULL) full = 0;
			else if (++full < 5) flow.problem = null;
			// Without any of these somebody else was faster, which is fine.
			if (flow.problem || flow.trouble || flow.sent || stopping || left || account !== me) return;
		}
	}

	async function next() {
		const [shown, wallet, account] = [flow.now, auth.value?.aioha, me];
		if (!shown || !wallet || !account || flow.busy) return;
		again = next;
		sure = false;
		if (copies(shown.step)) return copyAll(wallet, account);
		await flow.act('next', shown, async () => {
			if (shown.step === 'deploy_token' || shown.step === 'deploy_stake')
				return deploy(wallet, account, shown);
			if (shown.step === 'finalize') {
				const live = [callFor(shown)!, ...((withRewards && earn?.calls) || [])];
				if (lists) await tryLive(account, shown, lists, live);
				if (live.length > 1) return sendCalls(auth.value, live);
			}
			const step = shown.step === 'snapshot' ? 'request' : shown.step;
			return send(wallet, account, callFor({ ...shown, step })!, rcLeft(shown));
		});
	}

	function cancel() {
		const [shown, wallet, account] = [flow.now, auth.value?.aioha, me];
		const call = shown && cancelCall(shown);
		if (!call || !wallet || !account) return;
		if (!sure) return (sure = true);
		again = cancel;
		return flow.act('cancel', shown, () => send(wallet, account, call));
	}

	/** A step after the snapshot signs a list, so the list has to be here and right. */
	const needsLists = $derived(!!m?.entry && current >= 2 && current < steps.length);
	const progress = $derived.by(() => {
		if (!lists || m?.batch === undefined) return '';
		const n = (m.step === 'stake_batches' ? lists.stake : lists.token).payloads.length;
		return `${m.batch} of ${n} ${n === 1 ? 'batch is' : 'batches are'} in.`;
	});

	// The wallet can sign in after the page is up, or change accounts.
	$effect(() => {
		const account = me;
		if (!filesOpen() || !account) return;
		untrack(() => void load(account));
	});

	async function load(account: string) {
		[tokens, symbol] = [null, ''];
		flow.reset();
		const wanted = new URL(location.href).searchParams.get('token');
		try {
			const own = await tokensOf(account);
			const other =
				wanted && !own.some((t) => t.symbol === wanted) ? await tokenNamed(wanted) : undefined;
			if (account !== me) return;
			tokens = other ? [...own, other] : own;
			const first =
				tokens.find((t) => t.symbol === wanted) ?? (tokens.length === 1 ? tokens[0] : undefined);
			if (first) await pick(first.symbol);
		} catch (err) {
			if (account === me) flow.trouble = explain(err);
		}
	}
	const lookAgain = () => (tokens ? flow.look() : me ? load(me) : undefined);

	async function disconnect() {
		const here = location.pathname + location.search;
		await auth.value?.logout();
		// Signing out goes to the front page. The person is not done here.
		location.href = here;
	}

	let copied = $state(false);
	async function copyLink() {
		await navigator.clipboard.writeText(location.href);
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}

	onMount(() => {
		let n = 0;
		const timer = setInterval(() => {
			n++;
			// Money on its way is no reason to stand still: what was signed before it shows up.
			if (flow.busy || !(waiting || flow.trouble || m?.renewing)) return;
			// The DAO takes hours or days.
			if (m?.step === 'approval' && !flow.trouble && n % 10) return;
			void lookAgain();
		}, 6000);
		return () => clearInterval(timer);
	});

	const goLiveWithout = () => {
		withRewards = false;
		return next();
	};
</script>

<PageHeader
	title="Move a Hive Engine token to Magi"
	subtitle="Everybody who holds it gets the same balance here."
	spacing="page"
/>

{#snippet writeToUs()}
	<Button variant="soft" href={HELP.href} target="_blank" rel="noopener">{HELP.label}</Button>
{/snippet}

<div class="stack">
	{#if !filesOpen() || m?.step === 'closed'}
		<Notice title="Moving tokens over is not open yet." />
	{:else if !me}
		{#if auth.status === 'pending'}
			<Spinner show label="Looking for your wallet" />
		{:else if auth.value}
			<Notice tone="warn" title="This needs the Hive account that issued the token.">
				You are connected with another kind of wallet.
				{#snippet actions()}
					<Button variant="soft" onclick={disconnect}>Disconnect it</Button>
				{/snippet}
			</Notice>
		{:else}
			<Notice tone="warn" title="Connect the Hive account that issued the token." />
			<Button variant="primary" onclick={() => openConnect()}>Connect</Button>
		{/if}
	{:else}
		{#if flow.trouble}
			<ProblemNotice problem={flow.trouble} onretry={lookAgain} />
		{/if}

		<Card title="Your tokens on Hive Engine">
			{#if !tokens}
				{#if !flow.trouble}<Spinner show label="Asking Hive Engine" />{/if}
			{:else if !tokens.length}
				<p>
					@{me} has issued no token on Hive Engine. If another account of yours did, switch to it at the
					top right.
				</p>
			{:else}
				<div class="tokens">
					{#each tokens as t (t.symbol)}
						<button
							type="button"
							class="token"
							aria-pressed={t.symbol === symbol}
							disabled={busy}
							onclick={() => pick(t.symbol)}
							><b>{t.symbol}</b>
							{t.issuer === me ? t.name : `of @${t.issuer}`}</button
						>
					{/each}
				</div>
			{/if}
		</Card>

		{#if m && token}
			{#if m.step === 'request'}
				<PreviewCard {m} {me} {token} {seen} {status} bind:busy={mending} />
			{/if}

			{#if m.entry && lists}
				<Card
					title={`Snapshot for your click in Hive block ${m.entry.block.toLocaleString('en-US')}`}
				>
					<StatRow label="Name" value={`${m.entry.tokenName} (${m.symbol.replaceAll('.', '')})`} />
					<StatRow label="Given out" value={amount(m.entry.total)} strong />
					<StatRow label="Of it staked" value={amount(m.entry.staked)} />
					<StatRow
						label="Can be minted later"
						hint="What was left to issue on Hive Engine. Burned tokens stay burned."
						value={amount(m.entry.maxSupply - m.entry.total)}
					/>
					<StatRow label="Holders with a liquid balance" value={String(m.entry.holders)} />
					<details>
						<summary>The {largest.length} largest balances</summary>
						{#each largest as [account, has] (account)}
							<StatRow
								label={account}
								value={has.staked
									? `${amount(has.liquid + has.staked)} (${amount(has.staked)} staked)`
									: amount(has.liquid)}
							/>
						{/each}
					</details>
					{#if lists.excluded.length}
						<details>
							<summary>Left out: {lists.excluded.length}</summary>
							{#each lists.excluded as x (x.account + x.reason)}
								<StatRow label={`${x.account}: ${x.reason}`} value={amount(BigInt(x.amount))} />
							{/each}
						</details>
					{/if}
				</Card>
			{/if}

			<Card title="Steps">
				{#if current >= 0}
					<ol>
						{#each steps as s, i (s.title)}
							<li class:past={i < current} aria-current={i === current ? 'step' : undefined}>
								{s.title}
							</li>
						{/each}
					</ol>
				{/if}
				<p class="text">
					{late || text(m, me, token.issuer)}
					{progress}
				</p>
				{#if queue}
					<p class="text">
						{queue.lists > 1
							? `${queue.lists} lists are being copied right now and take turns, so that swaps go through as always. Yours is next in about ${queue.slots > 2 ? `${Math.round(queue.slots / 2)} minutes` : 'a minute'}.`
							: 'The next batches go out in some seconds.'}
					</p>
				{/if}
				{#if deploying && m.failed === 'refused' && !m.sent}
					<p class="text">
						Magi did not take the last contract. Its {DEPLOY_FEE}
						{hbd} are on your Magi account, nothing is lost. Try again: if your Hive wallet needs them,
						the page brings them over.
					</p>
				{:else if deploying && m.failed === 'never' && !m.sent}
					<p class="text">Hive did not take the last try, and nothing was paid. Sign again.</p>
				{/if}

				{#if m.step === 'finalize' && earn}
					{#each earn.starts as r (r.pays + r.staked)}
						<label class="earn">
							<input type="checkbox" bind:checked={withRewards} />
							Stakers{r.staked === symbol ? '' : ` of ${r.staked}`} go on earning {rate(r)}, as on
							Hive Engine. You can change it later.
						</label>
					{/each}
					{#each earn.later as r (r.pays + r.staked)}
						<p class="note">
							{rate(r)} for stakers of {r.staked}: this starts once {r.pays} and {r.staked} are both on
							Magi and their owners say so.
						</p>
					{/each}
					{#if earn.failed}
						<p class="note">
							Hive Engine does not say now what stakers earn there. You can go live all the same and
							start it later: Portfolio, Stake, "What stakers earn".
						</p>
					{/if}
				{/if}

				{#if flow.problem}
					<div class="problem">
						<ProblemNotice
							problem={flow.problem}
							onretry={() => again()}
							inline={!waiting}
							bind:busy={mending}
						/>
						{#if m.step === 'finalize' && withRewards && earn?.calls.length}
							<Button variant="ghost" disabled={busy} onclick={goLiveWithout}
								>Go live without the rewards, and start them later</Button
							>
						{/if}
						{#if m.step === 'finalize'}{@render writeToUs()}{/if}
						{#if copies(m.step)}
							<p class="note">
								Somebody else can go on from here too, from any Hive account with RC on Magi.
								<button type="button" class="link" onclick={copyLink}
									>{copied ? 'Copied' : 'Copy the link'}</button
								>
							</p>
						{/if}
					</div>
				{/if}

				{#if flow.sent && !flow.busy}
					<Spinner show label="Signed. Waiting for Magi to carry it out" />
				{:else if m.sent}
					<Spinner show label="The contract is on its way. This takes about a minute" />
				{:else if m.renewing && deploying}
					<Spinner show label="Magi changed its witnesses. New files come within minutes" />
				{:else if waiting && !flow.busy}
					<Spinner show label="Waiting" />
				{/if}
				{#if m.step === 'approval' || m.step === 'pool'}
					<div class="cancel">{@render writeToUs()}</div>
				{:else if m.step !== 'snapshot' && !flow.busy && (flow.sent || m.sent || (m.renewing && deploying))}
					<LongWait what={markOf(m)} />
				{/if}
				{#if (!waiting || flow.busy || unanswered) && !(m.renewing && deploying) && !m.sent && (button(m.step) || unanswered)}
					<Button
						variant={canMend(flow.problem?.fix) ? 'secondary' : 'primary'}
						full
						loading={flow.busy === 'next' || sending}
						disabled={busy ||
							!!flow.trouble ||
							(needsLists && !lists) ||
							(m.step === 'finalize' && !earn) ||
							(m.step === 'request' && (!seen || tooSoon)) ||
							(m.step === 'snapshot' && tooSoon)}
						onclick={next}
						>{m.step === 'snapshot' ? 'Ask for a new snapshot' : button(m.step)}</Button
					>
					{#if copies(m.step) && sending}
						<div class="cancel">
							<Button variant="ghost" disabled={stopping} onclick={() => (stopping = true)}
								>{stopping ? 'Stopping after this one' : 'Stop after this one'}</Button
							>
						</div>
					{/if}
				{:else if m.step === 'done'}
					<p class="note">
						Holders see it in their Portfolio under Custom{m.stake ? ', and stake it there' : ''}.
						{m.stake ? '' : 'You can add staking there too.'} The pool is still empty: the first liquidity
						sets the price.
					</p>
					<Button variant="primary" href="/pools?kind=custom">Add the first liquidity</Button>
				{:else if ['taken', 'unknown', 'stays', 'not_issuer', 'declined'].includes(m.step) && !waiting}
					{@render writeToUs()}
				{/if}
				{#if m.step === 'declined'}<div class="cancel">{@render writeToUs()}</div>{/if}
				{#if cancelCall(m) && !m.sent && !flow.sent && !m.helper}
					<div class="cancel">
						<Button
							variant="ghost"
							loading={flow.busy === 'cancel'}
							disabled={busy || !!flow.trouble}
							onclick={cancel}
						>
							{sure
								? m.step === 'snapshot' || m.step === 'deploy_token'
									? 'Really take it back? It costs nothing, and you can start again.'
									: m.step === 'start'
										? 'Really take it back? The contract you paid for is used when you start again.'
										: `Really cancel? The contracts you paid for cannot be used again, and a new start costs new fees.`
								: 'Cancel this migration'}
						</Button>
					</div>
				{/if}
			</Card>
		{:else if token && !flow.trouble}
			<Spinner show label="Looking where it stands" />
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
	ol {
		margin: 0 0 1rem;
		padding-left: 1.5rem;
		color: var(--dash-text-muted);
		line-height: 1.8;
		list-style: decimal;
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
	.earn {
		display: flex;
		align-items: flex-start;
		gap: 0.6rem;
		margin: 0 0 1rem;
	}
	.earn input {
		flex: none;
		margin-top: 0.25rem;
	}
	.note {
		margin: 0 0 1rem;
		font-size: 13px;
		color: var(--dash-text-muted);
	}
	details {
		margin-top: 0.75rem;
	}
	summary {
		cursor: pointer;
	}
	.problem {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin: 0 0 1rem;
	}
	.problem .note {
		margin: 0;
	}
	.link {
		padding: 0;
		border: none;
		background: none;
		color: var(--dash-text-primary);
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}
	.cancel {
		margin-top: 0.75rem;
		text-align: center;
	}
</style>
