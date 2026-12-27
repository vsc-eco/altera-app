import { writable } from 'svelte/store';
import { GetAccountBalanceStore, GetStateByKeysStore } from '$houdini';
import { browser } from '$app/environment';
import { DHive } from '$lib/magiTransactions/dhive';
import { getAuth, type Auth } from '$lib/auth/store';
import { getUsernameFromAuth } from '$lib/getAccountName';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
import {
	BTC_MAPPING_CONTRACT_ID,
	ETH_CHAIN_ID,
	EVM_BRIDGE_CONTRACT_ID,
	EVM_BRIDGE_ENABLED,
	EVM_MIN_ETH_DEPOSIT_WEI,
	EVM_MIN_ETH_WITHDRAWAL_WEI,
	USDC_TOKEN_ADDRESS
} from '$lib/constants';
import { fromChainUnits } from '$lib/currency/chainAmount';
import { evmBalanceKey } from '$lib/magiTransactions/evmBridge';
import {
	chainIdFromDid,
	fetchEvmOnChainBalances
} from '$lib/cards/ConnectedWallet/evmOnChainBalances';
import { queryOnce } from '$lib/queryOnce';
import {
	btcSendFeeReserve,
	fetchBtcFeeReserve,
	spendableSats,
	type MempoolAddressStats
} from '$lib/stores/btcSpendable';

type AccountBalanceSnapshot = {
	bal: AccountBalance;
	connectedBal: ConnectedWalletBalance | undefined;
};

/**
 * Resolve a raw balance (in smallest units) for a given coin on a given network
 * from the current balance snapshot. Returns 0 if no balance is tracked for the
 * combination.
 *
 * - Magi network reads from `bal` (on-chain VSC balances)
 * - Every mainnet reads from `connectedBal` (what the connected wallet holds
 *   on its own chain)
 * - All other network/coin combos fall back to 0
 */
export function getBalanceSmallestUnits(
	snapshot: AccountBalanceSnapshot | undefined | null,
	coin: (typeof Coin)[keyof typeof Coin],
	network: (typeof Network)[keyof typeof Network]
): number {
	if (!snapshot) return 0;
	// Mainnet reads from the connected wallet. BTC mainnet comes from the reown
	// BitcoinAdapter's on-chain address (via mempool.space), Hive mainnet from
	// the aioha L1 account snapshot, Ethereum mainnet from the reown EVM
	// address. eth_mainnet used to be missing from this list and fell through
	// to `bal`, so the Max for an ETH-from-Ethereum swap was the user's
	// MAGI-held ETH — a number from the wrong chain entirely.
	if (
		network.value === Network.hiveMainnet.value ||
		network.value === Network.btcMainnet.value ||
		network.value === Network.ethMainnet.value
	) {
		const val = snapshot.connectedBal?.[coin.value as keyof ConnectedWalletBalance];
		return typeof val === 'number' ? val : 0;
	}
	const val = snapshot.bal?.[coin.value as keyof AccountBalance];
	return typeof val === 'number' ? val : 0;
}

/**
 * Returns a `CoinAmount` for the given coin/network balance, ready for display
 * or arithmetic. Values >= 0, zero when no balance is available.
 */
export function getBalanceAmount<C extends (typeof Coin)[keyof typeof Coin]>(
	snapshot: AccountBalanceSnapshot | undefined | null,
	coin: C,
	network: (typeof Network)[keyof typeof Network]
): CoinAmount<C> {
	const raw = getBalanceSmallestUnits(snapshot, coin, network);
	return new CoinAmount(raw, coin, true);
}

async function fetchBtcBalance(did: string): Promise<number> {
	try {
		const result = await queryOnce(new GetStateByKeysStore(), {
			variables: {
				contractId: BTC_MAPPING_CONTRACT_ID,
				keys: [`a-${did}`],
				encoding: 'hex'
			},
			policy: 'NetworkOnly'
		});
		const state = result.data?.getStateByKeys;
		if (!state) return 0;
		const hex = state[`a-${did}`];
		if (!hex || typeof hex !== 'string') return 0;
		return parseInt(hex, 16) || 0;
	} catch (err) {
		console.error('Failed to fetch BTC balance', err);
		return 0;
	}
}

