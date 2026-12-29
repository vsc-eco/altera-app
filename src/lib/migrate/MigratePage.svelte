<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { pushState, replaceState } from '$app/navigation';
	import { openConnect } from '$lib/auth/connectModal';
	import { getAuth } from '$lib/auth/store';
	import { switchUserPanelOpen } from '$lib/auth/switchUserStore';
	import { explain, HELP } from '$lib/magiTransactions/problem';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import { canMend } from '$lib/magiTransactions/mend';
	import Button from '$lib/ui/Button.svelte';
	import Card from '$lib/ui/Card.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import PageHeader from '$lib/ui/PageHeader.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import LogoField from '$lib/tokens/LogoField.svelte';
	import { heLogo } from '$lib/tokens/migratedIcons';
	import { getHbdAssetName } from '../../client';
	import { askToMove, DEPLOY_FEE, listToken, send } from './calls';
	import { fetchStatus, filesOpen, type NameStatus } from './files';
	import { Flow } from './flow.svelte';
	import { preview, tokenNamed, tokensOf, type HeToken, type Preview } from './hiveEngine';
	import LongWait from './LongWait.svelte';
	import { oneTab } from './oneTab';
	import PreviewCard from './PreviewCard.svelte';
	import { markOf, movable, nameOf, readMigration, unused, type Migration } from './state';
	import { delay, DOING, text, unanswered } from './words';

	const auth = $derived(getAuth()());
	/** Only a Hive wallet has a name here. */
	const me = $derived(auth.value?.username);
	const hbd = getHbdAssetName();

	/** What this account can move and has not finished. */
	let tokens = $state.raw<Array<HeToken & { begun: boolean }> | null>(null);
	/** What it has moved. */
	let over = $state.raw<string[]>([]);
	/** The one that is moving. */
	let token = $state.raw<HeToken | null>(null);
	const symbol = $derived(token?.symbol ?? '');
	let closed = $state(false);
	/** The name somebody typed, and why that token is not theirs to move. */
	let typed = $state('');
	let finding = $state(false);
	let refused = $state.raw<{ title: string; why?: string; help?: boolean } | null>(null);
	let seen = $state.raw<Preview | null>(null);
	/** The logo it brings along from Hive Engine, '' for none. Only then one can be picked. */
	let logo = $state('');
	let hasLogo = $state<string>();
	/** Of the services, until the list is there. */
	let status = $state.raw<NameStatus | null>(null);
	/** Contracts that are paid and not used. Null while a payment is still to be counted. */
	let free = $state<number | null>(0);
	/** A notice signs what was missing. */
	let mending = $state(false);
	/** The card has a button of its own that brings what is missing and goes on. */
	let short = $state<boolean>();

	const flow = new Flow<Migration>({ read, mark: markOf, scope: () => `${me}:${symbol}` });
	const m = $derived(flow.now);
	/** The one signature is still to come, or has to be given once more. */
	const toAsk = (at: Migration, s: NameStatus | null) =>
		at.step === 'request' || (at.step === 'snapshot' && !!unanswered(s, at));
	const asks = $derived(!!m && toAsk(m, status));
	const moving = $derived(!!m && !asks && !!DOING[m.step]);
	const signed = $derived(!!flow.sent || free === null);
	const pays = $derived(Math.max(0, (seen?.stakers ? 2 : 1) - (free ?? 0)));
	const tooSoon = $derived(!!status?.next && status.next * 1000 > Date.now());

	async function read(): Promise<Migration | undefined> {
		if (!symbol || !me) return;
		const [asked, account] = [symbol, me];
		const old = () => asked !== symbol || account !== me;
		const now = await readMigration(asked, account);
		const early = now.step === 'request' || now.step === 'snapshot';
		const s = early ? await fetchStatus(now.name) : null;
		const left = toAsk(now, s) ? await unused(account, now) : 0;
		if (old()) return;
		[status, free] = [s, left];
		if (toAsk(now, s) && !seen) void lookAtHiveEngine(asked, now.list, account);
		return now;
	}

	async function lookAtHiveEngine(asked: string, list: string, account: string) {
		const old = () => asked !== symbol || account !== me;
		try {
			const p = await preview(asked, list, account);
			if (!old()) seen = p;
		} catch (err) {
			if (!old()) flow.trouble = explain(err);
		}
	}

	/** A step of its own for the browser: Back goes to the tokens, not off the page. */
	function address(symbol = '', set = pushState) {
		const url = new URL(location.href);
		if ((url.searchParams.get('token') ?? '').trim().toUpperCase() === symbol) return;
		if (symbol) url.searchParams.set('token', symbol);
		else url.searchParams.delete('token');
		set(url, {});
	}

	async function pick(t: HeToken, set = pushState) {
		token = t;
		[seen, status, free, refused, typed] = [null, null, 0, null, ''];
		[logo, hasLogo] = ['', undefined];
		void heLogo(nameOf(t.symbol)).then((url) => {
			if (token === t) hasLogo = url ?? '';
		});
		flow.reset();
		address(t.symbol, set);
		await flow.look();
	}

	/** The one signature. All else is done for them, also with this page closed. */
	function go() {
		const [wallet, account, shown, what] = [auth.value?.aioha, me, m, seen];
		if (!wallet || !account || !shown) return;
		return flow.act('sign', shown, () =>
			oneTab(account, async () => {
				if (shown.step === 'declined')
					return send(wallet, account, listToken(shown.name, shown.token!));
				// Paid from another browser a moment ago: then the page shows that, and nothing is signed.
				const [before, now] = [free, await unused(account, shown)];
				free = now;
				if (!what || now === null || now !== before) return;
				return askToMove(wallet, account, shown, what.asks, pays, logo);
			})
		);
	}

	// The wallet can sign in after the page is up, or change accounts.
	$effect(() => {
		const account = me;
		if (!filesOpen() || !account) return;
		untrack(() => {
			void load(account);
		});
	});

	/** `list`: somebody asked for the tokens. Else a single one is opened right away. */
	async function load(account: string, list = false) {
		[tokens, token, refused] = [null, null, null];
		flow.reset();
		const wanted = new URL(location.href).searchParams.get('token');
		try {
			const own = await tokensOf(account);
			const can = await movable(
				own.map((t) => t.symbol),
				account
			);
			if (account !== me) return;
			closed = !can;
			const mine = own.flatMap((t) => (can?.[t.symbol] ? [{ ...t, ...can[t.symbol] }] : []));
			over = mine.flatMap((t) => (t.done ? [t.symbol] : []));
			const left = mine.filter((t) => !t.done);
			if (!wanted && !list && left.length === 1) await pick(left[0], replaceState);
			tokens = left;
			if (wanted && can) await find(wanted);
		} catch (err) {
			if (account === me) flow.trouble = explain(err);
		}
	}
	const lookAgain = () => (token ? flow.look() : me ? load(me) : undefined);

	/** A token by its name: opens it when this account can sign for it, or says why not. */
	async function find(name: string) {
		const [asked, account] = [name.trim().toUpperCase(), me];
		if (!asked || !account || finding) return;
		[finding, refused] = [true, null];
		try {
			const t = await tokenNamed(asked);
			const now = t && (await readMigration(asked, account));
			if (account !== me) return;
			if (!t || !now) refused = { title: `There is no token ${asked} on Hive Engine.` };
			else if (['not_issuer', 'taken', 'unknown', 'stays'].includes(now.step))
				refused = {
					title: `You cannot move ${asked}.`,
					why: text(now.step, now, account, t.issuer),
					// Somebody else's token is no case for us.
					help: now.step !== 'not_issuer' || t.issuer === account
				};
			else await pick(t);
		} catch (err) {
			if (account === me) flow.trouble = explain(err);
		} finally {
			finding = false;
		}
	}

	function another() {
		address();
		if (me) void load(me, true);
	}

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
			if (flow.busy || !(moving || signed || flow.trouble || m?.step === 'approval')) return;
			// The DAO takes hours or days.
			if (m?.step === 'approval' && !flow.trouble && n % 10) return;
			void lookAgain();
		}, 6000);
		return () => clearInterval(timer);
	});
