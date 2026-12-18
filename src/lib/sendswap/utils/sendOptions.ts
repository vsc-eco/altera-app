import { getV4VMetadata } from '../v4v/api-types/metadata';
import { CoinAmount, type UnkCoinAmount } from '$lib/currency/CoinAmount';
import type { ImageIconOption } from '$lib/components/ImageIconRenderer.svelte';
import { EVM_BRIDGE_ENABLED } from '$lib/constants';
import { isVscTestnet } from '../../../client';

export type CoinOnNetwork = { coin: Coin; network: Network };

const hive: Coin = {
	value: 'hive',
	label: 'HIVE',
	icon: '/hive/hive.svg',
	unit: 'HIVE',
	ucid: '5370',
	decimalPlaces: 3
};
const hbd: Coin = {
	value: 'hbd',
	label: 'HBD',
	icon: '/hive/hbd.svg',
	unit: 'HBD',
	ucid: '5375',
	decimalPlaces: 3
};
const shbd: Coin = {
	value: 'hbd_savings',
	label: 'sHBD',
	icon: '/hive/hbd.svg',
	unit: 'sHBD',
	ucid: '5375',
	decimalPlaces: 3
};
const btc: Coin = {
	value: 'btc',
	label: 'BTC',
	icon: '/btc/btc.svg',
	unit: 'BTC',
	ucid: '1',
	decimalPlaces: 8
};

const usd: Coin = {
	value: 'usd',
	label: 'USD',
	icon: '/fiat/usd.svg',
	unit: 'USD',
	decimalPlaces: 2
};

const sats: Coin = {
	value: 'sats',
	label: 'SATS',
	icon: '/btc/btc.svg',
	unit: 'SATS',
	decimalPlaces: 0
};
// ETH and USDC as the EVM bridge maps them on Magi (wei and USDC's 6 places,
// the contracts' own units, so every existing quote/payload path works as is).
// A JS number is exact only to 2^53: read chain balances and write payload
// amounts through $lib/currency/chainAmount, which keeps both exact.
const eth: Coin = {
	value: 'eth',
	label: 'ETH',
	icon: '/eth/eth.svg',
	unit: 'ETH',
	ucid: '1027',
	decimalPlaces: 18
};
const usdc: Coin = {
	value: 'usdc',
	label: 'USDC',
	icon: '/usdc/usdc.svg',
	unit: 'USDC',
	ucid: '3408',
	decimalPlaces: 6
};
const unk: Coin = {
	value: 'UNK',
	label: 'UNK',
	icon: '/unk.svg',
	unit: 'UNK',
	decimalPlaces: 8
};

export const Coin = {
	hive,
	hbd,
	shbd,
	btc,
	eth,
	usdc,
	sats,
	usd,
	unk
};

export type Coin = {
	/**
	 * The value for a form submission
	 */
	value: string;
	/**
	 * The label to display in a form field (ex. radio group)
	 */
	label: string;
	/**
	 * A href for the icon of the coin
	 */
	icon: string;
	/**
	 * The text to display next to a currency (usually 3-4 letters for the currency)
	 */
	unit: string;
	/**
	 * The UCID of the token (unique ID to differentiate between coins with the same ticker)
	 */
	ucid?: string;
	/**
	 * Number of decimal places to use for arithmetic and display
	 */
	decimalPlaces: number;
};