/**
 * The EVM bridge's proving fee per asset, in smallest units (its pf-<asset>
 * keys, prooffee.go): charged on top of every withdrawal, also when the gas fee
 * is deducted from the amount (deposits pay none since DEPOSIT-FREE-1). The
 * withdraw max leaves room for it, as the BTC max leaves btcSendFeeReserve.
 */
export const evmProofFee = writable<{ eth: number; usdc: number }>({ eth: 0, usdc: 0 });

/**
 * Smallest deposit the bridge credits per asset, in smallest units (DUST-1:
 * less is not credited and stays in the vault). ETH's is a contract constant;
 * a token's is a tenth of the minimum withdrawal in its registry entry
 * (t-<chain>-<address> = "symbol|decimals|minWithdrawal|..."). null = not
 * known yet, and the deposit page does not send.
 */
export const evmMinDeposit = writable<{ eth: number; usdc: number | null }>({
	eth: EVM_MIN_ETH_DEPOSIT_WEI,
	usdc: null
});

/**
 * Smallest withdrawal the bridge sends per asset, in smallest units: ETH's is
 * a contract constant, a token's is in its registry entry (the third field).
 * The router withdraws a swap's output less the proof fee, so a swap paid out
 * on Ethereum needs that net amount at or above this. null = not known yet.
 */
export const evmMinWithdrawal = writable<{ eth: number; usdc: number | null }>({
	eth: EVM_MIN_ETH_WITHDRAWAL_WEI,
	usdc: null
});

/**
 * What the EVM bridge uses to price a USDC withdrawal's Ethereum gas: the
 * registry's gas limit (the fifth field of t-<chain>-<address>; 0 = its
 * 65,000 default) and tgr-usdc, USDC smallest units per 1 ETH. null = not read.
 * withdrawFee.ts turns them into what the withdrawal screens show.
 */
export const evmUsdcGas = writable<{ gasLimit: number | null; rate: bigint | null }>({
	gasLimit: null,
	rate: null
});

/**
 * The gas limit the EVM bridge sends an ETH withdrawal with when it names none
 * (its egl key, setETHGasLimit; 0 = unset, the bridge's 21,000 default). The
 * withdraw screen names none. null = not read.
 */
export const evmEthGasLimit = writable<number | null>(null);

/**
 * ETH and USDC held on Magi: the EVM bridge's ledger keys, stored as decimal
 * strings (wei / USDC's 6 places), under the account's canonical DID. Zero
 * when the bridge is not enabled on this network.
 */
async function fetchEvmBalances(did: string): Promise<{ eth: number; usdc: number }> {
	if (!EVM_BRIDGE_ENABLED) return { eth: 0, usdc: 0 };
	const ethKey = evmBalanceKey(did, Coin.eth.value);
	const usdcKey = evmBalanceKey(did, Coin.usdc.value);
	const usdcRegistryKey = `t-${ETH_CHAIN_ID}-${USDC_TOKEN_ADDRESS.slice(2).toLowerCase()}`;
	try {
		const result = await queryOnce(new GetStateByKeysStore(), {
			variables: {
				contractId: EVM_BRIDGE_CONTRACT_ID,
				keys: [ethKey, usdcKey, 'pf-eth', 'pf-usdc', usdcRegistryKey, 'tgr-usdc', 'egl']
			},
			policy: 'NetworkOnly'
		});
		const state = (result.data?.getStateByKeys ?? {}) as Record<string, string | null>;
		evmProofFee.set({
			eth: fromChainUnits(state['pf-eth'], Coin.eth),
			usdc: fromChainUnits(state['pf-usdc'], Coin.usdc)
		});
		const usdcRegistry = (state[usdcRegistryKey] ?? '').split('|');
		const usdcMinWithdrawal = Number(usdcRegistry[2]);
		const usdcGasLimit = Number(usdcRegistry[4]);
		const usdcRate = state['tgr-usdc'];
		const egl = state['egl'];
		evmEthGasLimit.set(egl && /^\d+$/.test(egl) ? Number(egl) : 0);
		evmUsdcGas.set({
			gasLimit: usdcRegistry.length > 4 && Number.isFinite(usdcGasLimit) ? usdcGasLimit : null,
			rate: usdcRate && /^\d+$/.test(usdcRate) ? BigInt(usdcRate) : null
		});
		evmMinDeposit.set({
			eth: EVM_MIN_ETH_DEPOSIT_WEI,
			// MinDeposit() = MinWithdrawal / MinDepositDivisor (10)
			usdc:
				Number.isFinite(usdcMinWithdrawal) && usdcMinWithdrawal > 0
					? Math.floor(usdcMinWithdrawal / 10)
					: null
		});
		evmMinWithdrawal.set({
			eth: EVM_MIN_ETH_WITHDRAWAL_WEI,
			usdc: Number.isFinite(usdcMinWithdrawal) && usdcMinWithdrawal > 0 ? usdcMinWithdrawal : null
		});
		return {
			eth: fromChainUnits(state[ethKey], Coin.eth),
			usdc: fromChainUnits(state[usdcKey], Coin.usdc)
		};
	} catch (err) {
		console.error('Failed to fetch ETH/USDC balances', err);
		return { eth: 0, usdc: 0 };
	}
}

