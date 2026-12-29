<!--
	Staking of one token: stake, unstake, what is on its way, and for the token's
	owner switching it on. A native <dialog>, for the reasons in redesign/PopOut.

	Opens when `token` is set and clears it when it closes.
-->
<script lang="ts" module>
	export type StakeToken = { contractId: string; label: string; decimals: number };
</script>

<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { X } from '@lucide/svelte';
	import { getAuth } from '$lib/auth/store';
	import { sendCalls, type Call } from '$lib/magiTransactions/contractCalls';
	import { awaitL2Result } from '$lib/magiTransactions/l2Result';
	import { neverTaken } from '$lib/magiTransactions/needs';
	import { explain, Problem, refusedAfter } from '$lib/magiTransactions/problem';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import { canMend } from '$lib/magiTransactions/mend';
	import { DEPLOY_FEE, deployBuild } from '$lib/migrate/calls';
	import { oneTab } from '$lib/migrate/oneTab';
	import { filesOpen } from '$lib/migrate/files';
	import LongWait from '$lib/migrate/LongWait.svelte';
	import { chainNow, deployed, hasStaking, type DeployState } from '$lib/migrate/state';
	import { formatUnits } from '$lib/pools/listing';
	import Button from '$lib/ui/Button.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import Segmented from '$lib/ui/Segmented.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import StatRow from '$lib/ui/StatRow.svelte';
	import { getHbdAssetName, vscNetworkId } from '../../client';
	import {
		cancelCalls,
		claimCalls,
		delegateCalls,
		duration,
		enableDelegationCalls,
		fetchLiquid,
		fetchStake,
		fetchStaking,
		openCall,
		stakeCalls,
		totalStaked,
		toUnits,
		undelegateCalls,
		unstakeCalls,
		goodRules,
		RULES,
		type Stake,
		type Staking
	} from './staking';
	import {
		collectCalls,
		endRewardCalls,
		fetchRewards,
		setRewardCalls,
		type Reward
	} from './rewards';

	let { token = $bindable(null), onchange }: { token: StakeToken | null; onchange?: () => void } =
		$props();

	const auth = $derived(getAuth()());
	const did = $derived(auth.value?.did ?? '');
	const hbd = getHbdAssetName();

	let dialog = $state<HTMLDialogElement>();
	let staking = $state<Staking | null>(null);
	let stake = $state.raw<Stake | null>(null);
	let rewards = $state.raw<Reward[]>([]);
	let liquid = $state(0n);
	let owner = $state('');
	/** The owner's own staking contract, deployed and not open yet. */
	let fresh = $state<{ id?: string; on?: boolean } & DeployState>({});
	let loaded = $state(false);
	/** One click switches staking on: its contract first, and the rest once that is there. */
	let opening = $state(false);

	let mode = $state<'stake' | 'unstake' | 'delegate'>('stake');
	let text = $state('');
	let to = $state('');
	let pay = $state('');
	let hours = $state('24');
	let days = $state('28');
	let parts = $state('4');
	let busy = $state('');
	let problem = $state.raw<Problem | null>(null);
	let trouble = $state.raw<Problem | null>(null);
	/** The node is behind, and does not know of the last signature yet. */
	let late = $state.raw<Problem | null>(null);
	let done = $state('');
	/** A notice signs what was missing. */
	let mending = $state(false);
	/** The last click. None after a reload: then the form is what is left. */
	let again = $state.raw<(() => unknown) | undefined>();

	/**
	 * Signed, and Magi has not said what came of it. Kept in this browser: a stake that is
	 * on its way still shows as free, and must not be signed a second time.
	 */
	type Sent = { tx: string; at: number; after: string };
	let sent = $state.raw<Sent | null>(null);
	const sentKey = (contract: string) => `stake-sent:${vscNetworkId}:${did}:${contract}`;
	function keep(contract: string, s: Sent | null) {
		if (token?.contractId === contract) sent = s;
		try {
			if (s) localStorage.setItem(sentKey(contract), JSON.stringify(s));
			else localStorage.removeItem(sentKey(contract));
		} catch {
			// a full or closed storage: this window still knows
		}
	}
	function kept(contract: string): Sent | null {
		try {
			return JSON.parse(localStorage.getItem(sentKey(contract)) ?? 'null') as Sent | null;
		} catch {
			return null;
		}
	}
	const blocked = $derived(!!busy || !!sent || mending);

	const show = (units: bigint) => `${formatUnits(units, token?.decimals ?? 0)} ${token?.label}`;
	const most = $derived(mode === 'stake' ? liquid : (stake?.own ?? 0n));
	const units = $derived(token ? toUnits(text, token.decimals) : null);
	const okAmount = $derived(units !== null && units > 0n && units <= most);
	const mine = $derived(!!did && owner === did && !!auth.value?.aioha);
	const payUnits = $derived(token ? toUnits(pay, token.decimals) : null);
	const okPay = $derived(
		payUnits !== null && /^\d{1,3}$/.test(hours) && +hours >= 1 && +hours <= 720
	);
	const okTo = $derived(/^[a-z][a-z0-9.-]{2,15}$/.test(to) && `hive:${to}` !== did);
	/** "3,200 NEOXAG every 24 hours, 1.6% a year" */
	const rate = (r: Reward) =>
		`${formatUnits(r.units, r.decimals)} ${r.label} every ${r.hours === 1 ? 'hour' : `${r.hours} hours`}` +
		(r.yearly === null
			? ''
			: `, ${r.yearly.toLocaleString('en-US', { maximumFractionDigits: r.yearly < 10 ? 1 : 0 })}% a year now`);
	const okRules = $derived(goodRules(days, parts));
	const now = () => Date.now() / 1000;
	/** Our payouts program collects for everybody, but not from a contract with other code. */
	const dueNow = $derived(staking?.otherCode ? 'Ready to collect' : 'Due now, arrives by itself');
	const when = (seconds: number) =>
		new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

	/** Every look at the chain belongs to one opening of the dialog. */
	let look = 0;
	async function load() {
		const [t, mark] = [token, look];
		if (!t || !did) return;
		try {
			const [found, has] = await Promise.all([
				fetchStaking([t.contractId]),
				fetchLiquid(t.contractId, did)
			]);
			const s = found[t.contractId] ?? null;
			const [rows, earned] = s
				? await Promise.all([fetchStake(s.contract, did), fetchRewards(s, did, now())])
				: [null, []];
			let next: typeof fresh = {};
			if (!s && has.owner === did && filesOpen())
				next = (await hasStaking(t.contractId, did))
					? { on: true }
					: await deployed(t.contractId, 'stake', did, (await chainNow()).block);
			if (mark !== look) return;
			[staking, stake, liquid, owner, fresh] = [s, rows, has.liquid, has.owner, next];
			rewards = earned;
			[loaded, trouble] = [true, null];
		} catch (e) {
			if (mark === look) trouble = explain(e);
		}
	}

	$effect(() => {
		if (!token) return;
		look++;
		[staking, stake, liquid, owner, fresh, loaded] = [null, null, 0n, '', {}, false];
		[mode, text, busy, problem, trouble, late, done] = ['stake', '', '', null, null, null, ''];
		sent = untrack(() => kept(token!.contractId));
		[rewards, to, pay, hours, again, opening] = [[], '', '', '24', undefined, false];
		dialog?.showModal();
		load();
		const timer = setInterval(async () => {
			if (busy) return;
			if (sent) await settle(0);
			await load();
		}, 10_000);
		return () => clearInterval(timer);
	});
	onDestroy(() => look++);

	async function run(what: string, act: () => Promise<string | void>, after: string) {
		const [mark, contract] = [look, token?.contractId];
		if (blocked || !contract) return;
		[busy, problem, done] = [what, null, ''];
		again = () => run(what, act, after);
		try {
			const tx = await act();
			if (tx) keep(contract, { tx, at: Date.now(), after });
			if (mark !== look) return;
			if (tx) await settle(90_000);
			await load();
			onchange?.();
		} catch (e) {
			if (mark !== look) return;
			problem = explain(e);
			// The wallet did not say no, so it may have gone through. The numbers show it.
			if (problem.unsure) await new Promise((r) => setTimeout(r, 15_000));
			if (mark === look) await load();
		} finally {
			if (mark === look) busy = '';
		}
	}

	/** What came of the last signature. */
	async function settle(timeoutMs: number) {
		const [s, mark, contract] = [sent, look, token?.contractId];
		if (!s || !contract) return;
		const r = await awaitL2Result(s.tx, { timeoutMs });
		let lost = false;
		try {
			lost = await neverTaken(s.at, r);
			if (mark === look) late = null;
		} catch (e) {
			if (mark === look) late = explain(e);
		}
		if (mark !== look) return;
		if (r.state === 'confirmed') {
			keep(contract, null);
			[done, text] = [s.after, ''];
		} else if (r.state === 'failed') {
			keep(contract, null);
			problem = refusedAfter(r.error);
		} else if (lost) {
			keep(contract, null);
			problem = new Problem(
				'Hive did not take the last signature.',
				'Nothing was carried out and nothing was paid. Sign again.',
				{ kind: 'again' }
			);
		}
	}
	const send = (what: string, calls: Call[], after: string) =>
		run(what, () => sendCalls(auth.value, calls), after);

	function go() {
		if (!staking || !okAmount || !units) return;
		if (mode === 'stake') send('go', stakeCalls(staking, did, units), 'Staked.');
		else if (mode === 'delegate')
			send('go', delegateCalls(staking, to, units), `Delegated to ${to}.`);
		else send('go', unstakeCalls(staking, units), 'Your tokens are on their way out.');
	}

	function open() {
		const t = token;
		if (!t || !okRules) return;
		opening = !fresh.id;
		if (fresh.id) send('open', [openCall(fresh.id, t.contractId, +days, +parts)], 'Staking is on.');
		else
			run(
				'open',
				() =>
					oneTab(auth.value!.username!, async () => {
						await load(); // another tab can have paid for it since the last look
						if (fresh.id || fresh.sent || staking) return;
						await deployBuild(auth.value!.aioha!, auth.value!.username!, 'stake', t.contractId, {
							name: `${t.label} staking`,
							description: `Staking of ${t.label}`
						});
					}),
				''
			);
	}
	$effect(() => {
		if (!opening) return;
		if (problem) opening = false;
		else if (fresh.id && !blocked) untrack(open);
	});