const magi: IntermediaryNetwork = {
	value: 'magi',
	label: 'Magi',
	icon: '/magi.svg',
	settlementSeconds: 0, // instant
	feeCalculation: async (input: UnkCoinAmount, outputCoin: Coin) => {
		// 0 fees (uses HP but HP usage isn't displayed)
		return new CoinAmount(0, outputCoin);
	}
};
const unknown: IntermediaryNetwork = {
	value: 'unk',
	label: 'Unknown',
	icon: '/unk.svg',
	settlementSeconds: 0,
	feeCalculation: async (from: UnkCoinAmount, outputCoin: Coin) => {
		if (from.coin.value == outputCoin.value) {
			return new CoinAmount(0, from.coin); // no fee if going between same currency type
		}
		throw new Error('cannot calculate fees for an unknown intermediary network.');
	}
};
const hiveMainnet: IntermediaryNetwork = {
	value: 'hive_mainnet',
	// Same as BTC and Ethereum below: the label follows the network, the value
	// does not. On the Magi testnet this is the Hive testnet, where the assets
	// are called TESTS and TBD (`network/presets.ts`) — "Hive Mainnet" over a
	// TESTS balance names the wrong chain.
	label: isVscTestnet() ? 'Hive Testnet' : 'Hive Mainnet',
	icon: '/hive/hive.svg',
	settlementSeconds: 3, // ~Hive block; effectively instant for display
	feeCalculation: async (from, outputCoin) => {
		return new CoinAmount(0, outputCoin);
	}
};

type FeeCalculation<FromCoinAmount extends UnkCoinAmount, ToCoin extends Coin> = (
	from: FromCoinAmount,
	outputCoin: ToCoin
) => Promise<CoinAmount<ToCoin>>;
export type Network = {
	value: string;
	label: string;
	icon: ImageIconOption;
	feeCalculation?: FeeCalculation<UnkCoinAmount, Coin>;
	/**
	 * Typical settlement time for a TX touching this network, in seconds. Used
	 * by `settlementLabel(networks[])` to pick the longest among the networks
	 * involved in a TX and format the human-readable ETA shown in ReviewSwap.
	 * 0 = effectively instant.
	 */
	settlementSeconds: number;
};

export type IntermediaryNetwork = Network & { feeCalculation: FeeCalculation<UnkCoinAmount, Coin> };

const btcMainnet: Network = {
	// `value` stays `btc_mainnet` on both networks: it is an identifier, stored
	// in the swap gate's localStorage and matched by name across the deposit,
	// withdraw and validation code. Only the label follows the network.
	value: 'btc_mainnet',
	// Named exactly, like 'Ethereum (Sepolia)' below. Bitcoin has several test
	// networks — testnet3, testnet4, signet, regtest — and a wallet pointed at
	// the wrong one produces addresses OsaSwap accepts (they share the tb1/m/n/2
	// prefixes) but the bridge never sees. Testnet3 is the one the mapping
	// contract watches.
	label: isVscTestnet() ? 'Bitcoin Testnet 3' : 'BTC Mainnet',
	icon: '/btc/btc.svg',
	settlementSeconds: 600 // ~10 min on L1
};
const ethMainnet: Network = {
	value: 'eth_mainnet',
	// Chain 1 as wallets name it (MetaMask, chainlist.org), like 'BTC Mainnet':
	// the same 0x address on BSC, Base or Arbitrum is not this network.
	label: isVscTestnet() ? 'Ethereum (Sepolia)' : 'Ethereum Mainnet',
	icon: '/eth/eth.svg',
	// Read by the review screen's settlement label, i.e. a withdrawal to
	// Ethereum: mined 3 min after the request on testnet 2026-11-19. (A deposit
	// waits for finality and the header proof, ~30 min; its page says so.)
	settlementSeconds: 300
};
const lightning: IntermediaryNetwork = {
	value: 'lightning',
	label: 'Lightning',
	icon: '/btc/lightning.svg',
	settlementSeconds: 60, // ~1 min via the v4v gateway
	feeCalculation: async (input: UnkCoinAmount, outputCoin: Coin) => {
		const meta = await getV4VMetadata();
		const amt = await input.convertTo(Coin.sats, Network.lightning);
		const feeInSats = amt
			.mul(meta.config.conv_fee_percent)
			.add(new CoinAmount(meta.config.conv_fee_sats, Coin.sats));
		if (outputCoin.value === Coin.sats.value) {
			return feeInSats;
		}
		return feeInSats.convertTo(outputCoin, Network.lightning);
	}
};