/**
 * Detect Bitcoin network from address prefix. `tb1`, `2`, `m` and
 * `n` are testnet (including regtest which shares the same prefixes
 * as testnet3); everything else is mainnet.
 */
export function isBtcTestnetAddress(address: string): boolean {
	if (!address) return false;
	if (address.startsWith('tb1') || address.startsWith('bcrt1')) return true;
	const first = address[0];
	return first === '2' || first === 'm' || first === 'n';
}

/**
 * On-chain Bitcoin wallet balance via mempool.space's public REST
 * API: what the wallet can spend now, in sats (confirmed coins less
 * what pending payments spend; unconfirmed change is not spendable
 * yet). Used for the QuickSwap card and /swap so reown-BTC users see
 * their real wallet max instead of the Magi-mapped balance. Also
 * refreshes the miner-fee reserve a send must leave room for.
 */
async function fetchOnChainBtcBalance(address: string): Promise<number | undefined> {
	if (!address) return 0;
	const base = isBtcTestnetAddress(address)
		? 'https://mempool.space/testnet/api/address/'
		: 'https://mempool.space/api/address/';
	// A failed read is unknown (undefined), not 0: 0 made the swap card say "Not
	// enough BTC" over a wallet holding coins. The caller then keeps the last
	// balance it had.
	try {
		const [res, reserve] = await Promise.all([
			fetch(`${base}${address}`),
			fetchBtcFeeReserve(isBtcTestnetAddress(address))
		]);
		btcSendFeeReserve.set(reserve);
		if (!res.ok) return undefined;
		return spendableSats((await res.json()) as MempoolAddressStats);
	} catch (err) {
		console.error('Failed to fetch on-chain BTC balance', err);
		return undefined;
	}
}

export type AccountBalance = {
	hbd: number;
	hbd_savings: number;
	/** Block height of the last sHBD interest payout (mirrors Hive's
	 *  savings_hbd_last_interest_payment). Used to estimate the next payout. */
	hbd_claim: number;
	pending_hbd_unstaking: number;
	hive: number;
	hive_consensus: number;
	consensus_unstaking: number;
	btc: number;
	/** wei, rounded down to whole gwei (chainAmount.fromChainUnits) */
	eth: number;
	usdc: number;
	resource_credits: number;
	last_tx_height: number;
};

/**
 * Native mainnet balances for the user's connected wallets — what the wallet
 * itself holds on its own chain, never what the bridge holds for it on Magi
 * (that is `AccountBalance`). It was named for Hive back when Hive L1 was the
 * only mainnet a wallet could hold anything on; the name outlived that, and
 * the EVM assets had no field to be stored in at all, so every Ethereum
 * balance on screen was a hardcoded 0.
 *
 * `hive`/`hbd` come from the Hive L1 account (aioha only), `btc` from the
 * on-chain Bitcoin wallet (reown Bitcoin adapter only), `eth`/`usdc` from
 * Ethereum (reown EVM adapter only).
 *
 * Every field is in the app's smallest units. An asset is `undefined` when
 * this login cannot hold it, or when its read failed — NOT zero: the picker
 * shows "—" rather than claiming an empty wallet.
 */
export type ConnectedWalletBalance = {
	hbd: number;
	hive: number;
	btc?: number;
	eth?: number;
	usdc?: number;
};