</script>

<dialog
	bind:this={dialog}
	onclick={(e) => e.target === dialog && dialog.close()}
	onclose={() => {
		look++;
		token = null;
		onchange?.(); // it kept reading the chain while it was open
	}}
	aria-label="Staking"
>
	{#if token}
		<div class="panel">
			<header>
				<h2>{staking || !loaded ? `Stake ${token.label}` : `Staking for ${token.label}`}</h2>
				<button type="button" class="close" onclick={() => dialog?.close()} aria-label="Close">
					<X size={18} aria-hidden="true" />
				</button>
			</header>

			{#if trouble}<ProblemNotice problem={trouble} tone="warn" onretry={load} />
			{:else if late}<ProblemNotice problem={late} tone="warn" />{/if}
			{#if !loaded}
				{#if !trouble}<Spinner show label="Reading the chain" />{/if}
			{:else if staking && stake}
				<div>
					<StatRow label="Staked" value={show(totalStaked(stake))} strong />
					<StatRow label="Not staked" value={show(liquid)} />
					{#if stake.received > 0n}
						<StatRow
							label="Lent to you"
							hint="Others delegated this to you. It stays theirs."
							value={show(stake.received)}
						/>
					{/if}
					{#each rewards.filter((r) => r.units > 0n) as r (r.token)}
						<StatRow
							label="All stakers earn"
							hint="New tokens, shared by stake all the time. What is delegated to you counts for you, what you delegate counts for whoever has it. What you collect goes into your normal balance. The token's owner sets it and can change it."
							value={rate(r)}
						/>
					{/each}
				</div>

				{#each rewards.filter((r) => r.owed > 0n || r.share > 0) as r (r.token)}
					<div class="line">
						<div>
							<strong>{formatUnits(r.owed, r.decimals)} {r.label}</strong>
							<span class="note">
								earned so far.{r.units > 0n && r.share > 0
									? ` ${(r.share * 100).toFixed(r.share < 0.1 ? 2 : 1)}% of all rewards are yours.`
									: ''}
							</span>
						</div>
						<Button
							variant="soft"
							loading={busy === `r${r.token}`}
							disabled={blocked || r.owed === 0n}
							onclick={() =>
								send(`r${r.token}`, collectCalls(staking!, r.token, did), 'Collected.')}
							>Collect</Button
						>
					</div>
				{/each}

				{#if staking.otherCode}
					<Notice tone="warn" title="This staking contract has other code, or is about to.">
						Its owner changed it. You cannot stake here now. Take out what you have in it.
					</Notice>
				{/if}

				<Segmented
					ariaLabel="What to do"
					bind:value={mode}
					items={[
						{ value: 'stake', label: 'Stake' },
						{ value: 'unstake', label: 'Unstake' },
						...(staking.delegation ? [{ value: 'delegate' as const, label: 'Delegate' }] : [])
					]}
				/>
				{#if mode === 'delegate'}
					<label class="field">
						<span>To which Hive account</span>
						<input autocomplete="off" autocapitalize="off" placeholder="alice" bind:value={to} />
					</label>
				{/if}
				<label class="field">
					<span>Amount</span>
					<span class="row">
						<input inputmode="decimal" autocomplete="off" placeholder="0" bind:value={text} />
						<Button
							variant="soft"
							disabled={most === 0n}
							onclick={() => (text = formatUnits(most, token!.decimals).replaceAll(',', ''))}
							>Max</Button
						>
					</span>
				</label>
				{#if text && !okAmount}
					<p class="note">
						{units === null
							? `${token.label} has ${token.decimals} decimals.`
							: units === 0n
								? 'Enter an amount.'
								: `You have ${show(most)} to ${mode}.`}
					</p>
				{/if}
				<p class="note">
					Unstaking takes {duration(staking.cooldown)}{staking.installments > 1
						? `, in ${staking.installments} equal parts`
						: ''}{staking.otherCode ? '' : ', and is paid out by itself'}.{mode === 'delegate'
						? ` What you delegate stays yours. Whoever has it gets its rewards. Taken back, it is in your stake again after ${duration(staking.undelegation)}.`
						: ''}
					{rewards.some((r) => r.units > 0n) ? '' : 'Nothing is paid for staking this token now.'} The
					token's owner can change the staking contract, with 48 hours' notice.
				</p>
				<Button
					variant={canMend(problem?.fix) ? 'secondary' : 'primary'}
					full
					loading={busy === 'go'}
					disabled={blocked ||
						!okAmount ||
						(mode === 'stake' && staking.otherCode) ||
						(mode === 'delegate' && !okTo)}
					onclick={go}
					>{mode === 'stake' ? 'Stake' : mode === 'unstake' ? 'Unstake' : 'Delegate'}</Button
				>

				{#if stake.unstaking.length || stake.returning.length}
					<h3>On its way out</h3>
					{#each stake.unstaking as u (u.id)}
						<div class="line">
							<div>
								<strong>{show(u.left)}</strong>
								<span class="note">
									{u.next <= now() ? dueNow : `Next part ${when(u.next)}`}{u.parts > 1
										? `, ${u.parts} parts left`
										: ''}
								</span>
							</div>
							{#if u.next <= now()}
								<Button
									variant="soft"
									loading={busy === `u${u.id}`}
									disabled={blocked}
									onclick={() =>
										send(`u${u.id}`, claimCalls(staking!, did, 'u', u.id), 'Paid out.')}
									>Collect</Button
								>
							{/if}
							<Button
								variant="ghost"
								loading={busy === `c${u.id}`}
								disabled={blocked}
								onclick={() => send(`c${u.id}`, cancelCalls(staking!, u.id), 'Staked again.')}
								>Cancel</Button
							>
						</div>
					{/each}
					{#each stake.returning as w (w.id)}
						<div class="line">
							<div>
								<strong>{show(w.amount)}</strong>
								<span class="note">
									{w.at <= now()
										? `Back from a delegation. ${dueNow}`
										: `Back from a delegation ${when(w.at)}`}
								</span>
							</div>
							{#if w.at <= now()}
								<Button
									variant="soft"
									loading={busy === `w${w.id}`}
									disabled={blocked}
									onclick={() =>
										send(`w${w.id}`, claimCalls(staking!, did, 'w', w.id), 'Back in your stake.')}
									>Collect</Button
								>
							{/if}
						</div>
					{/each}
				{/if}

				{#if stake.delegated.length}
					<h3>Delegated by you</h3>
					{#each stake.delegated as d (d.to)}
						<div class="line">
							<div>
								<strong>{show(d.amount)}</strong>
								<span class="note">to {d.to}</span>
							</div>
							<Button
								variant="ghost"
								loading={busy === `d${d.to}`}
								disabled={blocked}
								onclick={() =>
									send(
										`d${d.to}`,
										undelegateCalls(staking!, d.to, d.amount),
										'On its way back to your stake.'
									)}>Take back</Button
							>
						</div>
					{/each}
				{/if}

				{#if mine && !staking.otherCode}
					{#if !staking.delegation}
						<div class="line">
							<div>
								<span class="note">
									Delegation is off. With it, stakers can lend their stake to others, who then earn
									its rewards. Once on, it stays on.
								</span>
							</div>
							<Button
								variant="soft"
								loading={busy === 'lend'}
								disabled={blocked}
								onclick={() =>
									send(
										'lend',
										enableDelegationCalls(staking!),
										'Delegation is on for all stakers.'
									)}>Turn on delegation</Button
							>
						</div>
					{/if}
					<details>
						<summary>What stakers earn (you own this token)</summary>
						<p class="note">
							New {token.label} for all stakers together, shared by stake. You can change or end it at
							any time, what is earned until then stays theirs. It stops at the token's maximum.
						</p>
						<div class="row">
							<label class="field">
								<span>How many {token.label}, 0 ends it</span>
								<input inputmode="decimal" autocomplete="off" placeholder="0" bind:value={pay} />
							</label>
							<label class="field">
								<span>every how many hours</span>
								<input inputmode="numeric" autocomplete="off" bind:value={hours} />
							</label>
						</div>
						{#if pay && !okPay}
							<p class="note">
								An amount with at most {token.decimals} decimals, and 1 to 720 hours.
							</p>
						{/if}
						<Button
							variant="soft"
							loading={busy === 'pay'}
							disabled={blocked || !okPay}
							onclick={() =>
								send(
									'pay',
									setRewardCalls(staking!, { units: payUnits!, hours: +hours }, rewards),
									payUnits ? 'Stakers earn this from now on.' : 'Rewards have ended.'
								)}>Set</Button
						>
					</details>
				{:else if mine}
					<p class="note">
						You own this token. If it pays rewards to this staking contract, end them: with its
						other code the contract can keep them for itself.
					</p>
					<Button
						variant="soft"
						loading={busy === 'pay'}
						disabled={blocked}
						onclick={() => send('pay', endRewardCalls(staking!), 'Rewards have ended.')}
						>End rewards</Button
					>
				{/if}
			{:else if fresh.on}
				<p class="text">
					This token already has its staking contract. It shows here once the indexer has seen it.
				</p>
			{:else if mine && filesOpen()}
				<p class="text">
					Staking is off for this token. You can switch it on once. The two numbers cannot be
					changed afterwards.
				</p>
				<label class="field">
					<span>Days until an unstake is paid out</span>
					<input inputmode="numeric" autocomplete="off" bind:value={days} />
				</label>
				<label class="field">
					<span>Paid out in how many equal parts</span>
					<input inputmode="numeric" autocomplete="off" bind:value={parts} />
				</label>
				<p class="note">
					{okRules
						? `An unstake pays one part every ${duration((+days * 86_400) / +parts)}.`
						: RULES}
					What stakers earn you can set once staking is on, and change later.
				</p>
				{#if fresh.failed === 'refused' && !fresh.sent}
					<Notice tone="warn" title="Magi did not take the last contract.">
						Its {DEPLOY_FEE}
						{hbd} are on your Magi account, nothing is lost. Try again: if your Hive wallet needs them,
						the page brings them over.
					</Notice>
				{:else if fresh.failed === 'never' && !fresh.sent}
					<Notice tone="warn" title="Hive did not take the last try.">
						Nothing was paid. Sign again.
					</Notice>
				{/if}
				{#if fresh.sent}
					<Spinner show label="The contract is on its way. This takes about a minute" />
					<LongWait what="contract" />
				{:else if fresh.renewing && !fresh.id}
					<Spinner show label="Magi changed its witnesses. New files come within minutes" />
					<LongWait what="proofs" />
				{:else}
					<Button
						variant={canMend(problem?.fix) ? 'secondary' : 'primary'}
						full
						loading={busy === 'open'}
						disabled={blocked || !okRules}
						onclick={open}>Switch staking on{fresh.id ? '' : ` (${DEPLOY_FEE} ${hbd})`}</Button
					>
				{/if}
			{:else if owner && owner !== did}
				<Notice tone="warn" title={`You are not the issuer of ${token.label}.`}>
					Only the issuer, {owner.replace(/^hive:/, '@')}, can activate staking.
				</Notice>
			{:else}
				<p class="text">This token has no staking.</p>
			{/if}

			{#if problem}<ProblemNotice {problem} onretry={again} bind:busy={mending} />{/if}
			{#if sent}
				<Spinner show label="Signed. Waiting for Magi to carry it out" />
				<LongWait what="sent" />
			{/if}
			{#if done}<Notice tone="success" title={done} />{/if}
		</div>
	{/if}
</dialog>

<style lang="scss">
	dialog {
		width: min(460px, 94vw);
		max-height: 92dvh;
		padding: 0;
		border: 1px solid var(--alt-card-border);
		border-radius: 24px;
		background: var(--alt-bg);
		color: var(--alt-tx);
	}
	dialog::backdrop {
		background: rgba(0, 0, 0, 0.55);
	}
	.panel {
		line-height: 1.45;
		display: flex;
		flex-direction: column;
		gap: 14px;
		padding: 20px;
		background: var(--alt-card);
	}
	header,
	.row,
	.line {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	header {
		justify-content: space-between;
	}
	h2 {
		margin: 0;
		font-size: 20px;
	}
	h3 {
		margin: 6px 0 0;
		font-size: 14px;
	}
	.close {
		display: inline-flex;
		padding: 6px;
		border: 0;
		border-radius: 9px;
		background: none;
		color: var(--alt-mut);
		cursor: pointer;
	}
	.line > div {
		flex: 1;
		min-width: 0;
	}
	.line .note {
		display: block;
		overflow-wrap: anywhere;
	}
	.field {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 6px;
		width: 100%;
		margin: 0;
		text-align: left;
		font-size: 13px;
		color: var(--alt-mut);
	}
	input {
		box-sizing: border-box;
		flex: 1;
		min-width: 0;
		width: 100%;
		max-width: none;
		margin: 0;
		padding: 12px 14px;
		border: 1px solid var(--alt-field-border);
		border-radius: 14px;
		background: var(--alt-field);
		color: var(--alt-tx);
		font: inherit;
		font-size: 18px;
	}
	details {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	summary {
		cursor: pointer;
		font-size: 14px;
		font-weight: 700;
	}
	details .row {
		align-items: flex-end;
		margin: 10px 0;
	}
	.note,
	.text {
		margin: 0;
	}
	.note {
		font-size: 13px;
		color: var(--alt-mut);
	}
</style>
