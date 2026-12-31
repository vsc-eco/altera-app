import { postingMetadataFromString, type Account } from '$lib/auth/hive/accountTypes';
import { swapToHbdAction, type StatusAction } from './swapToHbd';
import { isEvmBridgeCoin } from '$lib/magiTransactions/evmBridge';
import { wagmiConfig } from '$lib/auth/reown';
import { authStore, getAuth, type Auth } from '$lib/auth/store';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { getDidFromUsername, getUsernameFromAuth, getUsernameFromDid } from '$lib/getAccountName';
import { btcSigner } from '$lib/magiTransactions/bitcoin/signer';
import { getEVMOpType } from '$lib/magiTransactions/eth';
import {
	createClient,
	signAndBrodcastTransaction,
	type Transaction
} from '$lib/magiTransactions/eth/client';
import {
	prepareWalletRouterSwap,
	walletSwapFromMagi
} from '$lib/magiTransactions/eth/walletRouterSwap';
import { wagmiSigner } from '$lib/magiTransactions/eth/wagmi';
import { executeTx, getSendOpGenerator, getSendOpType } from '$lib/magiTransactions/hive';
import { ethPayoutGasLimit } from '$lib/magiTransactions/eth/payoutFee';
import { getHiveDepositOp } from '$lib/magiTransactions/hive/vscOperations/deposit';
import {
	getKeepsatsDestinationDid,
	getKeepsatsTransferOp
} from '$lib/magiTransactions/hive/vscOperations/keepsatsTransfer';
import {
	getBtcApproveOp,
	getEvmAssetApproveOp,
	getTokenApproveOp,
	getHiveSwapOp,
	hasQuoteMinimum,
	hivePaidSwapRcShortfall,
	hiveSwapRcLimit,
	SWAP_NEEDS_QUOTE_MESSAGE
} from '$lib/magiTransactions/hive/vscOperations/swap';
import {
	btcPayoutShortfallMessage,
	estimateCallRc,
	evmPayoutShortfallMessage,
	HIVE_RETURN_PAYOUT_EXTRA_RC,
	MAX_RC_LIMIT,
	rcShortfallMessage,
	sizeBtcPayoutSwap,
	sizeEvmPayoutSwap,
	sizeHbdSwap,
	swapHbdCapMessage,
	maxHbdForSwap,
	SWAP_HBD_MIN_RC,
	SWAP_HBD_CUSTOM_MIN_RC
} from '$lib/magiTransactions/hive/vscOperations/rcSizing';
import { BTC_MAPPING_CONTRACT_ID, EVM_BRIDGE_CONTRACT_ID } from '$lib/constants';
import { isNativeAsset } from '$lib/pools/assets';
import {
	fetchCustomTokens,
	fetchTransferableTokens,
	customTokenCoin,
	type CustomToken
} from '$lib/tokens/customTokens';
import { assertBtcRecipientAllowed } from './btcAddressGuard';
import { getCustomTokenTransferOp } from '$lib/magiTransactions/hive/vscOperations/customTokenTransfer';
import {
	ETH_ADDRESS_WRONG,
	isEthAddress,
	magiRecipient,
	magiSettlementMismatch,
	sameMagiAccount
} from './magiRecipient';
import { getHbdAssetName, getHiveAssetName, isVscTestnet } from '../../../client';
import {
	accountBalance,
	type AccountBalance,
	getBalanceSmallestUnits
} from '$lib/stores/currentBalance';
import {
	fetchTxs,
	getTimestamp,
	magiTxsStore,
	waitForExtend,
	type TransactionInter
} from '$lib/stores/txStores';
import { getAccounts } from '@aioha/aioha/build/rpc';
import type { Operation, TransferOperation } from '@hiveio/dhive';
import { Network as BtcNetwork, validate } from 'bitcoin-address-validation';
import moment, { type Moment } from 'moment';
import { get } from 'svelte/store';
import { addLocalTransaction } from '../../stores/localStorageTxs';
import { getIntermediaryNetwork } from './getNetwork';
import swapOptions, {
	Coin,
	Network,
	nativeSwapCoins,
	networkMap,
	getFromOption,
	getToOption,
	type CoinOnNetwork,
	type AssetOption,
	type IntermediaryNetwork
} from './sendOptions';
import type { TxStateBase } from './txState.svelte';
import { SwapTxState, TransferTxState, WithdrawTxState, type TxState } from './txState.svelte';
import { swapFeeExceedsGuard, swapFeeGuardMessage } from '$lib/pools/swapCalc';

/**
 * The first option that has something in it. Resolved through
 * `getBalanceSmallestUnits` rather than reading the two columns here: this
 * used to understand only Magi and Hive mainnet, so an option on any other
 * mainnet counted as empty no matter what the wallet held.
 */
export function scanForBalance(opts: CoinOnNetwork[]): CoinOnNetwork | undefined {
	const accBal = get(accountBalance);
	for (const opt of opts) {
		if (getBalanceSmallestUnits(accBal, opt.coin, opt.network) > 0) return opt;
	}
}

let tx_session_id = 0;

export function getTxSessionId() {
	return ++tx_session_id;
}

type ValidationError = {
	success: false;
	error: string;
};
type ValidationSuccess = {
	success: true;
	img?: string;
	displayName?: string;
};
type ValidationResult = ValidationSuccess | ValidationError;
export async function validateAddress(
	address: string,
	internalOnly = false
): Promise<ValidationResult> {
	if (address.length < 3) {
		return {
			success: false,
			error: 'Minimum address length is 3 characters'
		};
	} else if (address.length <= 16) {
		const accountInfo: Account = (await getAccounts([address])).result[0];
		if (accountInfo) {
			let displayName: string | undefined = undefined;
			if (accountInfo.posting_json_metadata) {
				const postingMetadata = postingMetadataFromString(
					accountInfo.posting_json_metadata
				).profile;
				displayName = postingMetadata['name'];
			}
			return {
				success: true,
				displayName: displayName
			};
		}
		return {
			success: false,
			error: 'No hive account found with this username'
		};
	} else if (address.length === 42 && address.startsWith('0x')) {
		if (!isEthAddress(address)) return { success: false, error: ETH_ADDRESS_WRONG };
		return {
			success: true
		};
	} else if (validate(address, BtcNetwork.mainnet)) {
		if (internalOnly) {
			return {
				success: true
			};
		}
		return {
			success: true
		};
	}
	return {
		success: false,
		error: 'Address must be a Hive username, EVM address, or Bitcoin address'
	};
}

export async function getDisplayName(did: string) {
	if (!did.startsWith('hive:')) {
		return null;
	}
	const accountInfo: Account = (await getAccounts([getUsernameFromDid(did)])).result[0];
	if (!accountInfo) {
		return null;
	}
	if (!accountInfo.posting_json_metadata) {
		return undefined;
	}
	const postingMetadata = postingMetadataFromString(accountInfo.posting_json_metadata).profile;
	if (postingMetadata['name']) {
		return postingMetadata['name'];
	}
}

export function getRecipientNetworks(did: string): NetworkOptionParam[] {
	if (did.startsWith('hive:')) {
		return [Network.hiveMainnet, Network.magi];
	}
	if (did.startsWith('did:pkh:eip155:1:')) {
		// Ethereum for ETH and USDC only: `solveToNetworks` intersects this with
		// the asset's own networks, so HIVE, HBD and BTC to an 0x stay on Magi.
		return [
			Network.magi,
			Network.ethMainnet,
			{
				...Network.hiveMainnet,
				disabled: true,
				disabledMemo: `Not available for EVM accounts`
			}
		];
	}
	if (did.startsWith('did:pkh:bip122:')) {
		return [
			Network.magi,
			Network.btcMainnet,
			{
				...Network.hiveMainnet,
				disabled: true,
				disabledMemo: `Not available for BTC accounts`
			}
		];
	}
	if (did.startsWith('btc:')) {
		return [Network.btcMainnet];
	}
	return [];
}

