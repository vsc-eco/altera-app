import { getHiveAccounts } from '$lib/auth/hive/getHiveAccounts';
import { isBtcTestnetAddress } from '$lib/stores/currentBalance';
import { spendableSats, type MempoolAddressStats } from '$lib/stores/btcSpendable';
import type { Account } from '$lib/auth/hive/accountTypes';
import type { Auth } from '$lib/auth/store';
import { fetchEvmOnChainBalances, chainIdFromDid } from './evmOnChainBalances';
import { Coin } from '$lib/sendswap/utils/sendOptions';
import { ETH_CHAIN_ID } from '$lib/constants';

export type WalletBalance = {
	symbol: string;
	amount: number;
	icon?: string;
	/** Optional qualifier shown next to the symbol, e.g. "savings". */
	sub?: string;
};

/** "1.234 HIVE" → 1.234 */
function parseHiveAmount(s: string | undefined): number {
	if (!s) return 0;
	const n = Number.parseFloat(String(s).split(' ')[0]);
	return Number.isFinite(n) ? n : 0;
}

/**
 * Hive L1 balances for a Keychain/Hive account — liquid HIVE + HBD and their
 * savings balances. Deliberately NOT hive-engine tokens (those are a separate
 * layer the user didn't ask for).
 */
export async function fetchHiveL1Balances(username: string): Promise<WalletBalance[]> {
	const res = (await getHiveAccounts([username])) as { result?: Account[] } | undefined;
	const acc = res?.result?.[0];
	if (!acc) return [];
	const hive = parseHiveAmount(acc.balance);
	const hbd = parseHiveAmount(acc.hbd_balance);
	const hiveSavings = parseHiveAmount(acc.savings_balance);
	const hbdSavings = parseHiveAmount(acc.savings_hbd_balance);
	const out: WalletBalance[] = [
		{ symbol: 'HIVE', amount: hive, icon: '/hive/hive.svg' },
		{ symbol: 'HBD', amount: hbd, icon: '/hive/hbd.svg' }
	];
	if (hiveSavings > 0)
		out.push({ symbol: 'HIVE', amount: hiveSavings, icon: '/hive/hive.svg', sub: 'savings' });
	if (hbdSavings > 0)
		out.push({ symbol: 'HBD', amount: hbdSavings, icon: '/hive/hbd.svg', sub: 'savings' });
	return out;
}

/**
 * What the connected EVM wallet holds on `chainId` — native ETH AND USDC.
 *
 * Both come from `fetchEvmOnChainBalances`, the same reader the swap card's
 * source balance uses, rather than a second ETH-only read of its own: the swap
 * card and the wallet card quote one wallet, and the way they end up
 * disagreeing is each reading it its own way. That reader was already doing the
 * ERC-20 `balanceOf`; nothing here was asking it for the result, so a wallet
 * with USDC in it showed only its ETH.
 *
 * Pinned to `chainId` (the DID's chain — Ethereum L1 mainnet for OsaSwap) so the
 * figures always match the eip155 identity, not whatever chain the wallet is
 * currently switched to. Funds on L2s (Arbitrum, etc.) are out of scope.
 *
 * A read that FAILED is left out rather than rendered as 0, and if BOTH fail
 * this throws, because the caller turns a throw into an error state: a zero
 * balance is the one thing a user acts on without checking, so "we could not
 * reach the chain" must never arrive on screen as "you have none".
 */
export async function fetchEvmBalances(
	address: string,
	chainId = ETH_CHAIN_ID
): Promise<WalletBalance[]> {
	const { eth, usdc } = await fetchEvmOnChainBalances(address, chainId);
	if (eth === undefined && usdc === undefined) {
		throw new Error('Could not read the wallet balance on chain');
	}
	const out: WalletBalance[] = [];
	// In the app's smallest units out of that reader (wei, and USDC's 6
	// places); a WalletBalance is the human figure, as the Hive and BTC rows
	// above are, so each is brought down by its own coin's decimals.
	if (eth !== undefined) {
		out.push({
			symbol: 'ETH',
			amount: eth / 10 ** Coin.eth.decimalPlaces,
			icon: Coin.eth.icon
		});
	}
	if (usdc !== undefined) {
		out.push({
			symbol: 'USDC',
			amount: usdc / 10 ** Coin.usdc.decimalPlaces,
			icon: Coin.usdc.icon
		});
	}
	return out;
}

