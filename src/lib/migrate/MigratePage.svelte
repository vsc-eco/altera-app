<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type { Aioha } from '@aioha/aioha';
	import { openConnect } from '$lib/auth/connectModal';
	import { getAuth } from '$lib/auth/store';
	import { sendCalls } from '$lib/magiTransactions/contractCalls';
	import { awaitL2Result } from '$lib/magiTransactions/l2Result';
	import { formatUnits } from '$lib/pools/listing';
	import { heRewards, rewardCalls, type HeReward } from '$lib/staking/rewards';
	import Button from '$lib/ui/Button.svelte';
	import Card from '$lib/ui/Card.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import PageHeader from '$lib/ui/PageHeader.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import StatRow from '$lib/ui/StatRow.svelte';
	import { getHbdAssetName } from '../../client';
	import { cancelCall, callFor, deploy, DEPLOY_FEE, send, sendBatches } from './calls';
	import { fetchSnapshot, filesOpen, type Line } from './files';
	import { preview, tokensOf, type HeToken, type Preview } from './hiveEngine';
	import { checkLists, type Lists } from './lists';
	import { readMigration, sameStep, type Migration, type Step } from './state';

	const auth = $derived(getAuth()());
	const me = $derived(auth.value?.username);
	const hbd = getHbdAssetName();

	let tokens = $state<HeToken[] | null>(null);
	let symbol = $state('');
	let m = $state<Migration | null>(null);
	let seen = $state<Preview | null>(null);
	/** The published lists, once they match the chain. */
	let lists = $state.raw<(Lists & { excluded: Line[] }) | null>(null);
	let listsFor = '';
	let busy = $state('');
	/** Of what was signed, and of the last look at the chain, which mends itself. */
	let error = $state('');
	let trouble = $state('');
	/** The two machines disagreed, which ends the request. */
	let voided = $state(false);
	let sure = $state(false);
	/** What goes on earning when the token goes live, and what cannot yet. */
	let earn = $state.raw<Awaited<ReturnType<typeof rewardCalls>> | null>(null);
	let withRewards = $state(true);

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

	/** What the list shows. A step without staking is left out. */
	const STEPS: Array<{ title: string; at: Step[]; staking?: true }> = [
		{ title: 'Ask for the snapshot', at: ['request'] },
		{ title: 'Snapshot, by our two machines', at: ['snapshot'] },
		{ title: 'Create the token contract', at: ['deploy_token'] },
		{ title: 'Sign the holder list', at: ['start'] },
		{ title: 'Create the staking contract', at: ['deploy_stake'], staking: true },
		{ title: 'Sign the staking list', at: ['attach_stake'], staking: true },
		{ title: 'Copy the balances', at: ['token_batches'] },
		{ title: 'Copy the stakes', at: ['stake_batches'], staking: true },
		{ title: 'Go live', at: ['finalize'] },
		{ title: 'List the token on OsaSwap', at: ['list_token', 'approval'] },
		{ title: 'Create the pool', at: ['pool', 'init_pool'] },
		{ title: 'List the pool', at: ['list_pool'] }
	];
	const steps = $derived(
		STEPS.filter((s) => !s.staking || (m?.entry ? m.entry.stake : token?.stakingEnabled))
	);
	const current = $derived(
		m?.step === 'done' ? steps.length : steps.findIndex((s) => m && s.at.includes(m.step))
	);

	const BUTTON: Partial<Record<Step, string>> = {
		request: 'Start the migration',
		deploy_token: `Create the token contract (${DEPLOY_FEE} ${hbd})`,
		start: 'Sign the holder list',
		deploy_stake: `Create the staking contract (${DEPLOY_FEE} ${hbd})`,
		attach_stake: 'Sign the staking list',
		token_batches: 'Send the next batches',
		stake_batches: 'Send the next batches',
		finalize: 'Go live',
		list_token: 'List the token',
		init_pool: 'Set up the pool',
		list_pool: 'List the pool'
	};
	const TEXT: Partial<Record<Step, string>> = {
		closed: 'Moving tokens over is not open yet.',
		taken: 'Magi already has a token with this name, so this one cannot move over.',
		unknown: 'This token is not on the list of Hive Engine tokens. Ask us to add it.',
		stays:
			'This token stays on Hive Engine. It carries the name of a large coin or is a wrapped coin, and only the real one can have that name here.',
		not_issuer: 'Only the account that issued this token on Hive Engine can move it.',
		stopped: 'New migrations are stopped for now. Nothing is lost, try again later.',
		request:
			'Your signature sets the moment: everybody gets what they hold on Hive Engine in that block. Tell your holders first. What they buy or sell there afterwards does not count here.',
		snapshot:
			'Two machines read every balance at that block and must agree to the last digit. This takes some minutes. You can close the page. They do this three times in five days for a token, after that once a day.',
		deploy_token:
			'Check the list above. Then create the contract. You own it. Nobody can move the token before you go live.',
		start: 'With this signature the contract takes exactly the holder list above, and no other.',
		deploy_stake: 'This token has staked balances. They go into a contract of their own.',
		attach_stake: 'With this signature the contract takes exactly the staking list, and no other.',
		token_batches: 'Anybody may send these, in any number of visits. It goes on where it stopped.',
		stake_batches: 'Anybody may send these, in any number of visits. It goes on where it stopped.',
		finalize: 'Every balance is in and adds up. After this everybody can move their tokens.',
		list_token: 'This puts the token on OsaSwap.',
		approval: 'magi.dao has to approve this name before it can be traded. Nothing to do for you.',
		pool: 'We create the pool with HBD for you and pay for it. This takes some minutes.',
		init_pool: 'This ties the pool to your token.',
		list_pool: 'The pool starts empty. The first person who adds liquidity sets the price.',
		done: 'The token is on Magi and on OsaSwap.'
	};
	/** Percent of the living supply in contracts that do not give it back. */
	const stuck = $derived(
		seen && token ? (seen.inContracts / (Number(token.supply) - seen.burned || 1)) * 100 : 0
	);
	const deploying = $derived(m?.step === 'deploy_token' || m?.step === 'deploy_stake');
	const waiting = $derived(
		!!m && (m.step === 'snapshot' || m.step === 'pool' || (deploying && !!m.sent))
	);

	const words = (err: unknown) => (err instanceof Error ? err.message : String(err));

	async function look() {
		try {
			const now = await read();
			if (now?.step === 'request' && !seen) {
				const p = await preview(now.symbol);
				if (now.symbol === symbol) seen = p;
			}
			trouble = '';
			return now;
		} catch (err) {
			trouble = words(err);
		}
	}

	async function read() {
		if (!symbol || !me) return;
		const [asked, account] = [symbol, me];
		const now = await readMigration(asked, account);
		if (asked !== symbol || account !== me) return;
		if (now.step !== 'request') voided = false;
		else if (m?.step === 'snapshot' && !now.lapsed && busy !== 'cancel') voided = true;
		m = now;
		if (now.step === 'finalize') {
			const found = (await heRewards(asked)).stakers;
			const next = await rewardCalls(now, account, found);
			if (asked !== symbol || account !== me) return;
			earn = next;
		}
		const id = now.entry ? `${now.name}/${now.entry.block}` : '';
		if (id === listsFor || !now.entry) return now;
		const files = await fetchSnapshot(now.name, now.entry.block);
		const checked = checkLists(files.holders, files.staking, now.entry, now);
		if (asked !== symbol) return;
		lists = { ...checked, excluded: files.excluded };
		listsFor = id;
		return now;
	}

	async function pick(s: string) {
		symbol = s;
		m = null;
		seen = null;
		earn = null;
		withRewards = true;
		lists = null;
		listsFor = '';
		error = trouble = '';
		sure = voided = false;
		const url = new URL(location.href);
		url.searchParams.set('token', s);
		history.replaceState(history.state, '', url);
		await look();
	}

	async function act(
		shown: Migration,
		run: (wallet: Aioha, me: string) => Promise<string | void>,
		what: string
	) {
		const wallet = auth.value?.aioha;
		if (!wallet || !me) return;
		busy = what;
		error = '';
		sure = false;
		try {
			// The screen can be behind the chain: another tab, or a look that failed. A
			// second deploy costs a second fee, so nothing is signed from memory.
			const now = await read();
			if (now && sameStep(now, shown)) {
				const tx = await run(wallet, me);
				if (tx) await arrived(tx, shown);
			}
		} catch (err) {
			error = words(err);
		}
		await look();
		busy = '';
	}

	/**
	 * Waits until the chain shows what a transaction did. Magi reports it as
	 * included before it is carried out, and offering the same button in between
	 * asks for a second signature.
	 */
	async function arrived(tx: string, shown: Migration) {
		for (const end = Date.now() + 120_000; Date.now() < end; ) {
			const res = await awaitL2Result(tx, { timeoutMs: 0 });
			const now = await look();
			// Before the refusal: batches signed twice, or sent by somebody else as well,
			// fail the second time although the step is done.
			if (now && !sameStep(now, shown)) return;
			if (res.state === 'failed') throw new Error(`Magi refused it: ${res.error}`);
			await new Promise((r) => setTimeout(r, 3000));
		}
		throw new Error('Magi has not carried this out yet. Look again in a minute before you retry.');
	}

	function next() {
		const shown = m;
		if (!shown) return;
		const batches = shown.step === 'stake_batches' ? lists?.stake : lists?.token;
		return act(
			shown,
			(wallet, me) => {
				if (shown.step === 'deploy_token' || shown.step === 'deploy_stake')
					return deploy(wallet, me, shown);
				if (shown.step === 'token_batches' || shown.step === 'stake_batches')
					return sendBatches(wallet, me, shown, batches!);
				if (shown.step === 'finalize' && withRewards && earn?.calls.length)
					return sendCalls(auth.value, [callFor(shown)!, ...earn.calls]);
				return send(wallet, me, callFor(shown)!);
			},
			'next'
		);
	}

	function cancel() {
		const shown = m;
		const call = shown && cancelCall(shown);
		if (!call) return;
		if (!sure) sure = true;
		else return act(shown, (wallet, me) => send(wallet, me, call), 'cancel');
	}

	/** A step after the snapshot signs a list, so the list has to be here and right. */
	const needsLists = $derived(!!m?.entry && current >= 2 && current < steps.length);
	const progress = $derived.by(() => {
		if (!lists || m?.batch === undefined) return '';
		const n = (m.step === 'stake_batches' ? lists.stake : lists.token).payloads.length;
		return `${m.batch} of ${n} batches are in.`;
	});

	// The wallet can sign in after the page is up, or change accounts.
	$effect(() => {
		const account = me;
		if (!filesOpen() || !account) return;
		untrack(() => void load(account));
	});

	async function load(account: string) {
		tokens = m = null;
		symbol = '';
		const wanted = new URL(location.href).searchParams.get('token');
		try {
			const list = await tokensOf(account);
			if (account !== me) return;
			tokens = list;
			trouble = '';
			const first =
				list.find((x) => x.symbol === wanted) ?? (list.length === 1 ? list[0] : undefined);
			if (first) await pick(first.symbol);
		} catch (err) {
			trouble = words(err);
		}
	}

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
	title="Move a Hive Engine token to Magi"
	subtitle="Everybody who holds it gets the same balance here."
	spacing="page"