/**
 * Networks reachable via a given rail. Mirrors the old `getMethodNetworks`:
 * `magi` rail → magi + hiveMainnet; `lightning` rail → lightning. Used by
 * `solveNetworkConstraints` to constrain available networks/assets.
 */
function getRailNetworks(rail: Network | undefined) {
	if (rail?.value === Network.magi.value) {
		return [Network.magi, Network.hiveMainnet];
	} else if (rail?.value === Network.lightning.value) {
		return [Network.lightning];
	}
	return [];
}

function getDidNetworks(did: string) {
	const result = [Network.magi, Network.lightning];
	if (did.startsWith('hive:')) result.push(Network.hiveMainnet);
	return result;
}

const lastPaidCache: {
	contacts: Map<string, string | 'Never'>;
	networks: Map<string, string | 'Never'>;
	lastLength: number;
} = {
	contacts: new Map(),
	networks: new Map(),
	lastLength: 0
};
export function clearLastPaidCache() {
	lastPaidCache.contacts.clear();
	lastPaidCache.networks.clear();
}
export function momentToLastPaidString(lastPaid?: Moment | 'Never') {
	if (!lastPaid) return 'Never';
	return lastPaid === 'Never' ? lastPaid : `on ${lastPaid.format('MMM DD, YYYY')}`;
}
// increment through store, keep fetching more to find last paid
export async function getLastPaidContact(toDid: string): Promise<moment.Moment | 'Never'> {
	const auth = get(authStore);
	if (!auth.value?.did) return 'Never';
	const cached = lastPaidCache.contacts.get(toDid);
	if (cached) {
		if (cached === 'Never') return 'Never';
		return moment(cached);
	}
	let lastChecked = 0;
	let lastLength = 0;
	let store = get(magiTxsStore);
	let retries = 0;
	do {
		if (store.length <= lastLength) {
			retries++;
		} else {
			retries = 0;
		}
		lastLength = store.length;
		for (const tx of store.slice(lastChecked)) {
			if (!tx.ops) continue;
			for (const op of tx.ops) {
				if (op?.data.to === toDid) {
					const date = getTimestamp(tx);
					const valid = isValidIsoDate(date);
					lastPaidCache.contacts.set(toDid, valid ? date : 'Never');
					return valid ? moment(date) : 'Never';
				}
			}
		}
		lastChecked = Math.max(store.length - 1, 0);
		await fetchTxs(auth.value.did, 'extend', undefined, 12);
		store = get(magiTxsStore);
	} while (store.length > lastLength && retries < 3);
	return 'Never';
}

export function isValidIsoDate(dateString: string): boolean {
	const date = new Date(dateString);
	const splitChars: RegExp = /[.Z]/;
	return !isNaN(date.getTime()) && date.toISOString().startsWith(dateString.split(splitChars)[0]);
}

// TODO: probably use a record instead, to filter by name but keep other data
export type RecipientData = {
	name?: string;
	did: string;
	date: string;
};
export async function getRecentContacts(auth: Auth): Promise<RecipientData[]> {
	if (!auth.value) return [];
	const result = new Map<string, RecipientData>();
	const leaveOut = ['v4vapp'];
	let lastChecked = 0;
	let lastLength = 0;
	let store: TransactionInter[] = get(magiTxsStore);
	do {
		lastLength = store.length;
		for (const tx of store.slice(lastChecked)) {
			if (!tx.ops) continue;
			for (const op of tx.ops) {
				if (!op || op.data.from !== auth.value.did) continue;
				const username = getUsernameFromDid(op.data.to);
				if (!leaveOut.includes(username) && !result.has(username)) {
					result.set(username, {
						name: (await getDisplayName(op.data.to)) ?? undefined,
						did: op.data.to,
						date: getTimestamp(tx)
					});
				}
				if (result.size >= 3) {
					for (const data of result.values()) {
						lastPaidCache.contacts.set(data.did, isValidIsoDate(data.date) ? data.date : 'Never');
					}
					return [...result.values()];
				}
			}
		}
		lastChecked = Math.max(store.length - 1, 0);
		const success = await waitForExtend(auth.value.did, 30);
		if (!success) {
			break;
		}
		store = get(magiTxsStore);
	} while (store.length > lastLength);

	for (const tx of store) {
		if (!tx.ops) continue;
		for (const op of tx.ops) {
			if (!op || !op.data.from) continue;
			const username = getUsernameFromDid(op.data.from);
			if (!leaveOut.includes(username) && !result.has(username)) {
				result.set(username, {
					name: (await getDisplayName(op.data.from)) ?? undefined,
					did: op.data.from,
					date: getTimestamp(tx)
				});
			}
			if (result.size >= 3) {
				for (const data of result.values()) {
					lastPaidCache.contacts.set(data.did, data.date);
				}
				return [...result.values()];
			}
		}
	}
	for (const data of result.values()) {
		const lastPaidMoment = moment(data.date);
		lastPaidCache.contacts.set(data.did, lastPaidMoment.toISOString());
	}
	return [...result.values()];
}

export async function getLastPaidNetwork(netVal?: string): Promise<moment.Moment | 'Never'> {
	const auth = get(authStore);
	if (!auth.value?.did || !netVal) return 'Never';
	const cached = lastPaidCache.networks.get(netVal);
	if (cached) {
		if (cached === 'Never') return 'Never';
		return moment(cached);
	}
	let lastChecked = 0;
	let store: TransactionInter[] = get(magiTxsStore);
	let lastLength = 0;

	do {
		lastLength = store.length;
		for (const tx of store.slice(lastChecked)) {
			if (!tx.ops) continue;
			if (netVal.startsWith(tx.type)) {
				const lastPaidMoment = moment(getTimestamp(tx));
				lastPaidCache.networks.set(netVal, lastPaidMoment.toISOString());
				return lastPaidMoment;
			}
		}
		lastChecked = Math.max(store.length - 1, 0);
		const success = await waitForExtend(auth.value.did);
		if (!success) {
			break;
		}
		store = get(magiTxsStore);
	} while (store.length > lastLength);
	lastPaidCache.networks.set(netVal, 'Never');
	return 'Never';
}

export async function getFee(toAmount: string, state: TxStateBase) {
	if (state.from && state.to && state.to.coin.value !== Coin.usd.value) {
		const fee = await getIntermediaryNetwork(state.from, state.to).feeCalculation(
			new CoinAmount(Number(toAmount), state.to.coin),
			state.from.coin
		);
		return fee;
	}
}

type CoinOptList = AssetOption;
export interface CoinOptionParam extends CoinOptList {
	disabled?: boolean;
	disabledMemo?: string;
}
export interface NetworkOptionParam extends Network {
	disabled?: boolean;
	disabledMemo?: string;
}

type Constraints = {
	assetOptions: CoinOptionParam[];
	networkOptions: NetworkOptionParam[];
};

export function optionsEqual(
	a: (CoinOptionParam | NetworkOptionParam)[],
	b: (CoinOptionParam | NetworkOptionParam)[]
): boolean {
	if (a.length !== b.length) return false;

	const getValue = (item: CoinOptionParam | NetworkOptionParam) =>
		'coin' in item ? item.coin.value : item.value;

	return a.every(
		(val, i) =>
			getValue(val) === getValue(b[i]) &&
			val.disabled === b[i].disabled &&
			val.disabledMemo === b[i].disabledMemo
	);
}

function createSet(arr: { value: string; [key: string]: any }[] | undefined) {
	if (!arr) {
		return new Set<string>();
	}
	return new Set(arr.map((item) => item.value));
}

function toNetworkArr(set: Set<string>) {
	return Object.values(Network).filter((net) => set.has(net.value));
}

