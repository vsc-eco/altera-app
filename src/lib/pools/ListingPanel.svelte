<script lang="ts">
	import { depthOf, type PoolRow } from './poolsData';
	import { fetchTokenFacts, formatUnits, type TokenFacts } from './listing';
	import { registrationHint } from './routerRegistry';

	/** What to know about a token its owner listed: who that is, where it comes
	 *  from, what the owner can still do, and what stops it right now. */
	let { pool }: { pool: PoolRow } = $props();

	const symbol = $derived(pool.pairSymbols.find((s) => s.toLowerCase() !== 'hbd') ?? '');
	const depth = $derived(depthOf(pool));
	const stopped = $derived(
		pool.registrationMissing === 'suspended' || pool.registrationMissing === 'other_code'
			? registrationHint(
					{ registered: false, missing: pool.registrationMissing, from: pool.registrationFrom },
					pool.pair
				)
			: ''
	);

	let facts = $state<TokenFacts | null>(null);
	$effect(() => {
		const token = pool.listing?.token;
		facts = null;
		if (!token) return;
		let gone = false;
		fetchTokenFacts(token).then((f) => {
			if (!gone) facts = f;
		});
		return () => {
			gone = true;
		};
	});
</script>

{#if pool.listing}
	{#if stopped}<div class="stopped" role="alert">{stopped}</div>{/if}
	<div class="listing">
		{#if facts}
			<div>
				{facts.migrated ? 'Moved over from Hive Engine by' : 'Listed by its owner'}
				<a href="https://peakd.com/@{facts.owner}" target="_blank" rel="noreferrer">{facts.owner}</a
				>
			</div>
			<div>
				{formatUnits(facts.supply, facts.decimals)}
				{symbol} exist.
				{#if facts.mintable > 0n}
					The owner can make {formatUnits(facts.mintable, facts.decimals)} more.
				{:else}
					No more can be made.
				{/if}
			</div>
		{:else}
			<div>Listed by the token's owner.</div>
		{/if}
		{#if !stopped}
			<div>
				The owner can replace the code after a wait of 48 hours. Swaps stop the moment they start
				that wait, and you can take your liquidity out during it.
			</div>
		{/if}
		{#if depth === 'empty'}
			<div>No liquidity yet. The first deposit sets the price.</div>
		{:else if depth === 'dust'}
			<div>No real liquidity: less than 1 HBD is in this pool, so its price means nothing.</div>
		{/if}
	</div>
{/if}

<style>
	.listing,
	.stopped {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		margin-bottom: 1rem;
		padding: 0.75rem 1rem;
		border: 1px solid var(--dash-card-border);
		border-radius: 0.75rem;
		color: var(--dash-text-secondary);
		font-size: 0.85rem;
	}
	.stopped {
		color: var(--dash-accent-amber, #e0a94a);
		border-color: currentColor;
	}
	a {
		color: var(--dash-text-primary);
	}
</style>