</script>

<PageHeader title="Migrate from Hive Engine to Magi" spacing="page" />

{#snippet holders()}
	<p class="text">
		You only hold a token? Then there is nothing to do. Once its issuer moves it, yours are under
		<a href="/custom-tokens">Magi Tokens / NFTs</a> by themselves.
	</p>
{/snippet}

{#snippet writeToUs()}
	<Button variant="soft" href={HELP.href} target="_blank" rel="noopener">{HELP.label}</Button>
{/snippet}

<div class="stack">
	{#if !filesOpen() || closed || m?.step === 'closed'}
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
			{@render holders()}
		{:else}
			<Notice tone="warn" title="Connect the Hive account that issued the token." />
			<Button variant="primary" onclick={() => openConnect()}>Connect</Button>
			{@render holders()}
		{/if}
	{:else}
		{#if flow.trouble}
			<ProblemNotice problem={flow.trouble} onretry={lookAgain} />
		{/if}

		{#if !token}
			<Card
				title={tokens?.length === 0 && over.length
					? 'Your tokens are on Magi'
					: 'These are the tokens your account has authority to move'}
			>
				{#if !tokens || (finding && !typed)}
					{#if !flow.trouble}<Spinner show label="Looking for your tokens" />{/if}
				{:else}
					{#each tokens as t (t.symbol)}
						<button type="button" class="token" disabled={finding} onclick={() => pick(t)}>
							<span><b>{t.symbol}</b> <span class="name">{t.name}</span></span>
							{#if t.begun}<span class="begun">On its way</span>{/if}
						</button>
					{:else}
						{#if over.length}
							<p class="text">{over.join(', ')}</p>
						{:else}
							<p class="text">
								@{me} has none. Connect the Hive account that issued the original token on Hive Engine:
								moving it to Magi needs the issuer's signature.
							</p>
							<Button variant="primary" onclick={() => switchUserPanelOpen.set(true)}
								>Connect another account</Button
							>
							{@render holders()}
						{/if}
					{/each}
					<form
						onsubmit={(e) => {
							e.preventDefault();
							void find(typed);
						}}
					>
						<label>
							<span
								>{tokens.length
									? 'Not in the list? Type its name on Hive Engine.'
									: "Or type a token's name on Hive Engine to see who can move it."}</span
							>
							<input
								autocomplete="off"
								autocapitalize="characters"
								spellcheck="false"
								maxlength="16"
								bind:value={typed}
								oninput={() => (refused = null)}
							/>
						</label>
						<Button type="submit" variant="secondary" loading={finding} disabled={!typed.trim()}
							>Find it</Button
						>
					</form>
					{#if refused}
						<div class="refused">
							<Notice tone="warn" title={refused.title}>
								{refused.why ?? ''}
								{#snippet actions()}{#if refused?.help}{@render writeToUs()}{/if}{/snippet}
							</Notice>
						</div>
					{/if}
				{/if}
			</Card>
		{:else}
			<div class="which">
				<button type="button" class="link" disabled={!!flow.busy || mending} onclick={another}
					>Another token</button
				>
			</div>
		{/if}

		{#if m && token}
			<Card
				title={m.step === 'done'
					? `${symbol} is on Magi`
					: moving || (asks && signed)
						? `Moving ${symbol} to Magi`
						: asks
							? `Move ${symbol} to Magi`
							: m.step === 'approval'
								? `${symbol} is live on Magi`
								: symbol}
			>
				{#if asks && !signed}
					{#if seen}
						{#if hasLogo}
							<p class="comes"><img src={hasLogo} alt="" /> Its logo comes along.</p>
						{:else if hasLogo === ''}
							<LogoField bind:logo {symbol} disabled={!!flow.busy || mending} />
						{/if}
						<PreviewCard
							{m}
							{me}
							{token}
							{seen}
							{status}
							{pays}
							{go}
							bind:busy={mending}
							bind:blocked={short}
						/>
					{:else if !flow.trouble}
						<Spinner show label="Asking Hive Engine" />
					{/if}
				{/if}
				<p class="text">
					{delay(status, m) ||
						text(!asks ? m.step : signed ? 'snapshot' : 'request', m, me, token.issuer)}
				</p>
				{#if flow.problem}
					<div class="problem">
						<ProblemNotice problem={flow.problem} onretry={go} inline bind:busy={mending} />
						{#if asks && free}
							<p class="text">Your payment is not lost: the next click costs nothing more.</p>
						{/if}
					</div>
				{/if}

				{#if flow.busy && !flow.sent}
					<Spinner show label="Confirm in your wallet" />
				{:else if signed}
					<Spinner show label="Signed. Waiting for Magi to carry it out" />
					<LongWait what={markOf(m)} />
				{:else if moving}
					<Spinner
						show
						label={m.batches && m.batches > 5
							? `${DOING[m.step]}: ${m.batch} of ${m.batches}`
							: DOING[m.step]!}
					/>
					<LongWait what={markOf(m)} minutes={40} />
				{:else if (asks && seen && !short) || m.step === 'declined'}
					{#if !canMend(flow.problem?.fix)}
						<Button
							variant="primary"
							full
							disabled={mending || !!flow.trouble || (asks && (short === undefined || tooSoon))}
							onclick={go}
							>{!asks
								? 'Ask again'
								: pays
									? `Migrate (${(pays * +DEPLOY_FEE).toFixed(0)} ${hbd})`
									: 'Migrate'}</Button
						>
					{/if}
				{:else if m.step === 'done'}
					<Button variant="primary" full href={`/pools?kind=custom&add=${m.name}`}
						>Add the first liquidity</Button
					>
				{/if}
				{#if ['taken', 'unknown', 'stays', 'not_issuer', 'declined'].includes(m.step)}
					<div class="help">{@render writeToUs()}</div>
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
	.token {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		width: 100%;
		margin: 0 0 0.5rem;
		padding: 0.85rem 1rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 14px;
		background: none;
		color: var(--dash-text-primary);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.token:hover {
		border-color: var(--dash-accent-purple);
	}
	.comes {
		display: flex;
		align-items: center;
		gap: 14px;
		margin: 0 0 14px;
	}
	.comes img {
		width: 56px;
		height: 56px;
		border-radius: 50%;
		object-fit: cover;
	}
	.begun {
		flex: none;
		color: var(--dash-accent-purple);
	}
	form {
		display: flex;
		align-items: flex-end;
		gap: 0.5rem;
		margin-top: 1rem;
	}
	b {
		font-weight: 700;
	}
	.name {
		margin-left: 0.4rem;
		font-size: 14px;
		color: var(--dash-text-muted);
	}
	form label {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 6px;
		margin: 0;
		flex: 1;
		min-width: 0;
		font-size: 13px;
		color: var(--dash-text-muted);
	}
	form input {
		box-sizing: border-box;
		width: 100%;
		margin: 0;
		padding: 10px 14px;
		border: 1px solid var(--dash-card-border);
		border-radius: 14px;
		background: none;
		color: var(--dash-text-primary);
		font: inherit;
		font-size: 16px;
		text-transform: uppercase;
	}
	.refused {
		margin-top: 0.75rem;
	}
	.which {
		display: flex;
		align-items: baseline;
		justify-content: flex-end;
	}
	.text {
		margin: 0 0 1rem;
	}
	.problem {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin: 0 0 1rem;
	}
	.problem .text {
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
	.help {
		margin-top: 0.75rem;
	}
</style>