/**
 * BTC balance of the connected address via mempool.space's public API.
 *
 * The headline figure is `spendableSats` — the SAME number the swap card's
 * Max uses. This used to add unconfirmed incoming coins to it, so the two
 * screens quoted different balances for one wallet and the portfolio's was
 * the one you could not spend. Incoming coins are not lost from view: they
 * come back as a second `pending` row, the way savings do for Hive.
 */
export async function fetchBtcBalance(address: string): Promise<WalletBalance[]> {
	const base = isBtcTestnetAddress(address)
		? 'https://mempool.space/testnet/api'
		: 'https://mempool.space/api';
	const res = await fetch(`${base}/address/${address}`);
	if (!res.ok) throw new Error(`mempool.space returned ${res.status}`);
	const stats = (await res.json()) as MempoolAddressStats;
	const spendable = spendableSats(stats);
	const mempoolIn =
		(stats.mempool_stats?.funded_txo_sum ?? 0) - (stats.mempool_stats?.spent_txo_sum ?? 0);
	const out: WalletBalance[] = [{ symbol: 'BTC', amount: spendable / 1e8, icon: '/btc/btc.svg' }];
	if (mempoolIn > 0)
		out.push({ symbol: 'BTC', amount: mempoolIn / 1e8, icon: '/btc/btc.svg', sub: 'pending' });
	return out;
}

/** Dispatch to the right chain based on the auth provider / DID. */
export async function fetchConnectedWalletBalances(auth: Auth): Promise<WalletBalance[]> {
	const v = auth.value;
	if (!v) return [];
	if (v.provider === 'aioha' && v.username) return fetchHiveL1Balances(v.username);
	if (v.provider === 'reown') {
		if (v.did?.startsWith('did:pkh:bip122:')) return fetchBtcBalance(v.address);
		if (v.did?.startsWith('did:pkh:eip155:')) {
			// did:pkh:eip155:<chainId>:<address> — read the balances on that chain.
			return fetchEvmBalances(v.address, chainIdFromDid(v.did));
		}
	}
	return [];
}

/**
 * How a connected wallet is named on screen: which chain it is, and which
 * account on it. The address is middle-truncated — the first and last
 * characters are what a reader checks against their wallet, and the middle
 * is what makes a 42-character string unreadable.
 */
export function connectedWalletLabel(auth: Auth): { chain: string; account: string } | undefined {
	const v = auth.value;
	if (!v) return undefined;
	if (v.provider === 'aioha' && v.username) return { chain: 'Hive', account: `@${v.username}` };
	if (v.did?.startsWith('did:pkh:bip122:'))
		return { chain: 'Bitcoin', account: truncateAddress(v.address) };
	if (v.did?.startsWith('did:pkh:eip155:'))
		return { chain: 'Ethereum', account: truncateAddress(v.address) };
	return undefined;
}

/** `bc1qar0srrr7x...gdjkmdfnjd` — enough of both ends to check by eye. */
export function truncateAddress(address: string, lead = 8, tail = 6): string {
	if (!address) return '';
	if (address.length <= lead + tail + 1) return address;
	return `${address.slice(0, lead)}…${address.slice(-tail)}`;
}

/**
 * Decimals per asset, so a column of amounts lines up on the point. BTC is
 * 8 because that is its unit; ETH 6 because 18 is unreadable and the last
 * twelve digits of a balance are never what anyone is reading for.
 *
 * These live here, next to the balances themselves, because two screens now
 * render them. The dashboard card and the portfolio card had no way to stay
 * in agreement while each kept its own copy.
 */
export function walletAssetDecimals(symbol: string): number {
	if (symbol === 'BTC') return 8;
	if (symbol === 'ETH') return 6;
	if (symbol === 'USDC') return 2; // a dollar stablecoin reads as cents
	return 3;
}

/** A wallet balance as text, at its asset's fixed precision. */
export function formatWalletAmount(amount: number, symbol: string): string {
	const dp = walletAssetDecimals(symbol);
	return amount.toLocaleString(undefined, {
		minimumFractionDigits: dp,
		maximumFractionDigits: dp
	});
}

/** The sub-line under a balance: the asset's full name, plus any qualifier. */
export function walletAssetName(symbol: string, sub?: string): string {
	const base =
		symbol === 'HIVE'
			? 'Native Hive Token'
			: symbol === 'HBD'
				? 'Hive Backed Dollar'
				: symbol === 'BTC'
					? 'Bitcoin'
					: symbol === 'ETH'
						? 'Ethereum'
						: symbol === 'USDC'
							? 'USD Coin'
							: symbol;
	return sub ? `${base} · ${sub}` : base;
}