export const Network = {
	btcMainnet,
	ethMainnet,
	lightning,
	hiveMainnet,
	magi,
	unknown
};

/** A selectable asset: a coin plus the networks it can move over. */
export type AssetOption = {
	coin: Coin;
	networks: Network[];
};

/** Ordered list of selectable assets (was `{ coins: AssetOption[] }`). */
export type CoinOptions = AssetOption[];

export const networkMap: Map<string, Coin[]> = new Map([
	[
		Network.magi.value,
		[
			Coin.hive,
			Coin.hbd,
			Coin.shbd,
			Coin.btc,
			...(EVM_BRIDGE_ENABLED ? [Coin.eth, Coin.usdc] : []),
			Coin.sats
		]
	],
	[Network.hiveMainnet.value, [Coin.hive, Coin.hbd]],
	[Network.lightning.value, [Coin.btc]],
	...(EVM_BRIDGE_ENABLED
		? ([[Network.ethMainnet.value, [Coin.eth, Coin.usdc]]] as [string, Coin[]][])
		: [])
]);

const swapOptions: {
	from: CoinOptions;
	to: CoinOptions;
} = {
	from: [
		{ coin: hive, networks: [magi, hiveMainnet] },
		{ coin: hbd, networks: [magi, hiveMainnet] },
		{ coin: shbd, networks: [magi] },
		{ coin: btc, networks: [magi, btcMainnet] },
		// ETH/USDC move in and out of Magi through the deposit and withdraw pages;
		// the swap card trades the Magi balances.
		...(EVM_BRIDGE_ENABLED
			? [
					{ coin: eth, networks: [magi] },
					{ coin: usdc, networks: [magi] }
				]
			: [])
	],
	to: [
		{ coin: hive, networks: [magi, hiveMainnet] },
		{ coin: hbd, networks: [magi, hiveMainnet] },
		{ coin: btc, networks: [btcMainnet, magi] },
		...(EVM_BRIDGE_ENABLED
			? [
					{ coin: eth, networks: [magi] },
					{ coin: usdc, networks: [magi] }
				]
			: [])
	]
};

export default swapOptions;

/**
 * Look up the `from` / `to` asset option by coin value. Replaces the ~20
 * hand-written `swapOptions.from.coins.find((c) => c.coin.value === v)` calls
 * scattered across the send/swap stages.
 */
export const getFromOption = (coinValue: string | undefined): AssetOption | undefined =>
	swapOptions.from.find((o) => o.coin.value === coinValue);
export const getToOption = (coinValue: string | undefined): AssetOption | undefined =>
	swapOptions.to.find((o) => o.coin.value === coinValue);

// APP-17: only expose internals on globalThis in development builds.
if (import.meta.env.DEV) {
	globalThis.coins = Coin;
}

/**
 * Can `coinValue` be the SOURCE of a swap on `networkValue`?
 *
 * The swap card's flip handed the incoming coin whatever network the outgoing
 * one had been on, which produces pairs like "HIVE on the Bitcoin network" —
 * a coin on a network it cannot exist on. Nothing downstream rejected it:
 * `send()` fails to classify such a pair as a swap and falls through to the
 * plain-transfer builder, so pressing "Review swap" signed a BTC TRANSFER
 * instead of a swap — to a leftover recipient if one was still in state (H1).
 *
 * Lightning is excluded on purpose: the source step never offers it, so a
 * source sitting on it is the same kind of impossible state.
 *
 * A coin with no entry in `swapOptions.from` (a custom token, SATS) exists on
 * Magi only, so Magi is the one legal answer for it.
 *
 * Being listed in `swapOptions.from` is necessary but NOT sufficient: that
 * table is shared with the deposit, withdraw and transfer flows, which do
 * legitimately source BTC from Bitcoin L1. `send()` classifies a swap source
 * only as Magi, or Hive L1 for native HIVE/HBD (where it prepends the
 * deposit op) — so "BTC on Bitcoin -> HIVE" passed every swap branch and was
 * built by the generic sender as a plain HIVE transfer. The source dialog
 * offered that pair, so this was reachable without any flip.
 *
 * This is the gate `send()` must agree with, NOT what the swap card offers:
 * two mainnet routes fund a swap without ever reaching `send()`, and
 * `isOfferableSwapSource` adds those.
 */