// svelte store for current balance (updated in AccBalance.svelte)
export const accountBalance = writable<{
	bal: AccountBalance;
	connectedBal: ConnectedWalletBalance | undefined;
	loading: boolean;
}>({
	bal: getDefaultBalance(),
	connectedBal: undefined,
	loading: true
});

export function getDefaultBalance(): AccountBalance {
	return {
		hbd: 0,
		hbd_savings: 0,
		hbd_claim: 0,
		pending_hbd_unstaking: 0,
		hive: 0,
		hive_consensus: 0,
		consensus_unstaking: 0,
		btc: 0,
		eth: 0,
		usdc: 0,
		resource_credits: 0,
		last_tx_height: 0
	};
}

let intervalId: NodeJS.Timeout | null = null;
/**
 * DID the running interval polls for, or null when idle. The interval captures
 * its `auth` in a closure, so it must be torn down and restarted when the user
 * switches account — otherwise it keeps writing the PREVIOUS account's
 * balances into the store every 5s and the dashboard never updates.
 */
let pollingDid: string | null = null;

/**
 * One pass of `fetchAccountData` is a GetAccountBalance plus several contract
 * state reads, and it runs for the whole app, on every page. At five seconds
 * it was most of what a wallet sitting still asked the node for. Nothing here
 * moves without a transaction, and a transaction the reader makes refreshes
 * this directly rather than waiting for a tick.
 */
export const BALANCE_POLL_MS = 15000;

/** Catches the tab coming back, so a skipped poll is made up at once. */
let onVisible: (() => void) | null = null;

export function startAccountPolling(auth: Auth) {
	if (!browser || !auth.value) return;

	const did = auth.value.did;
	// Already polling this account: leave the running interval alone (the
	// layout effect re-runs on unrelated auth changes, e.g. the profile
	// picture being filled in).
	if (pollingDid === did) return;

	// Different account (or first start): drop the old loop, including any
	// in-flight request, before starting the new one.
	stopAccountPolling();
	pollingDid = did;

	// Initial fetch
	fetchAccountData(auth);

	// Set up interval. A hidden tab asks for nothing: this loop is several
	// requests every five seconds, for a page nobody is looking at. It catches
	// up the moment the tab comes back, so the balance is never stale on
	// screen.
	intervalId = setInterval(() => {
		if (document.hidden) return;
		fetchAccountData(auth);
	}, BALANCE_POLL_MS);
	onVisible = () => {
		if (!document.hidden && pollingDid === did) fetchAccountData(auth);
	};
	document.addEventListener('visibilitychange', onVisible);
}

