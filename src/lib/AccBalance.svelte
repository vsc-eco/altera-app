<script lang="ts">
	import { browser } from '$app/environment';
	import { getHiveAssetName, getHbdAssetName } from '../client';
	import { CoinAmount } from '$lib/currency/CoinAmount';
	import { Coin } from './sendswap/utils/sendOptions';
	import { accountBalanceHistory, sumBalance } from './stores/balanceHistory';
	import { accountBalance } from './stores/currentBalance';
	import moment from 'moment';
	import InfoToolip from './components/InfoTooltip.svelte';
	import { EVM_BRIDGE_ENABLED, numberFormatLanguage } from '$lib/constants';
	import { sHbdAprStore } from '$lib/stores/aprStore';

	type Props = {
		did: string;
	};
	let { did }: Props = $props();

	const hiveAssetName = $derived(browser ? getHiveAssetName() : 'HIVE');
	const hbdAssetName = $derived(browser ? getHbdAssetName() : 'HBD');
	function formatWithUnit(
		amt: CoinAmount<typeof Coin.hive | typeof Coin.hbd>,
		unit: string
	): string {
		const n = Math.abs(amt.amount) / 10 ** amt.coin.decimalPlaces;
		const formatter = new Intl.NumberFormat(numberFormatLanguage, {
			useGrouping: true,
			minimumFractionDigits: amt.coin.decimalPlaces
		});
		return `${amt.amount < 0 ? '-' : ''}${formatter.format(n)} ${unit}`;
	}

	$effect(() => {
		(async () => {
			const total = await sumBalance($accountBalance.bal);
			const lastEntry = $accountBalanceHistory.at(-1);
			if (lastEntry && (moment(lastEntry.date).minutes() === 0 || lastEntry.value !== total)) {
				accountBalanceHistory.update((arr) => {
					if (moment(lastEntry.date).minutes() === 0) {
						arr.push({ date: moment().toDate(), value: total });
					} else {
						arr[arr.length - 1] = { date: moment().toDate(), value: total };
					}
					return arr;
				});
			}
		})();
	});
</script>

<!-- Every link below is this app's own /transactions route with the asset in
     the query; resolve() does not exist in this version of SvelteKit. A block
     disable because prettier splits the tags, which moves the href off the
     line a -next-line comment would cover. -->
