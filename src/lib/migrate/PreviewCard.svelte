<!-- What moves and what it costs, before the issuer's one signature. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { canMend } from '$lib/magiTransactions/mend';
	import type { Problem } from '$lib/magiTransactions/problem';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import { formatUnits } from '$lib/pools/listing';
	import type { HeReward } from '$lib/staking/rewards';
	import Notice from '$lib/ui/Notice.svelte';
	import StatRow from '$lib/ui/StatRow.svelte';
	import { shortOf } from './budget';
	import type { NameStatus } from './files';
	import type { HeToken, Preview } from './hiveEngine';
	import type { Migration } from './state';
	import { unanswered, when } from './words';

	let {
		m,
		me,
		token,
		seen,
		status,
		pays,
		go,
		busy = $bindable(false),
		blocked = $bindable()
	}: {
		m: Migration;
		me: string;
		token: HeToken;
		seen: Preview;
		status: NameStatus | null;
		/** Contracts that are paid with this signature. */
		pays: number;
		/** Starts the move. */
		go: () => unknown;
		busy?: boolean;
		/** Something is short that one click brings: that click stands here and starts the move
		 *  too. Undefined until that is known. */
		blocked?: boolean;
	} = $props();

	let missing = $state.raw<Problem[] | null>(null);

	/** Percent of the living supply in contracts that do not give it back. */
	const stuck = $derived((seen.inContracts / (Number(token.supply) - seen.burned || 1)) * 100);
	const again = $derived(unanswered(status, m));
	const rate = (r: HeReward) =>
		`${formatUnits(r.units, r.decimals)} ${r.pays} every ${r.hours === 1 ? 'hour' : `${r.hours} hours`}`;

	async function count() {
		const [who, n] = [me, pays];
		const found = await shortOf(who, n).catch((err) => {
			// Nothing is stopped by this: signing looks again.
			console.error('Could not look at what the account has', err);
			return [];
		});
		if (who === me && n === pays) missing = found;
	}
	const short = $derived(!!missing?.some((p) => canMend(p.fix)));
	$effect(() => {
		blocked = missing ? short : undefined;
	});
	async function goOn() {
		await count();
		if (!short) await go();
	}
	$effect(() => {
		void [me, pays];
		untrack(() => void count());
	});
</script>

<div class="notices">
	{#if again}
		<Notice tone="warn" title="Your last click did not go through. Click again.">
			{again} It costs nothing more.
		</Notice>
	{:else if status?.next}
		<Notice tone="warn" title="You have asked three times in five days.">
			The next click counts after {when(status.next)}.
		</Notice>
	{/if}
	{#if m.byApproval}
		<Notice
			tone="warn"
			title={`magi.dao has to approve ${m.name.toUpperCase()} before it can be traded.`}
		>
			A large coin has this name, or a bridge links it to another chain. If that bridge is yours,
			close the Hive Engine side first. The fees do not come back if the answer is no.
		</Notice>
	{/if}
	{#if seen.rewards.length}
		<Notice tone="warn" title={`Rewards for ${seen.rewards.join(' and for ')} do not move.`}>
			Hive Engine goes on paying them in the old token.
		</Notice>
	{/if}
	{#if stuck >= 1}
		<Notice
			tone="warn"
			title={`${stuck.toFixed(stuck < 10 ? 1 : 0)}% of all ${token.symbol} is in Hive Engine contracts and does not move.`}
		>
			It is in: {seen.contracts.join(', ')}. Take out what you can before you click.
		</Notice>
	{/if}
</div>
<StatRow label="Holders" value={seen.holders.toLocaleString('en-US')} />
{#each seen.starts as r (r.pays + r.staked)}
	<StatRow
		label={r.staked === token.symbol
			? 'All stakers together earn'
			: `All ${r.staked} stakers together earn`}
		hint={`As on Hive Engine, at the same rate. Everybody gets a share by stake and collects it into the normal balance. It is not staked again. You can change it later.${r.pays === r.staked ? '' : ` It starts once ${r.pays} and ${r.staked} are both on Magi.`}`}
		value={rate(r)}
	/>
{/each}
{#each seen.others as r (r.pays + r.staked)}
	<p class="note">
		{rate(r)} for stakers of {r.staked} does not move by itself: {r.pays} and {r.staked} have two issuers.
	</p>
{/each}
<StatRow
	label="You get"
	value={seen.stakers
		? 'The token, its staking and a trading pool'
		: 'The token and a trading pool'}
/>
<div class="notices last">
	{#each missing?.slice(0, 1) ?? [] as p (p.title)}
		<ProblemNotice problem={p} tone="warn" onretry={goOn} bind:busy />
	{/each}
</div>

<style>
	.notices > :global(*) {
		margin-bottom: 10px;
	}
	.last {
		margin-top: 12px;
	}
	.note {
		margin: 0.5rem 0;
		font-size: 13px;
		color: var(--dash-text-muted);
	}
</style>
