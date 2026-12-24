/**
 * What an ETH or USDC withdrawal to Ethereum needs read before it can be priced
 * as the bridge will price it: the gas the receiving address takes (ETH), the
 * bridge's own gas quote, and a dollar price for the fee limit. Shared by the
 * Withdraw page and the Transfer page, which sign the same call.
 *
 * Call it while a component is being created: it runs effects.
 */
import { isAddress } from 'viem';
import { usdPerUnit } from '$lib/currency/convert';
import {
	ethPayoutGasLimit,
	fetchEvmPayoutGas,
	type EvmPayoutGas
} from '$lib/magiTransactions/eth/payoutFee';
import { Coin } from './sendOptions';

export function evmWithdrawQuote(
	input: () => { active: boolean; did: string | undefined; coin: Coin; address: string }
) {
	let gasLimit = $state<number | null>(null);
	let gas = $state<EvmPayoutGas>({ status: 'unknown' });
	let usd = $state(0);

	const active = $derived(input().active);
	const did = $derived(input().did);
	const coin = $derived(input().coin);
	const address = $derived(input().address);

	// ETH: the gas a transfer to this address takes, plus 20%. Without it the
	// bridge holds its own default of 250,000 units, ten times what a plain
	// address needs, and gives most of it back an hour later.
	$effect(() => {
		gasLimit = null;
		if (!active || !did || coin.value !== Coin.eth.value || !isAddress(address)) return;
		const [d, a] = [did, address];
		let live = true;
		const t = setTimeout(() => {
			ethPayoutGasLimit(d, a, 1n).then((g) => {
				if (live) gasLimit = g;
			});
		}, 400);
		return () => {
			live = false;
			clearTimeout(t);
		};
	});
	$effect(() => {
		gas = { status: 'unknown' };
		if (!active || !did) return;
		const [d, c] = [did, coin.value];
		let live = true;
		const read = () =>
			fetchEvmPayoutGas(d, c).then((g) => {
				if (live) gas = g;
			});
		read();
		const timer = setInterval(read, 30_000);
		return () => {
			live = false;
			clearInterval(timer);
		};
	});
	$effect(() => {
		usd = 0;
		if (!active) return;
		let live = true;
		usdPerUnit(coin)
			.then((p) => {
				if (live) usd = p;
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	});

	return {
		get gasLimit() {
			return gasLimit;
		},
		get gas() {
			return gas;
		},
		get usd() {
			return usd;
		}
	};
}
