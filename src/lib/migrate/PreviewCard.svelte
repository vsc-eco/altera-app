<!-- What will move and what it takes, before the issuer's first signature. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import { formatUnits } from '$lib/pools/listing';
	import type { HeReward } from '$lib/staking/rewards';
	import Card from '$lib/ui/Card.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import StatRow from '$lib/ui/StatRow.svelte';
	import { getHbdAssetName } from '../../client';
	import { budget, type Budget } from './budget';
	import type { NameStatus } from './files';
	import type { HeToken, Preview } from './hiveEngine';
	import type { Migration } from './state';
	import { when } from './words';

	let {
		m,
		me,
		token,
		seen,
		status,
		busy = $bindable(false)
	}: {
		m: Migration;
		me: string;
		token: HeToken;
		seen: Preview | null;
		status: NameStatus | null;
		busy?: boolean;
	} = $props();

	const hbd = getHbdAssetName();
	let needs = $state.raw<Budget | null>(null);
	/** Nothing is stopped by this: every step looks at its own needs. */
	let unknown = $state(false);

	/** Percent of the living supply in contracts that do not give it back. */
	const stuck = $derived(
		seen ? (seen.inContracts / (Number(token.supply) - seen.burned || 1)) * 100 : 0
	);
	const contracts = $derived(token.stakingEnabled && Number(token.totalStaked ?? 0) > 0 ? 2 : 1);
	const signatures = $derived(contracts > 1 ? 9 : 7);
	const rate = (r: HeReward) =>
		`${formatUnits(r.units, r.decimals)} ${r.pays} every ${r.hours === 1 ? 'hour' : `${r.hours} hours`}`;

	async function count() {
		if (!seen) return;
		const [who, what] = [me, seen];
		try {
			const b = await budget(who, what, contracts);
			if (who === me && what === seen) [needs, unknown] = [b, false];
		} catch (err) {
			console.error('Could not look at what the account has', err);
			unknown = true;
		}
	}
	$effect(() => {
		if (seen && me) untrack(() => void count());
	});
</script>

<Card title="What will move">
	<div class="notices">
		{#if m.voided}
			<Notice tone="warn" title="Our two machines did not get the same list.">
				Nothing was written and nothing was paid. We have been called and are looking into it. Ask
				again tomorrow.
			</Notice>
		{:else if m.lapsed}
			<Notice tone="warn" title="Your last request is more than a day old.">
				Ask again. A contract you have paid for already is used again.
			</Notice>
		{/if}
		{#if status?.next}
			<Notice tone="warn" title="You have asked three times in five days.">
				Our machines answer the next click after {when(status.next)}.
			</Notice>
		{/if}
		{#if m.byApproval}
			<Notice tone="warn" title={`magi.dao has to approve ${m.name.toUpperCase()}.`}>
				The token moves over like any other, but it cannot be traded before that. A large coin has
				this name, or a bridge links the token to another chain. If you run that bridge, close the
				Hive Engine side first. Otherwise the old and the new token both claim the same coins. The
				fees do not come back if magi.dao says no, so ask us first if you are not sure.
			</Notice>
		{/if}
		{#if seen?.rewards.length}
			<Notice tone="warn" title={`Rewards for ${seen.rewards.join(' and for ')} do not move.`}>
				Balances and stakes do. Hive Engine goes on paying these rewards in the old token, and
				nothing earned there after your click counts here.
			</Notice>
		{/if}
		{#if seen && stuck >= 1}
			<Notice
				tone="warn"
				title={`${stuck.toFixed(stuck < 10 ? 1 : 0)}% of all ${token.symbol} is in Hive Engine contracts and does not move.`}
			>
				It is in: {seen.contracts.join(', ')}. You cannot mint it here later either. What you can
				take out or pay out there, do that before you click.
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
				label={r.staked === token.symbol ? 'Stakers earn' : `Stakers of ${r.staked} earn`}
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
	{:else}
		<Spinner show label="Asking Hive Engine" />
	{/if}
</Card>

{#if seen}
	<Card title="What it takes, from start to end">
		<StatRow
			label="Fees"
			value={`${contracts * 10} ${hbd}`}
			hint={contracts > 1
				? '10 for the token and its pool together, and 10 for the staking contract. Paid from your Hive wallet, each when you create that contract.'
				: 'For the token and its pool together. Paid from your Hive wallet when you create the contract.'}
		/>
		<StatRow
			label="RC on Magi"
			value={`about ${seen.rc.toLocaleString('en-US')}`}
			hint="What the calls use, most of it for copying the balances. Used RC come back within 5 days."
		/>
		<StatRow
			label="Signatures"
			value={`${signatures}, and ${seen.batches.toLocaleString('en-US')} ${seen.batches === 1 ? 'batch' : 'batches'} of balances`}
			hint="The batches need the posting key only. Tick &quot;Do not prompt again&quot; in your wallet, and one click sends them all."
		/>
		<StatRow
			label="Time"
			value={needs?.days
				? `about ${needs.days} ${needs.days === 1 ? 'day' : 'days'}, or an hour with more RC`
				: 'about an hour'}
			hint="You can stop after any step and come back, also on another device."
		/>
		{#if needs && !needs.short.length}
			<p class="note">@{me} has all of this.</p>
		{:else if unknown}
			<p class="note">
				Could not look at what @{me} has. Each step checks it again before you sign.
			</p>
		{/if}
		<div class="notices after">
			{#each needs?.short ?? [] as p (p.title)}
				<ProblemNotice problem={p} tone="warn" onretry={count} bind:busy />
			{/each}
		</div>
	</Card>
{/if}

<style>
	.notices:not(:empty) {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin-bottom: 10px;
	}
	.after:not(:empty) {
		margin: 12px 0 0;
	}
	.note {
		margin: 0.75rem 0 0;
		font-size: 13px;
		color: var(--dash-text-muted);
	}
</style>