<!-- eslint-disable svelte/no-navigation-without-resolve -->
<div class="balances-list">
	<div class="balance-row">
		<a class="row-link" href="/transactions?token=hbd" aria-label="{hbdAssetName} transactions"></a>
		<div class="row-icon hbd"><img src={Coin.hbd.icon} alt="" /></div>
		<div class="row-info">
			<div class="name-row">
				<span class="coin-name">{hbdAssetName}</span>
				<span class="row-amount"
					>{formatWithUnit(
						new CoinAmount($accountBalance.bal.hbd, Coin.hbd, true),
						hbdAssetName
					)}</span
				>
			</div>
			<span class="coin-sub">Hive Backed Dollar</span>
		</div>
	</div>

	<div class="balance-row">
		<a class="row-link" href="/transactions?token=hbd" aria-label="s{hbdAssetName} transactions"
		></a>
		<div class="row-icon shbd"><img src={Coin.hbd.icon} alt="" /></div>
		<div class="row-info">
			<div class="name-row">
				<span class="coin-name">
					s{hbdAssetName}
					<span class="tooltip-inline"
						><InfoToolip
							>s{hbdAssetName} is {hbdAssetName} that remains transferable while earning {$sHbdAprStore !==
							null
								? `${$sHbdAprStore}%`
								: '~12%'} APR</InfoToolip
						></span
					>
				</span>
				<span class="row-amount"
					>{formatWithUnit(
						new CoinAmount($accountBalance.bal.hbd_savings, Coin.hbd, true),
						hbdAssetName
					)}</span
				>
			</div>
			<span class="coin-sub">Liquid Hive Dollar Savings</span>
		</div>
	</div>

	{#if $accountBalance.bal.pending_hbd_unstaking && $accountBalance.bal.pending_hbd_unstaking !== 0}
		<div class="balance-row">
			<a
				class="row-link"
				href="/transactions?token=hbd"
				aria-label="{hbdAssetName} Unstaking transactions"
			></a>
			<div class="row-icon hbd"><img src={Coin.hbd.icon} alt="" /></div>
			<div class="row-info">
				<div class="name-row">
					<span class="coin-name">{hbdAssetName} Unstaking</span>
					<span class="row-amount"
						>{formatWithUnit(
							new CoinAmount($accountBalance.bal.pending_hbd_unstaking, Coin.hbd, true),
							hbdAssetName
						)}</span
					>
				</div>
			</div>
		</div>
	{/if}

	<div class="balance-row">
		<a class="row-link" href="/transactions?token=hive" aria-label="{hiveAssetName} transactions"
		></a>
		<div class="row-icon hive"><img src={Coin.hive.icon} alt="" /></div>
		<div class="row-info">
			<div class="name-row">
				<span class="coin-name">{hiveAssetName}</span>
				<span class="row-amount"
					>{formatWithUnit(
						new CoinAmount($accountBalance.bal.hive, Coin.hive, true),
						hiveAssetName
					)}</span
				>
			</div>
			<span class="coin-sub">Native Hive Token</span>
		</div>
	</div>

	<div class="balance-row">
		<a
			class="row-link"
			href="/transactions?token=hive"
			aria-label="{hiveAssetName} Consensus transactions"
		></a>
		<div class="row-icon consensus"><img src={Coin.hive.icon} alt="" /></div>
		<div class="row-info">
			<div class="name-row">
				<span class="coin-name">{hiveAssetName} Consensus</span>
				<span class="row-amount"
					>{formatWithUnit(
						new CoinAmount($accountBalance.bal.hive_consensus, Coin.hive, true),
						hiveAssetName
					)}</span
				>
			</div>
			<span class="coin-sub">Staked to secure the network</span>
		</div>
	</div>

	{#if $accountBalance.bal.consensus_unstaking !== 0}
		<div class="balance-row">
			<a
				class="row-link"
				href="/transactions?token=hive"
				aria-label="{hiveAssetName} Unstaking transactions"
			></a>
			<div class="row-icon hive"><img src={Coin.hive.icon} alt="" /></div>
			<div class="row-info">
				<div class="name-row">
					<span class="coin-name">{hiveAssetName} Unstaking</span>
					<span class="row-amount"
						>{formatWithUnit(
							new CoinAmount($accountBalance.bal.consensus_unstaking, Coin.hive, true),
							hiveAssetName
						)}</span
					>
				</div>
			</div>
		</div>
	{/if}

	<div class="balance-row">
		<a class="row-link" href="/transactions?token=btc" aria-label="Bitcoin transactions"></a>
		<div class="row-icon btc"><img src={Coin.btc.icon} alt="Bitcoin" /></div>
		<div class="row-info">
			<div class="name-row">
				<span class="coin-name">Bitcoin</span>
				<span class="row-amount"
					>{new CoinAmount($accountBalance.bal.btc, Coin.btc, true).toPrettyString()}</span
				>
			</div>
			<span class="coin-sub">Bitcoin, mapped 1:1 from the vault</span>
		</div>
	</div>

	{#if EVM_BRIDGE_ENABLED}
		<div class="balance-row">
			<a class="row-link" href="/transactions?token=eth" aria-label="Ethereum transactions"></a>
			<div class="row-icon eth"><img src={Coin.eth.icon} alt="Ethereum" /></div>
			<div class="row-info">
				<div class="name-row">
					<span class="coin-name">Ethereum</span>
					<!-- 6 places, as the connected-wallet card shows ETH (Balance.svelte decimalsFor) -->
					<span class="row-amount"
						>{($accountBalance.bal.eth / 10 ** Coin.eth.decimalPlaces).toLocaleString(
							numberFormatLanguage,
							{ minimumFractionDigits: 6, maximumFractionDigits: 6 }
						)} ETH</span
					>
				</div>
				<span class="coin-sub">Ethereum Native Asset Mapping</span>
			</div>
		</div>

		<div class="balance-row">
			<a class="row-link" href="/transactions?token=usdc" aria-label="USD Coin transactions"></a>
			<div class="row-icon usdc"><img src={Coin.usdc.icon} alt="USD Coin" /></div>
			<div class="row-info">
				<div class="name-row">
					<span class="coin-name">USD Coin</span>
					<span class="row-amount"
						>{new CoinAmount($accountBalance.bal.usdc, Coin.usdc, true).toPrettyString()}</span
					>
				</div>
				<span class="coin-sub">USDC (Ethereum) Asset Mapping</span>
			</div>
		</div>
	{/if}
</div>

<style lang="scss">
	.balances-list {
		display: flex;
		flex-direction: column;
	}

	.balances-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 0.625rem;
	}
	.balances-title {
		font-size: 0.85rem;
		font-weight: 600;
		color: var(--dash-text-primary);
	}

	.balance-row {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.625rem 0;
		border-bottom: 1px solid var(--dash-divider);
		position: relative;
	}

	/* The link is laid OVER the row rather than wrapped around it: the sHBD
	   row carries a tooltip, and a button inside an anchor is neither valid
	   nor operable. Anything in the row that is itself interactive is lifted
	   above it. */
	.row-link {
		position: absolute;
		inset: 0;
		border-radius: 8px;
	}
	.row-link:focus-visible {
		outline: 2px solid var(--alt-tx-2);
		outline-offset: 2px;
	}
	.balance-row:hover .coin-name {
		text-decoration: underline;
	}
	.tooltip-inline {
		position: relative;
		z-index: 1;
	}
	.balance-row:last-child {
		border-bottom: none;
	}

	.row-icon {
		width: 36px;
		height: 36px;
		border-radius: 50%;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}
	.row-icon img {
		width: 36px;
		height: 36px;
		border-radius: 50%;
	}

	.row-info {
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
		flex: 1;
		min-width: 0;
	}

	.name-row {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 0.125rem 0.5rem;
		min-width: 0;
	}

	.coin-name {
		font-size: 0.875rem;
		font-weight: 600;
		color: var(--dash-text-primary);
		display: flex;
		align-items: center;
		gap: 0.25rem;
		min-width: 0;
	}
	.coin-sub {
		font-size: 0.75rem;
		color: var(--dash-text-muted);
		font-weight: 400;
	}
	.tooltip-inline {
		display: inline-flex;
		vertical-align: middle;
	}

	.row-amount {
		font-size: 0.85rem;
		font-weight: 600;
		color: var(--dash-text-primary);
		white-space: nowrap;
		flex-shrink: 0;
	}
</style>