function combineAssetOptions(
	all: Set<string>,
	from: Set<string>,
	to?: Set<string>,
	toNetwork?: Network,
	fromNetwork?: Network
): CoinOptionParam[] {
	const allObjs = swapOptions.from;
	const available = to ? from.intersection(to) : from;
	const notInFrom = all.difference(from);
	const notInTo = to ? all.difference(to).difference(notInFrom) : new Set<string>();
	const result: CoinOptionParam[] = Array.from(available)
		.map((val) => allObjs.find((coinOpt) => coinOpt.coin.value === val))
		.filter((item): item is CoinOptionParam => item !== undefined);
	for (const val of notInFrom) {
		const netObj = allObjs.find((coinOpt) => coinOpt.coin.value === val);
		if (netObj) {
			result.push({
				...netObj,
				disabled: true,
				disabledMemo: `Not available on ${fromNetwork ? 'network: ' + fromNetwork.label : 'potential source networks'}`
			});
		}
	}
	for (const val of notInTo) {
		const netObj = allObjs.find((coinOpt) => coinOpt.coin.value === val);
		if (netObj) {
			result.push({
				...netObj,
				disabled: true,
				disabledMemo: `Not available on recipient\'s network${toNetwork ? ': ' + toNetwork.label : ''}`
			});
		}
	}
	return result;
}

function combineNetworkOptions(
	all: Set<string>,
	from: Set<string>,
	did: string
): NetworkOptionParam[] {
	const allObjs = Object.values(Network);
	const notInFrom = all.difference(from);
	const result: NetworkOptionParam[] = Array.from(from)
		.map((val) => allObjs.find((net) => net.value === val))
		.filter((item): item is NetworkOptionParam => item !== undefined);
	for (const val of notInFrom) {
		const netObj = allObjs.find((net) => net.value === val);
		if (netObj) {
			result.push({
				...netObj,
				feeCalculation: undefined,
				disabled: true,
				disabledMemo: `Not available for ${did.startsWith('did:pkh:eip155:1:') ? 'EVM accounts' : 'your account type'}`
			});
		}
	}

	return result;
}

export function solveNetworkConstraints(
	rail: Network | undefined,
	fromCoin: AssetOption | undefined,
	toNetwork: Network | undefined,
	did: string | undefined,
	fromNetwork?: Network,
	allAssets: boolean = false
): Constraints {
	if (!did)
		return {
			assetOptions: [],
			networkOptions: []
		};
	const inUseNetworks = [Network.magi, Network.hiveMainnet, Network.lightning];
	const allAssetsSet = createSet(swapOptions.from.map((item) => item.coin));

	const networksGivenRail = createSet(rail ? getRailNetworks(rail) : undefined);
	const networksGivenBoth = createSet(getDidNetworks(did)).intersection(networksGivenRail);
	const networkOptions = combineNetworkOptions(networksGivenRail, networksGivenRail, did);

	const assetsGivenRail = (() => {
		const result = new Set<string>();
		for (const net of rail ? getRailNetworks(rail) : inUseNetworks) {
			const coins = networkMap.get(net.value);
			if (coins) {
				for (const coin of coins) {
					result.add(coin.value);
				}
			}
		}
		return result;
	})();
	const fromNetworkOptions: Network[] = fromNetwork ? [fromNetwork] : networkOptions;
	const assetsGivenFromNetworks = (() => {
		const result = new Set<string>();
		for (const net of fromNetworkOptions) {
			const coins = networkMap.get(net.value);
			if (coins) {
				for (const coin of coins) {
					result.add(coin.value);
				}
			}
		}
		return result;
	})();
	// keeps only coins that are also in the toNetwork
	const assetsGivenToNetwork = (() => {
		if (!toNetwork) return new Set<string>();
		const coinOpts = networkMap.get(toNetwork.value);
		if (!coinOpts) return new Set<string>();
		return createSet(coinOpts);
	})();

	let coinNetworkOptions: Set<string> = rail
		? createSet(getRailNetworks(rail))
		: createSet(Object.values(Network));
	if (fromCoin) {
		const coinNetworks = createSet(fromCoin.networks);
		coinNetworkOptions = coinNetworkOptions.intersection(coinNetworks);
	}

	return {
		assetOptions: combineAssetOptions(
			allAssets ? allAssetsSet : assetsGivenRail,
			assetsGivenFromNetworks,
			rail?.value === Network.lightning.value ? undefined : assetsGivenToNetwork,
			toNetwork,
			fromNetwork
		),
		networkOptions: networkOptions
	};
}

export function solveToNetworks(state: TxStateBase): Network[] {
	const recipientNetworks: Network[] | undefined = state.toUsername
		? getRecipientNetworks(getDidFromUsername(state.toUsername)).filter((net) => !net.disabled)
		: undefined;
	// An asset outside the static catalog is a custom token, and a custom token
	// exists on Magi only (`resolveSendAssets` says the same). Without this the
	// networks fell through to the RECIPIENT's list, so the route dropdown
	// offered "Hive Mainnet" for a token that cannot leave Magi.
	// ETH and USDC leave Magi for Ethereum through the EVM bridge (unmapETH /
	// unmapERC20, the Withdraw page's call, which `send()` also builds for a
	// transfer). The swap catalog lists them on Magi only, as it lists what the
	// swap card trades, so a transfer adds Ethereum here.
	const coinNetworks = state.from
		? state.from.coin.value === Coin.unk.value
			? undefined
			: isEvmBridgeCoin(state.from.coin)
				? [Network.magi, Network.ethMainnet]
				: (getFromOption(state.from.coin.value)?.networks ?? [Network.magi])
		: undefined;
	const intersection =
		recipientNetworks && coinNetworks
			? coinNetworks.filter((net) =>
					recipientNetworks.map((rnet) => rnet.value).includes(net.value)
				)
			: (recipientNetworks ?? coinNetworks ?? []);
	if (getUsernameFromAuth(getAuth()()) === state.toUsername) {
		return intersection.filter((net) => net.value !== state.from?.network.value);
	} else {
		return intersection;
	}
}

/**
 * Resolve the from/to catalog entries for a send, custom tokens included.
 *
 * The static swap catalog holds HIVE/HBD/sHBD/BTC only. `send()` used to read
 * it with non-null assertions — `getToOption(v)!` — so a custom token silently
 * became `undefined`, the compiler was told otherwise, and the first
 * `toCoin.coin` downstream threw "can't access property 'coin'". Custom tokens
 * exist on Magi only, hence the single-network list.
 *
 * Exported so the resolution can be tested without standing up a broadcast.
 */
export function resolveSendAssets(
	fromValue: string,
	toValue: string,
	customTokens: CustomToken[]
): { from?: AssetOption; to?: AssetOption } {
	const custom: AssetOption[] = customTokens.map((t) => ({
		coin: customTokenCoin(t),
		networks: [Network.magi]
	}));
	const findCustom = (v: string) => custom.find((o) => o.coin.value === v);
	return {
		from: getFromOption(fromValue) ?? findCustom(fromValue),
		to: getToOption(toValue) ?? findCustom(toValue)
	};
}

/**
 * What the swap page says when send() cannot build the swap it was asked for.
 *
 * A swap request builds a swap or nothing. The token list send() reads at this
 * moment withholds a custom token whose router read failed (customTokens.ts
 * markRouterRegistered), and the pair then no longer read as a swap: send()
 * went on to build a plain deposit or transfer of the OUTPUT amount instead,
 * while Review showed the swap (1 HBD to 3SP asked the wallet for a deposit of
 * "7525 HIVE"; 3SP to STARPRO for a transfer of the STARPRO amount to oneself).
 * The same fall-through signed a plain transfer twice before: H1 (HIVE on the
 * Bitcoin network) and HIVE to HBD on the Hive rail (getNetwork.ts throughHive).
 * The list is read again on the next try, so trying again is the remedy.
 */
export function swapNotBuiltMessage(from: Coin, to: Coin): string {
	return `Could not confirm the ${from.label} to ${to.label} swap just now, so nothing was sent. Try again.`;
}