export function isSelectableSource(
	coinValue: string | undefined,
	networkValue: string | undefined
): boolean {
	if (!coinValue || !networkValue) return false;
	if (networkValue === Network.lightning.value) return false;
	const opt = getFromOption(coinValue);
	if (!opt) return networkValue === Network.magi.value;
	if (!opt.networks.some((n) => n.value === networkValue)) return false;
	// Magi is always sourceable: the router pulls from the Magi ledger.
	if (networkValue === Network.magi.value) return true;
	// Hive L1 only for native HIVE/HBD, which `send()` funds by prepending a
	// deposit op. Every other mainnet — Bitcoin above all — has no such path.
	return (
		networkValue === Network.hiveMainnet.value &&
		(coinValue === hive.value || coinValue === hbd.value)
	);
}

/**
 * Can the swap card OFFER `coinValue` on `networkValue` as a source?
 *
 * Wider than `isSelectableSource`, and deliberately so. That one answers "can
 * `send()` classify this", which is the gate that keeps an unclassifiable pair
 * from being signed as a plain transfer. Two routes fund a swap WITHOUT ever
 * reaching `send()`, and the card has to offer them or the feature is
 * unreachable:
 *
 * - **BTC on Bitcoin.** The mapping bot issues a deposit address;
 *   `ReviewSwap.onConfirm` intercepts this source and opens that address and
 *   its QR rather than calling `send()`. Any login can pay it — by hand, from
 *   an exchange, from a phone — and a failed swap is refunded to the address
 *   that sent the BTC, proven by the bot. (`canPayFrom` agrees: Bitcoin is
 *   payable by every login for exactly this reason.)
 * - **Native ETH on Ethereum.** The swap rides in the calldata of a transfer
 *   to the bridge vault, which `ReviewSwap` signs itself.
 * - **USDC on Ethereum.** An ERC-20 `Transfer` event carries no
 *   depositor-signed intent, so this one could not exist until the bridge read
 *   instructions from `MagiDeposit.depositToken`'s `recipient` argument —
 *   which the depositor signs as part of their own L1 call (EXPLICIT-1).
 *   account-mapping PR #35 did that, and mainnet has run it since 2026-12-06
 *   (live code CID `bafkreiheqoqz…`, byte-identical to that build), so the
 *   route is real now. ⚠️ Its instruction has to fit `MaxDepositRecipientLen`
 *   = 128 bytes, which is why an Ethereum payout names the BARE `0x` address
 *   rather than a full `did:pkh:eip155:1:` DID — see `buildEvmSwapInstruction`.
 *
 *   `swapOptions.from` lists both on Magi alone because that table also drives
 *   the deposit, withdraw and transfer pages — the swap card adds Ethereum to
 *   its own copy (`fromOptions`), so this rule names them directly instead of
 *   consulting the catalog.
 *
 * Whether the signed-in wallet can actually pay from the network is a separate
 * question, and `isSourceOffered` answers it.
 */
export function isOfferableSwapSource(
	coinValue: string | undefined,
	networkValue: string | undefined
): boolean {
	if (!coinValue || !networkValue) return false;
	if (networkValue === Network.btcMainnet.value) return coinValue === btc.value;
	if (networkValue === Network.ethMainnet.value)
		return coinValue === eth.value || coinValue === usdc.value;
	return isSelectableSource(coinValue, networkValue);
}

