<script lang="ts">
	import Card from '../Card.svelte';
	import Progress from '$lib/zag/Progress.svelte';
	import { accountBalance } from '$lib/stores/currentBalance';
	import { DHive } from '$lib/magiTransactions/dhive';
	import type { Manabar } from '@hiveio/dhive/lib/chain/rc';
	import moment from 'moment';
	import { getDateFromBlockHeight } from '../../../routes/(authed)/transactions/getDateFromBlockHeight';
	import InfoToolip from '$lib/components/InfoTooltip.svelte';
	import { maxRc, rcPercent, toDisplay } from '$lib/calc';
	let { username }: { username: string | undefined } = $props();
	import { getAuth } from '$lib/auth/store';

	const auth = $derived(getAuth()());
	const isHive = $derived(auth.value?.provider === 'aioha');

	let rc: Manabar | null = $state(null);

	// RC is the account's Magi-ledger HBD in milli-units, plus a free
	// allowance for a Hive account. Both the ceiling and the percentage are
	// in `$lib/calc` (§7), next to the sizing the broadcast path uses.
	const maxRCs = $derived(maxRc($accountBalance.bal.hbd, isHive));
	// Shown in whole HBD rather than milli-units.
	let [adjustedRCs, adjustedMaxRCs] = $derived.by(() => {
		if ($accountBalance.loading) return [null, 0];
		return [toDisplay($accountBalance.bal.resource_credits, 3), toDisplay(maxRCs, 3)];
	});

	let customPercentage = $derived(
		$accountBalance.loading ? undefined : rcPercent($accountBalance.bal.resource_credits, maxRCs)
	);

	$effect(() => {
		if (!username || !isHive) return;
		const fetchRC = async () => {
			try {
				rc = await DHive.rc.getRCMana(username);
			} catch (error) {
				console.error('Failed to fetch hive RC:', error);
			}
		};

		// run immediately and then on 5s interval
		fetchRC();
		const intervalId = setInterval(fetchRC, 5000);

		return () => {
			clearInterval(intervalId);
		};
	});
	const HIVE_REGEN_TIME = 5 * 24 * 60;
	let hiveRegenTime = $derived.by(() => {
		if (!rc) return null;
		return moment.duration((1 - rc.percentage * 1e-4) * HIVE_REGEN_TIME, 'minutes');
	});
	let magiRegenTime: moment.Duration | null = $state(null);
	$effect(() => {
		if (!rc || !$accountBalance?.bal?.last_tx_height) {
			magiRegenTime = null;
			return;
		}

		const date = getDateFromBlockHeight($accountBalance.bal.last_tx_height);
		magiRegenTime = moment.duration(
			moment.duration(5, 'days').asSeconds() - moment().diff(moment(date), 'seconds'),
			'seconds'
		);
	});
	function durationToString(d: moment.Duration) {
		let output = '';
		if (d.days() > 0) {
			output = output.concat(`${d.days()} ${d.days() === 1 ? 'Day' : 'Days'}, `);
		}
		if (d.asSeconds() > 0) {
			output = output.concat(`${d.hours()}:${d.minutes().toString().padStart(2, '0')}`);
		}
		return output;
	}
</script>

<Card>
	<div class="rc-wrapper">
		<div>
			<h5 class="rc-title">Magi Resource Credits</h5>
			<div class="bar-and-info">
				<div class="bar-wrapper">
					<Progress
						boundaries={{ min: 0, max: adjustedMaxRCs }}
						currentValue={adjustedRCs}
						timerLabel={magiRegenTime &&
						magiRegenTime.asSeconds() > 0 &&
						$accountBalance.bal.resource_credits / maxRCs < 0.85
							? `Full in ${durationToString(magiRegenTime)}`
							: undefined}
					/>
				</div>
				<span class="info-button">
					<InfoToolip>
						Magi Resource Credits (RC) let you send, swap and stake on Magi. Every HBD you hold on
						Magi gives 1,000 of them, and a Hive account has 10,000 more for free. Used ones come
						back within 5 days. HBD you take off Magi takes its RC with it.
					</InfoToolip>
				</span>
			</div>
		</div>
		{#if isHive}
			<div class="hive-credits">
				<h5>Hive Resource Credits</h5>
				<div class="bar-and-info">
					<div class="bar-wrapper">
						<Progress
							boundaries={{ min: 0, max: rc?.max_mana ?? 0 }}
							currentValue={rc ? Math.min(rc.current_mana, rc.max_mana) : null}
							theme="secondary"
							timerLabel={hiveRegenTime && hiveRegenTime.asSeconds() > 0
								? `Full in ${durationToString(hiveRegenTime)}`
								: undefined}
						/>
					</div>

					<span class="info-button">
						<InfoToolip>
							Hive Resource Credits are non-transferable credits that are used to perform all
							actions across the Hive blockchain. It takes 5 days to regenerate all of your resource
							credits.
						</InfoToolip>
					</span>
				</div>
			</div>
		{/if}
	</div>
</Card>

<style lang="scss">
	.rc-wrapper {
		margin: 0.75rem;
		margin-top: 0rem;
		display: flex;
		flex-direction: column;
		gap: 1.5rem;
		vertical-align: middle;
		font-family: 'Nunito Sans', sans-serif;
		.rc-title {
			color: var(--dash-text-primary);
			font-size: 0.85rem;
			font-weight: 600;
		}
		h5 {
			color: var(--dash-text-primary);
			font-size: 0.85rem;
			font-weight: 600;
			font-family: 'Nunito Sans', sans-serif;
		}
		.bar-and-info {
			display: flex;
			gap: 0.5rem;
			.bar-wrapper {
				flex-grow: 1;
			}
			.info-button {
				padding-top: 1.6rem;
			}
		}
	}
</style>