export async function send(
	details: TxState,
	auth: Auth,
	intermediary: IntermediaryNetwork,
	setStatus: (status: string, isError?: boolean, action?: StatusAction) => void,
	signal?: AbortSignal | undefined
): Promise<Error | { id: string }> {
	// console.log('start of send() function, details:', details);
	// Of this press: the pools move the minimum, and the field stays open, during the waits below.
	const pressMin = details instanceof SwapTxState ? details.minAmountOut : undefined;
	const pressMaxFee = details instanceof SwapTxState ? details.payoutFeeLimit?.maxFee : undefined;
	const pressFrom = details.fromAmount;
	const pressTo = details.toAmount;
	// Custom tokens are discovered, not listed in the static catalog, so fetch
	// them at most once per send and only when something actually needs them.
	let customTokensCache: CustomToken[] | null = null;
	/** Routable tokens — the set a SWAP may use. A swap goes through the DEX
	 *  router, which aborts on an asset or pool it has no registration for. */
	const getSwapTokens = async () => (customTokensCache ??= await fetchCustomTokens());
	let transferTokensCache: CustomToken[] | null = null;
	/** Every token a TRANSFER may move. Wider: a send is a call on the token's
	 *  own contract, so it needs no pool and no router registration. */
	const getTransferTokens = async () => (transferTokensCache ??= await fetchTransferableTokens());

	// `fromCoin`/`toCoin` are AssetOption (catalog entries with networks list)
	// — needed downstream for `.networks` lookups. The coin and network
	// themselves come from `details.from`/`details.to`.
	//
	// These used to be `getFromOption(...)!` / `getToOption(...)!`. Those read
	// the STATIC swap catalog, which holds only HIVE/HBD/sHBD/BTC — so a custom
	// token resolved to undefined, the non-null assertion hid it from the
	// compiler, and the first `toCoin.coin` downstream threw
	// "can't access property 'coin'". A custom token exists on Magi only.
	let fromCoin = getFromOption(details.from!.coin.value);
	let toCoin = getToOption(details.to!.coin.value);
	if (!fromCoin || !toCoin) {
		// Only pay for token discovery when the static catalog actually misses.
		// The transferable list, not the routable one: a send of a pool-less
		// token must still resolve its asset, or it is rejected here as "isn't
		// a swappable asset on this network" before it ever reaches the
		// transfer branch below.
		({ from: fromCoin, to: toCoin } = resolveSendAssets(
			details.from!.coin.value,
			details.to!.coin.value,
			await getTransferTokens()
		));
	}
	if (!fromCoin || !toCoin) {
		const missing = !fromCoin ? details.from!.coin : details.to!.coin;
		const msg = `${missing.label} can't be used here - it isn't a swappable asset on this network.`;
		setStatus(msg, true);
		return new Error(msg);
	}
	const fromNetwork = details.from!.network;
	const toNetwork = details.to!.network;
	let toUsername = details.toUsername;
	// The token list was read again just now: amounts were typed for the page's decimals.
	if (fromCoin.coin.decimalPlaces !== details.from!.coin.decimalPlaces) {
		const msg = `${fromCoin.coin.label} was read with other decimals than this page shows, so nothing was sent. Reload the page and try again.`;
		setStatus(msg, true);
		return new Error(msg);
	}
	if (/^0x/i.test(toUsername ?? '') && !isEthAddress(toUsername)) {
		setStatus(ETH_ADDRESS_WRONG, true);
		return new Error(ETH_ADDRESS_WRONG);
	}
	// A display name typed instead of picked would be paid as hive:<that name>.
	if (toUsername && /^(hive:|did:pkh:eip155:|$)/.test(getDidFromUsername(toUsername))) {
		const name = magiRecipient(toUsername, isVscTestnet());
		if (!name.ok) {
			setStatus(name.error, true);
			return new Error(name.error);
		}
		// Paid is the account that was checked, not the text ("@bob", "bob ").
		if (!/^0x/i.test(toUsername)) toUsername = name.did.replace(/^hive:/, '');
		// Nobody owns a name Hive has no account for; the swap page asks this itself.
		if (name.did.startsWith('hive:') && !(details instanceof SwapTxState)) {
			const { hiveAccountExists, isOwnHiveAccount } =
				await import('$lib/magiTransactions/bitcoin/swapDeposit');
			// No answer in 3 s: as before. A payment does not wait for a slow Hive node.
			const inTime = new Promise<boolean>((r) => setTimeout(r, 3000, true));
			if (
				!isOwnHiveAccount(name.did, auth.value?.did) &&
				!(await Promise.race([hiveAccountExists(name.did), inTime]).catch(() => true))
			) {
				const msg = `There is no Hive account ${toUsername}, so nothing was sent.`;
				setStatus(msg, true);
				return new Error(msg);
			}
			if (signal?.aborted) return new Error('Transaction canceled by the user.');
		}
	}
	// Resolve send amount — toAmount may lag on deposit/withdraw due to effect timing,
	// fall back to fromAmount which is always set by the stage components.
	const raw = pressTo;
	const amount = raw && raw !== '0' ? raw : pressFrom && pressFrom !== '0' ? pressFrom : raw;
	// Refuse any BTC-mainnet settlement/withdrawal whose recipient is an address
	// the app generated for this user (their own deposit address). Such a
	// destination is bridge-controlled, so the funds would return to the vault
	// and strand. Authoritative guard is in the btc-mapping contract; this fails
	// the swap up front for a clear UX. (No-op when the deposit address can't be
	// derived, so legitimate withdrawals are never blocked.)
	if (toNetwork.value === Network.btcMainnet.value && auth.value?.did) {
		try {
			await assertBtcRecipientAllowed(toUsername, auth.value.did);
		} catch (e) {
			const msg = e instanceof Error ? e.message : 'Invalid Bitcoin destination address.';
			setStatus(msg, true);
			return new Error(msg);
		}
	}
	if (intermediary == Network.magi) {
		// console.log('intermediary network is Magi');
		if (auth.value?.provider == 'reown') {
			// HIVE/HBD paid from Hive needs a Hive signature (the gateway deposit).
			// Since HIVE -> HBD on Hive rails through Magi, a wallet login would reach
			// getEVMOpType below with a Hive source and sign an op that moves nothing
			// from Hive; the swap page does not offer that source to wallet logins.
			if (details instanceof SwapTxState && fromNetwork.value === Network.hiveMainnet.value) {
				const asset =
					details.from?.coin.value === Coin.hbd.value ? getHbdAssetName() : getHiveAssetName();
				const msg = `Connect a Hive wallet to swap ${asset}.`;
				setStatus(msg, true);
				return new Error(msg);
			}
			const isBtcWallet = auth.value.did.startsWith('did:pkh:bip122:');
			const client = createClient(auth.value.did);

			// console.log('created reown client:', client);

			// A swap from the account's Magi balance goes through the DEX router,
			// as on the QuickSwap card. getEVMOpType below only moves an asset: it
			// signed a transfer, withdraw or unmap of the OUTPUT, so no swap ran and
			// whatever the account held of the output went out instead.
			let txOps: Transaction[];
			let walletSwap: ReturnType<typeof walletSwapFromMagi> = null;
			if (fromNetwork.value === Network.magi.value && fromCoin.coin.value !== toCoin.coin.value) {
				const customTokens = await getSwapTokens();
				walletSwap = walletSwapFromMagi({
					caller: auth.value.did,
					fromCoin: fromCoin.coin,
					toCoin: toCoin.coin,
					fromNetwork: fromNetwork.value,
					toNetwork: toNetwork.value,
					fromAmount: pressFrom ?? '',
					toUsername,
					minAmountOut: pressMin,
					payoutMaxFee: pressMaxFee,
					swapCoins: [...nativeSwapCoins(), ...customTokens.map((t) => t.symbol)],
					customTokenContractId: customTokens.find((t) => t.symbol === fromCoin.coin.value)
						?.contractId
				});
			}
			if (walletSwap && 'error' in walletSwap) {
				setStatus(walletSwap.error, true);
				return new Error(walletSwap.error);
			}
			// No swap was built (the coins match, or the input is not on Magi):
			// getEVMOpType below would move the output asset instead.
			if (details instanceof SwapTxState && !walletSwap) {
				const msg = swapNotBuiltMessage(fromCoin.coin, toCoin.coin);
				setStatus(msg, true);
				return new Error(msg);
			}
			if (walletSwap) {
				// Same overcharge guard as the Hive wallet path.
				if (details instanceof SwapTxState && swapFeeExceedsGuard(details.swapFeeBps)) {
					const msg = swapFeeGuardMessage(details.swapFeeBps);
					setStatus(msg, true);
					return new Error(msg);
				}
				setStatus('Estimating network resources…');
				const prepared = await prepareWalletRouterSwap(
					walletSwap,
					get(accountBalance).bal?.resource_credits
				);
				if (!prepared.ok) {
					setStatus(prepared.error, true);
					return new Error(prepared.error);
				}
				txOps = prepared.ops;
			} else {
				if (!isNativeAsset(toCoin.coin.value) && toCoin.coin.value !== Coin.shbd.value) {
					const msg = `${toCoin.coin.label} can be sent with a Hive login only. Nothing was sent.`;
					setStatus(msg, true);
					return new Error(msg);
				}
				const evmToDid =
					toNetwork.value === Network.btcMainnet.value ||
					toNetwork.value === Network.ethMainnet.value
						? toUsername
						: getDidFromUsername(toUsername);
				const sendOp = getEVMOpType(
					fromNetwork,
					toNetwork,
					auth.value.did,
					evmToDid,
					new CoinAmount(amount, toCoin.coin),
					details instanceof WithdrawTxState || details instanceof TransferTxState
						? details.deductFee
						: undefined,
					details instanceof WithdrawTxState || details instanceof TransferTxState
						? toNetwork.value === Network.btcMainnet.value
							? { maxFee: details.maxFee?.toString() }
							: details.evmWithdrawFee
						: undefined
				);
				if (
					details instanceof TransferTxState &&
					details.memo &&
					(sendOp.op === 'transfer' || sendOp.op === 'withdraw')
				)
					// as the Hive path: msg= is read by our history, a withdrawal lands on Hive as typed
					sendOp.payload.memo =
						sendOp.op === 'withdraw'
							? details.memo
							: new URLSearchParams({ msg: details.memo }).toString();

				// A BTC withdrawal's cost grows with the vault coins it spends: size its
				// rc_limit from a dry run, as the Hive path does. If the node cannot answer,
				// the fixed limit stands.
				if (
					sendOp.op === 'call' &&
					['unmap', 'unmapETH', 'unmapERC20'].includes(sendOp.payload.action)
				) {
					setStatus('Estimating network resources…');
					const estimate = await estimateCallRc({
						callerDid: auth.value.did,
						contractId: sendOp.payload.contract_id,
						action: sendOp.payload.action,
						payload: sendOp.payload.payload
					});
					if (estimate.ok) {
						sendOp.payload.rc_limit = estimate.rcLimit;
					} else if (estimate.reason === 'insufficient-rc') {
						const msg = rcShortfallMessage(estimate, 'withdrawal');
						setStatus(msg, true, swapToHbdAction(fromCoin.coin.value));
						return new Error(msg);
					} else if (estimate.reason === 'call-fails') {
						const msg = `This withdrawal would fail on chain: ${estimate.error}`;
						setStatus(msg, true);
						return new Error(msg);
					}
				}
				txOps = [sendOp];
			}

			setStatus(
				isBtcWallet ? 'Waiting for Bitcoin wallet approval…' : 'Preparing transaction for signing…'
			);

			if (!isBtcWallet && !wagmiConfig) {
				throw new Error('EVM wallet not initialised - click Connect Wallet first');
			}
			const id = await (
				isBtcWallet
					? signAndBrodcastTransaction(txOps, btcSigner, client, signal)
					: signAndBrodcastTransaction(txOps, wagmiSigner, client, signal, wagmiConfig!)
			)
				.then((result) => {
					setStatus(`Transaction submitted successfully!`);
					// TODO: add back once backend fixed
					// addLocalTransaction({
					// 	ops: [
					// 		{
					// 			data: {
					// 				...sendOp.payload,
					// 				type: sendOp.op
					// 			},
					// 			type: sendOp.op,
					// 			index: 0
					// 		}
					// 	],
					// 	timestamp: new Date(),
					// 	id: result.id,
					// 	type: 'vsc'
					// });
					return { id: result.id };
				})
				.catch((error) => {
					if (error instanceof Error) {
						if (error.message.includes('wallet')) {
							setStatus('Please connect your wallet and try again.', true);
						} else if (error.message.includes('422')) {
							setStatus('Transaction format error. Please check your inputs and try again.', true);
						} else if (error.message.includes('network') || error.message.includes('Network')) {
							setStatus('Network error. Please check your connection and try again.', true);
						} else if (error.message.includes('not enough RCS')) {
							// RC on Magi is the HBD held there, so there are two ways
							// out, not one: deposit HBD, or swap something already on
							// Magi into it — which the button beside this does.
							setStatus(
								'Not enough Resource Credits. Deposit or swap into HBD and try again.',
								true,
								swapToHbdAction(fromCoin.coin.value)
							);
						} else {
							setStatus(error.message, true);
						}
						return error;
					}
					setStatus('Transaction failed.', true);
					return new Error('Transaction failed.');
				});
			return id;
		}
		if (!auth.value?.aioha) {
			return new Error("VSC Transactions via an EVM wallet aren't supported yet.");
		}
		// Custom tokens are swappable wherever they have a pool, so the set is
		// resolved at broadcast time rather than hardcoded. Discovery is cached
		// and falls back to [] on failure, which just leaves the native three.
		const swapTokens = await getSwapTokens();
		// `swapToken` gates the DEX path; `customToken` gates the plain send.
		// They are deliberately different sets — a token with no pool can be
		// sent but not swapped — and conflating them meant either that an
		// unswappable token was routed into a swap the router aborts, or that a
		// sendable one was refused outright.
		const swapToken = swapTokens.find((t) => t.symbol === fromCoin.coin.value);
		const customToken = (await getTransferTokens()).find((t) => t.symbol === fromCoin.coin.value);
		const swapCoins = [...nativeSwapCoins(), ...swapTokens.map((t) => t.symbol)];
		const fromIsNativeHive =
			fromCoin.coin.value === Coin.hive.value || fromCoin.coin.value === Coin.hbd.value;
		const fromOnMagi = fromNetwork.value === Network.magi.value;
		const fromOnHiveL1 = fromNetwork.value === Network.hiveMainnet.value;
		const toOnMagi = toNetwork.value === Network.magi.value;
		const toOnHiveL1 = toNetwork.value === Network.hiveMainnet.value;
		const toOnBtcL1 = toNetwork.value === Network.btcMainnet.value;
		// ETH/USDC paid out on Ethereum: the router withdraws the output through
		// the EVM bridge (dex-router settleToEVM, destination_chain ETH).
		const toOnEthL1 = toNetwork.value === Network.ethMainnet.value && isEvmBridgeCoin(toCoin.coin);
		const differentCoins = fromCoin.coin.value !== toCoin.coin.value;
		const bothSwapCoins =
			swapCoins.includes(fromCoin.coin.value) && swapCoins.includes(toCoin.coin.value);

		// Pure Magi-internal swap: both sides on Magi, different coins.
		const isInternalSwap = fromOnMagi && toOnMagi && differentCoins && bothSwapCoins;
		// L1→Magi swap: deposit then swap, output stays in Magi.
		const isL1ToMagiSwap =
			fromOnHiveL1 && toOnMagi && differentCoins && fromIsNativeHive && bothSwapCoins;
		// Swap with external settlement: output settles on mainnet
		// (Hive L1, BTC L1 or Ethereum) via the router's `destination_chain`.
		// Source can be Magi or Hive L1 — if it's Hive L1, we also
		// need the deposit op. Coins may match when only the network
		// differs (e.g. HBD Magi → HBD Hive L1 isn't a swap, that's a
		// withdrawal — so exclude that case).
		const isSwapWithExternalSettlement =
			(toOnHiveL1 || toOnBtcL1 || toOnEthL1) &&
			bothSwapCoins &&
			differentCoins &&
			(fromOnMagi || (fromOnHiveL1 && fromIsNativeHive));
		const isSwap = isInternalSwap || isL1ToMagiSwap || isSwapWithExternalSettlement;
		const needsDeposit = isL1ToMagiSwap || (isSwapWithExternalSettlement && fromOnHiveL1);
		// Every branch below that is not the swap moves the OUTPUT asset.
		if (details instanceof SwapTxState && !isSwap) {
			const msg = swapNotBuiltMessage(fromCoin.coin, toCoin.coin);
			setStatus(msg, true);
			return new Error(msg);
		}

		let sendOp: Operation;
		// Extra op prepended for the L1→Magi case (the deposit).
		const extraOps: Operation[] = [];
		let opType: string | undefined;

		if (isSwap) {
			// Safety guard (2026-06-18): block swaps the contract would overcharge
			// via the pendulum CLP fee (scales ~2× with price impact). Hard stop
			// before broadcast for the send()-based flow (QuickSwap has its own
			// guard in confirmSwap() — it broadcasts directly, not through here).
			// Return an Error (the established pattern) rather than throwing, so
			// the caller's `.then` runs and the message surfaces. Remove once the
			// contract fee is fixed.
			if (details instanceof SwapTxState && swapFeeExceedsGuard(details.swapFeeBps)) {
				const msg = swapFeeGuardMessage(details.swapFeeBps);
				setStatus(msg, true);
				return new Error(msg);
			}
			setStatus('Waiting for Hive wallet approval…');
			// For swap, amount_in must be the from-asset amount (asset_in), e.g. 5 TBD => 5000
			const fromAmountStr = pressFrom && pressFrom !== '0' ? pressFrom : amount;
			const minOut = pressMin ? Number(pressMin) : undefined;
			if (!hasQuoteMinimum(minOut)) {
				setStatus(SWAP_NEEDS_QUOTE_MESSAGE, true);
				return new Error(SWAP_NEEDS_QUOTE_MESSAGE);
			}
			const fromCa = new CoinAmount(fromAmountStr, fromCoin.coin);
			if (fromCoin.coin.value === Coin.btc.value) {
				extraOps.push(getBtcApproveOp(auth.value.username!, fromCa as CoinAmount<typeof Coin.btc>));
			} else if (isEvmBridgeCoin(fromCoin.coin)) {
				// ETH/USDC: same as BTC, but on the EVM bridge, naming the asset.
				extraOps.push(getEvmAssetApproveOp(auth.value.username!, fromCa));
			} else if (swapToken) {
				// Same shape as BTC: the router pulls the funds with
				// `transferFrom`, so it needs an allowance on the token's own
				// contract. Without this the swap aborts on the pull.
				extraOps.push(getTokenApproveOp(auth.value.username!, swapToken.contractId, fromCa.amount));
			} else if (needsDeposit) {
				// Prepend the L1→Magi deposit so the router's HiveDraw
				// has Magi-ledger funds to pull from. Deposit amount
				// matches the swap input amount.
				extraOps.push(
					getHiveDepositOp(
						auth.value.username!,
						`hive:${auth.value.username!}`,
						fromCa as CoinAmount<typeof Coin.hive | typeof Coin.hbd>
					)
				);
			}
			// Pick destination_chain and recipient for the router
			// instruction. Internal swap keeps funds on Magi (no
			// destination_chain). External settlement needs both.
			let destinationChain: string | undefined;
			let destinationRecipient: string | undefined;
			if (isSwapWithExternalSettlement) {
				destinationChain = toOnBtcL1 ? 'BTC' : toOnEthL1 ? 'ETH' : 'HIVE';
				const raw = (toUsername ?? '').trim();
				destinationRecipient =
					toOnHiveL1 && !raw.startsWith('hive:') ? `hive:${raw.replace(/^@/, '')}` : raw;
				if (!destinationRecipient) {
					throw new Error('Missing recipient address for mainnet settlement');
				}
			} else {
				// A swap kept on Magi pays `toUsername` as well. It used to pay the
				// caller whatever was typed, so "Send to address" with Magi did what
				// "Keep on Magi" does while Review printed the typed address (M1,
				// 11-17 review; facelift 7d42ac8). The swap card resets toUsername
				// to the signed-in account unless an address is chosen, so the
				// default still pays the caller.
				// Strict (magiRecipient): a wrong 0x checksum, "@bob" or an
				// unknown string is refused here, never re-checksummed into an
				// address nobody owns nor silently paid to the caller.
				const raw = (toUsername ?? '').trim();
				if (raw) {
					const r = magiRecipient(raw, isVscTestnet());
					if (!r.ok) {
						setStatus(r.error, true);
						return new Error(r.error);
					}
					// The signed-in account itself ("Keep on Magi" sets it): the
					// router pays the caller, exactly as before.
					if (sameMagiAccount(r.did, auth.value.did)) {
						destinationRecipient = undefined;
					} else {
						// Last gate before signing, for every card that reaches
						// `send()`: an Ethereum or Bitcoin address with the output
						// settling on Magi is refused here too, not only in the
						// swap card's field. A bare `0x…` became a Magi DID and the
						// payload went out with no `destination_chain`, so the ETH
						// was credited on Magi and — under the bridge's minimum
						// withdrawal — could not be taken out (2026-12-05).
						const mismatch = magiSettlementMismatch({
							toCoin: toCoin.coin.value,
							recipient: raw,
							ownDid: auth.value.did,
							btcTestnet: isVscTestnet()
						});
						if (mismatch) {
							setStatus(mismatch, true);
							return new Error(mismatch);
						}
						destinationRecipient = r.did;
					}
				}
			}
			// A BTC payout costs ~12,000 RC since the 0.12 BTC contract, over the
			// fixed 10,000 every such swap failed with ("cost limit exceeded"):
			// give it the RC the account has, or say why it cannot pay.
			let payoutRcLimit: number | undefined;
			/** Set for an HBD input drawn from the Magi balance (see below). */
			let hbdRcLimit: number | undefined;
			let payoutGasLimit: number | null = null;
			if (destinationChain === 'BTC') {
				setStatus('Estimating network resources…');
				const hbdFromMagi =
					fromCoin.coin.value === Coin.hbd.value && !needsDeposit ? fromCa.amount : 0;
				const sizing = await sizeBtcPayoutSwap(
					auth.value.did,
					hbdFromMagi,
					get(accountBalance).bal.resource_credits,
					isEvmBridgeCoin(fromCoin.coin),
					needsDeposit ? HIVE_RETURN_PAYOUT_EXTRA_RC : 0
				);
				if (!sizing.ok) {
					const msg = btcPayoutShortfallMessage(sizing);
					setStatus(msg, true);
					return new Error(msg);
				}
				payoutRcLimit = sizing.rcLimit;
				setStatus('Waiting for Hive wallet approval…');
			} else if (destinationChain === 'ETH') {
				// Same for a payout on Ethereum (the EVM bridge's withdrawal runs in
				// the same call): refused before signing when the RC is short.
				setStatus('Estimating network resources…');
				const hbdFromMagi =
					fromCoin.coin.value === Coin.hbd.value && !needsDeposit ? fromCa.amount : 0;
				const sizing = await sizeEvmPayoutSwap(
					auth.value.did,
					hbdFromMagi,
					get(accountBalance).bal.resource_credits,
					needsDeposit ? HIVE_RETURN_PAYOUT_EXTRA_RC : 0
				);
				if (!sizing.ok) {
					const msg = evmPayoutShortfallMessage(sizing);
					setStatus(msg, true);
					return new Error(msg);
				}
				payoutRcLimit = sizing.rcLimit;
				if (toCoin.coin.value === Coin.eth.value && destinationRecipient) {
					payoutGasLimit = await ethPayoutGasLimit(
						auth.value.did,
						destinationRecipient,
						BigInt(pressMin || '1')
					);
				}
				setStatus('Waiting for Hive wallet approval…');
			} else if (needsDeposit) {
				// Paid from the Hive wallet: refused here, before anything leaves
				// it, when the RC cannot carry the swap (a failure the router
				// cannot send back would leave the deposit on Magi).
				const short = await hivePaidSwapRcShortfall(
					auth.value.did,
					fromCoin.coin,
					toCoin.coin,
					destinationChain
				);
				if (short) {
					const msg = rcShortfallMessage(
						{ ok: false, reason: 'insufficient-rc', ...short },
						'swap'
					);
					setStatus(msg, true, swapToHbdAction(fromCoin.coin.value));
					return new Error(msg);
				}
			} else if (fromCoin.coin.value === Coin.hbd.value) {
				// HBD drawn from the Magi balance, settling on Magi or Hive: the
				// last route whose `rc_limit` was a fixed constant. The input rides
				// in on a `transfer.allow` intent, and before that pull the node
				// reserves `rc_limit` minus the unfrozen free RC allowance out of
				// the caller's HBD — so the route's cap made a swap near the top of
				// the balance fail `insufficient balance` with the HBD plainly in
				// the ledger, the same failure a pool deposit had (mainnet tx
				// e8f8b33b). The BTC and Ethereum payouts above were already sized;
				// this is their sibling.
				setStatus('Estimating network resources…');
				const cap = hiveSwapRcLimit(
					fromCoin.coin,
					toCoin.coin,
					destinationChain,
					undefined,
					needsDeposit
				);
				// What the route costs at least: more into a custom token's pool.
				const minRc = isNativeAsset(toCoin.coin.value) ? SWAP_HBD_MIN_RC : SWAP_HBD_CUSTOM_MIN_RC;
				const sizing = await sizeHbdSwap(auth.value.did, fromCa.amount, cap, minRc);
				// `undefined` is the node declining to answer, not a refusal: go
				// with the route's own limit rather than block a swap that may be
				// perfectly affordable.
				if (sizing && !sizing.ok) {
					const rc = get(accountBalance).bal;
					const maxHbd = maxHbdForSwap(
						Number(rc.resource_credits ?? 0),
						Number(rc.hbd ?? 0),
						minRc
					);
					// Quote the cap in HBD when there IS an amount that would go
					// through; fall back to the RC wording when even the floor is
					// unaffordable, since then no smaller swap helps either.
					const msg =
						maxHbd > 0 && maxHbd < fromCa.amount
							? swapHbdCapMessage(maxHbd, minRc)
							: rcShortfallMessage(sizing, 'swap');
					setStatus(msg, true);
					return new Error(msg);
				}
				if (sizing?.ok) hbdRcLimit = sizing.rcLimit;
			}
			sendOp = await getHiveSwapOp(
				auth.value.username!,
				fromCa,
				fromCoin.coin,
				toCoin.coin,
				// The exact integer string, not the Number used for the check above.
				pressMin ?? minOut,
				destinationChain,
				destinationRecipient,
				payoutRcLimit,
				// Paid from the Hive wallet (deposited in this transaction): a swap
				// that fails goes back there. One paid from the Magi balance may
				// come back to the Magi balance.
				needsDeposit,
				payoutGasLimit,
				hbdRcLimit,
				pressMaxFee
			);
			opType = 'swap';
		} else if (
			toCoin.coin.value === Coin.btc.value &&
			toNetwork.value === Network.btcMainnet.value
		) {
			// BTC unmap — pass deduct_fee and max_fee from txState.
			// Both Withdraw and Transfer flows can target BTC mainnet, so we
			// read the network-fee fields off either flow's subclass.
			opType = 'withdrawal';
			const carriesFeeFields =
				details instanceof WithdrawTxState || details instanceof TransferTxState;
			const deductFee = carriesFeeFields ? details.deductFee : false;
			const maxFee = carriesFeeFields ? details.maxFee : undefined;
			const { getBitcoinUnmapOp: getUnmapOp, getBitcoinUnmapPayload } =
				await import('$lib/magiTransactions/hive/vscOperations/bitcoin');
			const unmapAmount = new CoinAmount(amount, toCoin.coin);
			// Size rc_limit from a dry run: the cost grows with how many vault
			// UTXOs the unmap has to chain, and a call that runs out of RC
			// fails on chain after the user has signed it.
			setStatus('Estimating network resources…');
			const estimate = await estimateCallRc({
				callerDid: auth.value.did,
				contractId: BTC_MAPPING_CONTRACT_ID,
				action: 'unmap',
				payload: JSON.stringify(
					getBitcoinUnmapPayload(toUsername, unmapAmount, deductFee || undefined, maxFee)
				)
			});
			let rcLimit: number;
			if (estimate.ok) {
				rcLimit = estimate.rcLimit;
			} else if (estimate.reason === 'insufficient-rc') {
				const msg = rcShortfallMessage(estimate, 'withdrawal');
				setStatus(msg, true, swapToHbdAction(fromCoin.coin.value));
				return new Error(msg);
			} else if (estimate.reason === 'call-fails') {
				const msg = `This withdrawal would fail on chain: ${estimate.error}`;
				setStatus(msg, true);
				return new Error(msg);
			} else {
				// No dry run available (node error). Fall back to every RC the
				// account has: the node only charges what the call uses, and an
				// unmap draws no HBD intent, so a high cap costs nothing extra.
				console.warn('unmap RC estimate unavailable, using full RC balance', estimate.error);
				rcLimit = Math.max(
					1,
					Math.min(get(accountBalance).bal.resource_credits || MAX_RC_LIMIT, MAX_RC_LIMIT)
				);
			}
			setStatus('Waiting for Hive wallet approval…');
			sendOp = getUnmapOp(
				auth.value.username!,
				auth.value.did,
				toUsername,
				unmapAmount,
				rcLimit,
				deductFee || undefined,
				maxFee
			);
		} else if (isEvmBridgeCoin(toCoin.coin) && toNetwork.value === Network.ethMainnet.value) {
			// ETH/USDC withdrawal to Ethereum: the BTC unmap branch above, on the EVM bridge.
			opType = 'withdrawal';
			const carriesFeeFields =
				details instanceof WithdrawTxState || details instanceof TransferTxState;
			const deductFee = carriesFeeFields ? details.deductFee : false;
			const limits = carriesFeeFields ? details.evmWithdrawFee : undefined;
			const { getEvmUnmapCall, getEvmUnmapOp } =
				await import('$lib/magiTransactions/hive/vscOperations/evm');
			const unmapAmount = new CoinAmount(amount, toCoin.coin);
			// The bridge pays a bare 0x address. A transfer can name the receiver
			// by its DID (a contact), so it is cut down here as the EVM wallet
			// path does (getEVMOpType).
			const ethTo = toUsername.startsWith('did:') ? toUsername.split(':').at(-1)! : toUsername;
			const call = getEvmUnmapCall(ethTo, unmapAmount, deductFee || undefined, limits);
			setStatus('Estimating network resources…');
			const estimate = await estimateCallRc({
				callerDid: auth.value.did,
				contractId: EVM_BRIDGE_CONTRACT_ID,
				action: call.action,
				payload: JSON.stringify(call.payload)
			});
			let rcLimit: number;
			if (estimate.ok) {
				rcLimit = estimate.rcLimit;
			} else if (estimate.reason === 'insufficient-rc') {
				const msg = rcShortfallMessage(estimate, 'withdrawal');
				setStatus(msg, true, swapToHbdAction(fromCoin.coin.value));
				return new Error(msg);
			} else if (estimate.reason === 'call-fails') {
				const msg = `This withdrawal would fail on chain: ${estimate.error}`;
				setStatus(msg, true);
				return new Error(msg);
			} else {
				console.warn('withdrawal RC estimate unavailable, using full RC balance', estimate.error);
				rcLimit = Math.max(
					1,
					Math.min(get(accountBalance).bal.resource_credits || MAX_RC_LIMIT, MAX_RC_LIMIT)
				);
			}
			setStatus('Waiting for Hive wallet approval…');
			sendOp = getEvmUnmapOp(
				auth.value.username!,
				auth.value.did,
				ethTo,
				unmapAmount,
				rcLimit,
				deductFee || undefined,
				limits
			);
		} else if (customToken && fromOnMagi && toOnMagi && !differentCoins) {
			// Sending a custom token to someone, not swapping it.
			//
			// A custom token is not a ledger asset: its balances live in its own
			// `magi_token` contract, so moving it is a contract call, not the
			// ledger `transfer` op `getSendOpGenerator` builds. On that generic
			// path the op named an asset the ledger does not have, so nothing
			// moved and the RC was spent anyway.
			//
			// `customToken` comes from the transferable list — every
			// `magi_token` contract, pool or no pool — and its own `decimals`
			// set the smallest unit the contract counts in. Where a symbol is
			// claimed by two contracts (mainnet has two LASSECASH), that list
			// has already picked one; see `fetchTransferableTokens`.
			const coin = customTokenCoin(customToken);
			const raw = new CoinAmount(amount, coin).amount;
			opType = 'transfer';
			setStatus('Waiting for Hive wallet approval…');
			sendOp = getCustomTokenTransferOp(
				auth.value.username!,
				customToken.contractId,
				getDidFromUsername(toUsername),
				raw
			);
		} else {
			const getSendOp = getSendOpGenerator(fromNetwork, toNetwork, toCoin.coin);
			opType = getSendOpType(fromNetwork, toNetwork);
			setStatus('Waiting for Hive wallet approval…');
			sendOp = getSendOp(
				auth.value.username!,
				getDidFromUsername(toUsername),
				new CoinAmount(amount, toCoin.coin),
				details instanceof TransferTxState && details.memo
					? new URLSearchParams({ msg: details.memo })
					: undefined
			);
		}

		// Cancelled during the reads above: the wallet is not asked, maybe beside a next press.
		if (signal?.aborted) return new Error('Transaction canceled by the user.');
		const res = await executeTx(auth.value.aioha, [...extraOps, sendOp]);
		if (res.success) {
			setStatus('Transaction submitted. You will be notified when your transaction is finished.');
			// For swaps, the on-screen history should show the OUTPUT asset/amount (to side),
			// e.g. 43 TESTS instead of 43 TBD when swapping 3 TBD -> 43 TESTS.
			const dataAsset = toCoin!.coin;
			const dataAmountStr = amount;
			addLocalTransaction({
				ops: [
					{
						data: {
							amount: new CoinAmount(dataAmountStr, dataAsset).toAmountString(),
							asset: dataAsset.unit.toLowerCase(),
							from: auth.value.did,
							to: isSwap ? auth.value.did : getDidFromUsername(toUsername),
							memo: (sendOp as [string, { memo?: string }])[1]?.memo ?? '',
							type: isSwap ? 'swap' : 'transfer'
						},
						type: opType!,
						index: 0
					}
				],
				timestamp: new Date(),
				id: res.result,
				type: 'hive'
			});
			return { id: res.result };
		}
		setStatus(res.error, true);
		return new Error(res.error);
	}

	if (intermediary == Network.hiveMainnet) {
		// This rail is a plain Hive transfer of the output coin, never a swap.
		if (details instanceof SwapTxState) {
			const msg = swapNotBuiltMessage(fromCoin.coin, toCoin.coin);
			setStatus(msg, true);
			return new Error(msg);
		}
		if (!auth.value?.aioha)
			return new Error("Hive Mainnet Transactions via an EVM wallet aren't supported yet.");
		setStatus('Waiting for Hive wallet approval…');
		const toCoinAmount = new CoinAmount(amount, toCoin!.coin);
		const res = await executeTx(auth.value?.aioha, [
			[
				'transfer',
				{
					from: auth.value.username!,
					to: toUsername,
					// not toPrettyString: Hive refuses "1,000.000 HIVE"
					amount: `${toCoinAmount.toPrettyAmountString()} ${toCoinAmount.getDisplayUnit()}`,
					memo: details instanceof TransferTxState ? details.memo : ''
				}
			] satisfies TransferOperation
		]);
		if (res.success) {
			setStatus('Transaction submitted. You will be notified when your transaction is finished.');
			addLocalTransaction({
				ops: [
					{
						data: {
							amount: new CoinAmount(amount, toCoin!.coin).toAmountString(),
							asset: toCoin!.coin.unit.toLowerCase(),
							from: auth.value.did,
							to: getDidFromUsername(toUsername),
							memo: details instanceof TransferTxState ? details.memo : '',
							type: 'transfer'
						},
						type: 'transfer',
						index: 0
					}
				],
				timestamp: new Date(),
				id: res.result,
				type: 'hive'
			});
			return { id: res.result };
		}
		setStatus(res.error, true);
		return new Error(res.error);
	}

	if (intermediary == Network.lightning) {
		// Lightning Transfer withdrawal: Transfer to V4VApp on Magi (Keepsats)
		if (auth.value?.did?.startsWith('did:pkh:bip122:')) {
			return new Error('Lightning Transfer Withdraw via a BTC wallet is not supported yet.');
		}

		if (auth.value?.provider === 'reown') {
			setStatus('Preparing transaction for signing…');
			if (!wagmiConfig) {
				throw new Error('EVM wallet not initialised - click Connect Wallet first');
			}
			const client = createClient(auth.value.did);
			const evmOp = getEVMOpType(
				fromNetwork,
				Network.magi,
				auth.value.did,
				getKeepsatsDestinationDid(),
				new CoinAmount(amount, toCoin!.coin)
			);

			const id = await signAndBrodcastTransaction([evmOp], wagmiSigner, client, signal, wagmiConfig)
				.then((result) => {
					setStatus(
						'Transaction submitted. You will be notified when your transaction is finished.'
					);
					addLocalTransaction({
						ops: [
							{
								data: {
									amount: new CoinAmount(amount, toCoin!.coin).toAmountString(),
									asset: toCoin!.coin.unit.toLowerCase(),
									from: auth.value!.did,
									to: getKeepsatsDestinationDid(),
									memo: 'Deposit #sats',
									type: 'transfer'
								},
								type: 'transfer',
								index: 0
							}
						],
						timestamp: new Date(),
						id: result.id,
						type: 'vsc'
					});
					return { id: result.id };
				})
				.catch((error) => {
					if (error instanceof Error) {
						setStatus(error.message, true);
						return error;
					}
					setStatus('Transaction failed.', true);
					return new Error('Transaction failed.');
				});
			return id;
		}

		if (!auth.value?.aioha) {
			return new Error('Lightning Transfer Withdraw requires a Hive or EVM wallet.');
		}
		setStatus('Waiting for Hive wallet approval…');
		// Convert BTC amount to SATS: BTC internal units == SATS units
		// e.g. CoinAmount("0.00001", Coin.btc).amount = 1000 → CoinAmount(1000, Coin.sats)
		const btcCoinAmount = new CoinAmount(amount, toCoin!.coin);
		const satsCoinAmount = new CoinAmount(btcCoinAmount.amount, Coin.sats, true);
		const keepSatsOp = getKeepsatsTransferOp(auth.value.username!, satsCoinAmount);

		const res = await executeTx(auth.value.aioha, [keepSatsOp]);
		if (res.success) {
			setStatus('Transaction submitted. You will be notified when your transaction is finished.');
			addLocalTransaction({
				ops: [
					{
						data: {
							amount: satsCoinAmount.toAmountString(),
							asset: satsCoinAmount.coin.unit.toLowerCase(),
							from: auth.value.did,
							to: getKeepsatsDestinationDid(),
							memo: 'Deposit #sats',
							type: 'transfer'
						},
						type: 'transfer',
						index: 0
					}
				],
				timestamp: new Date(),
				id: res.result,
				type: 'hive'
			});
			return { id: res.result };
		}
		setStatus(res.error, true);
		return new Error(res.error);
	}

	return new Error('Unexpected Error: Unsupported transaction.');
}