async function fetchAccountData(auth: Auth) {
	try {
		if (!auth.value) throw 'Not authenticated';
		const requestedDid = auth.value.did;
		const accBalancesStore = new GetAccountBalanceStore();

		const username = getUsernameFromAuth(auth);

		// Reown Bitcoin wallets (Leather, Xverse, etc.) — fetch the
		// on-chain BTC balance from mempool.space so the QuickSwap
		// mainnet↔mainnet flow can show a real Max for BTC. EVM
		// reown wallets have no BTC on-chain balance and stay
		// undefined here.
		const isReownBtc =
			auth.value?.provider === 'reown' && auth.value.did?.startsWith('did:pkh:bip122:');
		const btcWalletAddress = isReownBtc ? auth.value!.address : undefined;

		// The EVM equivalent: what the connected wallet holds ON ETHEREUM. The
		// Magi-side figures below come from the bridge's ledger and are a
		// different number; nothing read this one, so "Ethereum Mainnet" in the
		// swap card's source picker showed 0 for every wallet that had funds.
		const isReownEvm =
			auth.value?.provider === 'reown' && auth.value.did?.startsWith('did:pkh:eip155:');
		const evmWalletAddress = isReownEvm ? auth.value!.address : undefined;

		const [magiBal, btcBalance, connectedBal, onChainBtcBalance, evmBalances, onChainEvm] =
			await Promise.all([
				queryOnce(accBalancesStore, {
					variables: { account: auth.value!.did },
					policy: 'NetworkOnly'
				}),
				fetchBtcBalance(auth.value!.did),
				auth.value?.provider === 'aioha' && username
					? DHive.database.getAccounts([username])
					: undefined,
				btcWalletAddress ? fetchOnChainBtcBalance(btcWalletAddress) : Promise.resolve(undefined),
				fetchEvmBalances(auth.value!.did),
				evmWalletAddress
					? fetchEvmOnChainBalances(evmWalletAddress, chainIdFromDid(auth.value!.did))
					: Promise.resolve(undefined)
			]);

		const magiBalanceObj = (() => {
			if (magiBal.data) {
				const resultBal = magiBal.data.getAccountBalance;
				const resultRC = magiBal.data.getAccountRC;

				const balances: AccountBalance = {
					hbd: resultBal?.hbd ?? 0,
					hbd_savings: resultBal?.hbd_savings ?? 0,
					hbd_claim: resultBal?.hbd_claim ?? 0,
					pending_hbd_unstaking: resultBal?.pending_hbd_unstaking ?? 0,
					hive: resultBal?.hive ?? 0,
					hive_consensus: resultBal?.hive_consensus ?? 0,
					consensus_unstaking: resultBal?.consensus_unstaking ?? 0,
					btc: btcBalance,
					eth: evmBalances.eth,
					usdc: evmBalances.usdc,
					resource_credits: resultRC?.amount ?? 0,
					last_tx_height: resultRC?.block_height ?? 0
				};
				return balances;
			}
		})();

		const connectedBalanceObj = (() => {
			if (connectedBal) {
				const acc = connectedBal[0];
				const hiveBalance =
					typeof acc.balance === 'string'
						? parseFloat(acc.balance.split(' ')[0])
						: acc.balance.amount;
				const hbdBalance =
					typeof acc.hbd_balance === 'string'
						? parseFloat(acc.hbd_balance.split(' ')[0])
						: acc.hbd_balance.amount;
				const balances: ConnectedWalletBalance = {
					hive: new CoinAmount(hiveBalance, Coin.hive).amount,
					hbd: new CoinAmount(hbdBalance, Coin.hbd).amount
				};
				return balances;
			}
			if (typeof onChainBtcBalance === 'number') {
				// Reown BTC wallet without a Hive L1 account — connectedBal
				// still exists, just with zero HIVE/HBD.
				return {
					hive: 0,
					hbd: 0,
					btc: onChainBtcBalance
				} satisfies ConnectedWalletBalance;
			}
			if (onChainEvm) {
				// Same for a reown EVM wallet: no Hive account behind it, but it
				// still has mainnet balances to report.
				return { hive: 0, hbd: 0, ...onChainEvm } satisfies ConnectedWalletBalance;
			}
		})();
		if (connectedBalanceObj && typeof onChainBtcBalance === 'number') {
			connectedBalanceObj.btc = onChainBtcBalance;
		}
		// Only the keys that came back: a leg whose read failed is absent from
		// `onChainEvm` and has to stay absent here too, so the picker can tell
		// "not known" from "none" and a later poll that succeeds is not
		// overwritten by an earlier one that did not.
		if (connectedBalanceObj && onChainEvm) {
			Object.assign(connectedBalanceObj, onChainEvm);
		}

		// The user may have switched account while these requests were in
		// flight. Dropping the response keeps the previous account's balances
		// from landing in the store after the switch cleared it.
		if (pollingDid !== requestedDid) return;

		if (magiBalanceObj && connectedBalanceObj) {
			accountBalance.set({
				bal: magiBalanceObj,
				connectedBal: connectedBalanceObj,
				loading: false
			});
		} else if (magiBalanceObj) {
			accountBalance.update((current) => ({
				...current,
				bal: magiBalanceObj,
				loading: false
			}));
		} else if (connectedBalanceObj) {
			accountBalance.update((current) => ({
				...current,
				connectedBal: connectedBalanceObj,
				loading: false
			}));
		}
	} catch (error) {
		console.error('Failed to fetch account data:', error);
	}
}

export function stopAccountPolling() {
	if (intervalId) {
		clearInterval(intervalId);
		intervalId = null;
	}
	if (onVisible) {
		document.removeEventListener('visibilitychange', onVisible);
		onVisible = null;
	}
	// Also invalidates any in-flight fetchAccountData response.
	pollingDid = null;
}