/>

<div class="stack">
	{#if !filesOpen() || m?.step === 'closed'}
		<Notice title={TEXT.closed} />
	{:else if !me}
		{#if auth.status === 'pending'}
			<Spinner label="Looking for your wallet" />
		{:else}
			<Notice tone="warn" title="Connect the Hive account that issued the token.">
				{#if auth.value}You are connected with another wallet. Disconnect it first.{/if}
			</Notice>
			{#if !auth.value}
				<Button variant="primary" onclick={() => openConnect()}>Connect</Button>
			{/if}
		{/if}
	{:else}
		{#each [error, trouble].filter(Boolean) as text (text)}
			<Notice tone="error">{text}</Notice>
		{/each}

		<Card title="Your tokens on Hive Engine">
			{#if !tokens}
				{#if !trouble}<Spinner label="Asking Hive Engine" />{/if}
			{:else if !tokens.length}
				<p>@{me} has issued no token on Hive Engine.</p>
			{:else}
				<div class="tokens">
					{#each tokens as t (t.symbol)}
						<button
							type="button"
							class="token"
							aria-pressed={t.symbol === symbol}
							disabled={!!busy}
							onclick={() => pick(t.symbol)}><b>{t.symbol}</b> {t.name}</button
						>
					{/each}
				</div>
			{/if}
		</Card>

		{#if m && token}
			{#if m.step === 'request'}
				<Card title="What will move">
					<div class="notices">
						{#if m.lapsed}
							<Notice tone="warn">Your last request is more than a day old. Ask again.</Notice>
						{/if}
						{#if voided}
							<Notice tone="warn" title="Our two machines did not get the same list.">
								Nothing was written. We have been called and are looking into it, so please wait for
								us before you ask again.
							</Notice>
						{/if}
						{#if m.byApproval}
							<Notice tone="warn" title={`magi.dao has to approve ${m.name.toUpperCase()}.`}>
								The token moves over like any other, but it cannot be traded before that. A large
								coin has this name, or a bridge links the token to another chain. If you run that
								bridge, close the Hive Engine side first. Otherwise the old and the new token both
								claim the same coins.
							</Notice>
						{/if}
						{#if seen?.rewards.length}
							<Notice
								tone="warn"
								title={`Rewards for ${seen.rewards.join(' and for ')} do not move.`}
							>
								Balances and stakes do. Hive Engine goes on paying these rewards in the old token,
								and nothing earned there after your click counts here.
							</Notice>
						{/if}
						{#if seen && stuck >= 1}
							<Notice
								tone="warn"
								title={`${stuck.toFixed(stuck < 10 ? 1 : 0)}% of all ${token.symbol} is in Hive Engine contracts and does not move.`}
							>
								It is in: {seen.contracts.join(', ')}. You cannot mint it here later either. What
								you can take out or pay out there, do that before you click.
							</Notice>
						{/if}
					</div>
					{#if seen}
						<StatRow label="Holders" value={seen.holders.toLocaleString('en-US')} />
						{#if token.stakingEnabled}
							<StatRow label="With staked tokens" value={seen.stakers.toLocaleString('en-US')} />
						{/if}
						{#each seen.earn as r (r.pays + r.staked)}
							<StatRow
								label={r.staked === symbol ? 'Stakers earn' : `Stakers of ${r.staked} earn`}
								hint={`The same amounts go on here from the day the ${r.pays === r.staked ? 'token is' : 'two tokens are'} live. Shared by stake at all times, without the lottery.`}
								value={rate(r)}
							/>
						{/each}
						<StatRow
							label="In Hive Engine pools"
							hint="Goes to the owners of the pool shares, by their share. The other side of the pool stays on Hive Engine."
							value={seen.inPools.toLocaleString('en-US')}
						/>
						<StatRow
							label="In open sell orders"
							hint="Goes back to the sellers."
							value={seen.inOrders.toLocaleString('en-US')}
						/>
						<StatRow
							label="In other Hive Engine contracts (left out)"
							hint="Reward pools, distributions and the like. It stays there, also after your click."
							value={seen.inContracts.toLocaleString('en-US')}
						/>
						<StatRow
							label="Burned (left out)"
							hint="What @null holds."
							value={seen.burned.toLocaleString('en-US')}
						/>
						<StatRow
							label="Fees"
							value={`${token.stakingEnabled ? '10 or 20' : '10'} ${hbd}`}
							hint="10 for the token and its pool together, and 10 more only if the token has staked balances. Paid from your Hive account."
						/>
						<StatRow
							label="RC to copy the balances"
							hint="RC come back by themselves within 5 days. HBD on your Magi account counts as RC, 1 HBD is 1,000, and comes back the same way."
							value={`about ${seen.rc.toLocaleString('en-US')}`}
						/>
					{:else}
						<Spinner label="Asking Hive Engine" />
					{/if}
				</Card>
			{/if}

			{#if m.entry && lists}
				<Card title={`Snapshot of Hive block ${m.entry.block.toLocaleString('en-US')}`}>
					<StatRow label="Name" value={`${m.entry.tokenName} (${m.symbol.replaceAll('.', '')})`} />
					<StatRow label="Given out" value={amount(m.entry.total)} strong />
					<StatRow label="Of it staked" value={amount(m.entry.staked)} />
					<StatRow
						label="You can mint later"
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
					{TEXT[m.step]}
					{progress}
					{#if deploying && m.sent}The contract is on its way.{/if}
					{#if deploying && m.lost}
						The last try did not come through. If your Hive account paid for it, the {DEPLOY_FEE}
						{hbd} are on your Magi account now.
					{/if}
				</p>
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
				{/if}
				{#if waiting}
					<Spinner label="Waiting" />
				{:else if BUTTON[m.step]}
					<Button
						variant="primary"
						loading={busy === 'next'}
						disabled={!!busy ||
							!!trouble ||
							(needsLists && !lists) ||
							(m.step === 'finalize' && !earn) ||
							(m.step === 'request' && !seen)}
						onclick={next}>{BUTTON[m.step]}</Button
					>
				{:else if m.step === 'done'}
					<p class="note">
						Holders see it in their Portfolio under Custom{m.stake ? ', and stake it there' : ''}.
						{m.stake ? '' : 'You can add staking there too.'}
					</p>
					<Button variant="primary" href="/pools?kind=custom">Open the pools</Button>
				{/if}
				{#if cancelCall(m) && !m.sent}
					<div class="cancel">
						<Button
							variant="ghost"
							loading={busy === 'cancel'}
							disabled={!!busy || !!trouble}
							onclick={cancel}
						>
							{sure
								? 'Really cancel? What you paid for contracts does not come back.'
								: 'Cancel this migration'}
						</Button>
					</div>
				{/if}
			</Card>
		{/if}
	{/if}
</div>

<style>
	.notices:not(:empty) {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin-bottom: 10px;
	}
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
	.cancel {
		margin-top: 0.75rem;
		text-align: center;
	}
</style>