/**
 * The network a coin should be sourced from: `preferred` when the coin can
 * actually be there, otherwise the coin's own first offerable network.
 *
 * Used wherever a source pair is built from parts that may not belong
 * together — the flip, and the pair restored from localStorage.
 *
 * Measured against `isOfferableSwapSource`, i.e. what the card may SHOW, not
 * against the `send()` gate. The two differ for BTC on Bitcoin and native ETH
 * on Ethereum, which are funded without `send()` ever running — and resolving
 * through the narrower rule silently moved those two to Magi, so picking "BTC ·
 * BTC Mainnet" and reloading came back as "BTC · Magi", a different swap than
 * the one that was stored. The gate itself is untouched: `decideBroadcast` and
 * `send()` still refuse an unclassifiable pair that reaches them.
 */
export function resolveSourceNetwork(
	coinValue: string | undefined,
	preferredValue: string | undefined
): Network {
	if (isOfferableSwapSource(coinValue, preferredValue)) {
		const preferred = Object.values(Network).find((n) => n.value === preferredValue);
		if (preferred) return preferred;
	}
	const opt = getFromOption(coinValue);
	const first = opt?.networks.find((n) => n.value !== Network.lightning.value);
	return first ?? Network.magi;
}

/**
 * The mainnet network a coin SETTLES to: Bitcoin for BTC, Hive L1 for HIVE
 * and HBD, Ethereum for ETH and USDC. A coin that exists only on Magi — a
 * custom token, sHBD — has no mainnet form, and gets Magi back.
 *
 * Read from the `swapOptions.to` table, EXCEPT for the two EVM bridge coins.
 * That table lists ETH and USDC on Magi alone because it also drives the
 * deposit, withdraw and transfer pages, and the swap card already overrides it
 * locally (`toOptions` in SwapOptions). Without the same exception here the
 * settlement toggle read "ETH only exists on the Magi network" and refused
 * Ethereum, so a payout on Ethereum could not be chosen at all — while the
 * rest of that route was built and waiting: `evmPayout`, `payout_gas_limit`,
 * `sizeEvmPayoutSwap`, the 0x recipient check, and the `destination_chain`
 * ETH branch in `send()`.
 */
export function mainnetSwapDest(coinValue: string | undefined): Network {
	if (EVM_BRIDGE_ENABLED && (coinValue === Coin.eth.value || coinValue === Coin.usdc.value)) {
		return Network.ethMainnet;
	}
	const opt = getToOption(coinValue);
	const external = opt?.networks.find(
		(n) => n.value !== Network.magi.value && n.value !== Network.lightning.value
	);
	return external ?? Network.magi;
}

/**
 * The mainnet network a coin can be PAID FROM in a swap: Bitcoin for BTC, Hive
 * L1 for HIVE and HBD. A coin with no mainnet source form in this catalog —
 * sHBD, a custom token, and ETH/USDC, which `swapOptions.from` lists on Magi
 * alone because the deposit and withdraw pages share that table — gets Magi
 * back.
 *
 * The swap card opens mainnet-to-mainnet (M9) and this is the source half of
 * that default, so it reads `isOfferableSwapSource`: BTC on Bitcoin is the
 * ordinary way to pay a swap with BTC — any wallet or exchange can pay the
 * address the mapping bot issues — and measuring it against the `send()` gate
 * instead started every BTC swap on Magi, where a new user has nothing.
 */
export function mainnetSwapSource(coinValue: string | undefined): Network {
	const opt = getFromOption(coinValue);
	const external = opt?.networks.find(
		(n) => n.value !== Network.magi.value && isOfferableSwapSource(coinValue, n.value)
	);
	return external ?? Network.magi;
}

/**
 * The built-in coins the DEX swaps: HIVE, HBD and BTC, and ETH/USDC once the EVM
 * bridge is live. A pair outside these (and the custom tokens) is a send, so a
 * coin missing here turns its swap into a transfer of the output coin.
 */
export function nativeSwapCoins(): string[] {
	return [
		Coin.hive.value,
		Coin.hbd.value,
		Coin.btc.value,
		...(EVM_BRIDGE_ENABLED ? [Coin.eth.value, Coin.usdc.value] : [])
	];
}
