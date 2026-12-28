import { isVscTestnet } from '../client';

export const vscGateway = 'vsc.gateway';
export const v4vApp = 'v4v.app';
/** The one locale every formatter uses. Defined in $lib/calc so the math
 *  module can format without importing anything. */
export { NUMBER_LOCALE as numberFormatLanguage } from './calc';

// BTC mapping contract — single source of truth for every map/unmap/approve/
// balance-lookup call across the app. Network-switched via isVscTestnet().
export const BTC_MAPPING_CONTRACT_ID = isVscTestnet()
	? 'vsc1BkWohDf5fPcwn7V9B9ar6TyiWc3A2ZGJ4t'
	: 'vsc1BdrQ6EtbQ64rq2PkPd21x4MaLnVRcJj85d';

// EVM bridge contract: holds ETH and USDC on Magi (map/unmapETH/unmapERC20/
// approve/balance reads). Empty on a network where the bridge is not live yet:
// every ETH/USDC surface checks EVM_BRIDGE_ENABLED and stays hidden.
export const EVM_BRIDGE_CONTRACT_ID = isVscTestnet()
	? 'vsc1Bo8h3TMFAYX5rkgCeauXFywZGiMbUftQL2'
	: 'vsc1BqoXD32CWWx9UBfh18TnN7Es85RBut2Uhr';
export const EVM_BRIDGE_ENABLED = EVM_BRIDGE_CONTRACT_ID !== '';

/** The Ethereum chain the bridge watches (Sepolia on testnet). */
export const ETH_CHAIN_ID = isVscTestnet() ? 11155111 : 1;

/** The ERC-20 USDC contract the bridge maps as `usdc`. */
export const USDC_TOKEN_ADDRESS = isVscTestnet()
	? '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
	: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';

/**
 * The MagiDeposit contracts on Ethereum, lower-cased.
 *
 * Every deposit routed through one emits the bridge's `Deposit` event, which
 * is how the wallet finds a cross-chain deposit before Magi has heard of it
 * (`crosschainDiscovery.ts`). V1 and V2 are both live and both watched: a
 * wallet that deposited through V1 months ago still has those rows.
 *
 * Empty on testnet, where the pair is derived from the vault at runtime
 * (`magiDepositAddressFor`) rather than pinned: the status rows simply do not
 * appear there until an address is configured.
 */
export const MAGI_DEPOSIT_ADDRESSES: string[] = isVscTestnet()
	? []
	: ['0x1fe57160edd735ac8c8255db70ebf6af3a5b88af', '0xc55f271db1f0ac7d5ff2fbc08c104cf05343ed08'];

/** The bridge's Ethereum vault, lower-cased: ETH and USDC sent straight to it
 *  are credited too, but emit no `Deposit` log (so they are only ever found
 *  from the local pending store). */
export const EVM_VAULT_ADDRESS = isVscTestnet() ? '' : '0x88161a75f8519d0d333c83012df78ada5fff796a';

/**
 * Ethereum read endpoints for the status poller, in order of preference.
 *
 * Deliberately NOT the wallet's RPC: the status rows are read for an account
 * that may have no wallet connected at all (a Hive user receiving a swap), and
 * a connected wallet's endpoint is for signing, not for log scans. A 429 or a
 * refused range moves to the next one.
 */
export const ETH_READ_RPC_URLS: string[] = isVscTestnet()
	? ['https://ethereum-sepolia-rpc.publicnode.com', 'https://11155111.rpc.thirdweb.com']
	: ['https://eth.merkle.io', 'https://ethereum-rpc.publicnode.com'];

/** `eth_getLogs` range a free endpoint will answer. Bigger ranges are refused
 *  outright by most of them, so a scan is always chunked. */
export const ETH_LOG_CHUNK_BLOCKS = 2000;

/** How far back a wallet's own deposits are scanned (~7 days at 12 s). */
export const ETH_SENDER_SCAN_BLOCKS = 50_000;

/** How far back deposits TO an account are scanned. `recipient` is not an
 *  indexed topic, so this scan reads every deposit in the window and decodes
 *  it; the contracts see tens a day, so 48 h is cheap. */
export const ETH_RECEIVER_SCAN_BLOCKS = 14_400;

/** Smallest ETH deposit the bridge credits, in wei; less is not credited and
 *  stays in the vault (evm-mapping-contract MinETHDeposit, DUST-1). */
export const EVM_MIN_ETH_DEPOSIT_WEI = 1_000_000_000_000_000;

/** Smallest ETH withdrawal the bridge sends, in wei (evm-mapping-contract
 *  MinETHWithdrawal, 0.01 ETH); a smaller unmapETH is refused. */
export const EVM_MIN_ETH_WITHDRAWAL_WEI = 10_000_000_000_000_000;

/**
 * Smallest BTC deposit the bridge credits, in sats (btc-mapping-contract
 * MinDepositSats). Lives here beside the EVM pair rather than in
 * `btcBrowserWallet`, which still re-exports it, so that a module deciding
 * limits does not have to pull in browser-wallet detection.
 *
 * ⚠️ The contract's floor is NOT unconditional: it is gated on the vault
 * having a superseded generation (mapping.go), so before the first rotation a
 * sub-minimum deposit above Bitcoin's own ~546-sat dust limit IS credited
 * (devnet-observed, 2026-09-06). The app holds the line at 1,000 anyway: which
 * side of a rotation a deposit lands on is not knowable when it is signed, and
 * the penalty for being wrong is an uncredited deposit sitting in the vault.
 */
export const BTC_MIN_DEPOSIT_SATS = 1000;

/**
 * Smallest BTC withdrawal (unmap) the contract will build, in sats.
 *
 * 547, not 546: btc-mapping-contract's HandleUnmap refuses `amount <=
 * dustThreshold` where `dustThreshold` is Bitcoin's own 546-sat dust limit, so
 * 546 exactly is rejected and 547 is the smallest it accepts. Stating the
 * first ALLOWED value, rather than the rejected threshold, lets every caller
 * use one comparison ("at least this") across assets — the EVM bridge's
 * minimums are `amount < min` refusals, which already means that.
 *
 * The same threshold is applied a second time to the amount less the network
 * fee when the fee is deducted from it ("amount too small to cover fees"),
 * which depends on a fee estimate and so is checked separately.
 */
export const BTC_MIN_UNMAP_SATS = 547;

export function vscExplorerBase(): string {
	return isVscTestnet() ? 'https://magi-test.techcoderx.com' : 'https://vsc.techcoderx.com';
}

/** VSC tx ids carry an operation index suffix ("<hiveTrxId>-1", "-2", ...) because
 *  one Hive transaction can hold several VSC ops. The block explorers index by the
 *  bare Hive transaction id, so a suffixed id 404s — strip it before linking.
 *  Leaves ids without a suffix (and 64-hex BTC txids) untouched. */
function bareTxId(txId: string): string {
	return txId.replace(/-\d+$/, '');
}

export function getVscExplorerTxUrl(txId: string): string {
	return `${vscExplorerBase()}/tx/${bareTxId(txId)}`;
}

/** VSC explorer home (shows the live block feed). Testnet-aware. */
/** The explorer's block list — where "Live blocks" on the witness page goes.
 *  Built off `vscExplorerBase()` rather than hardcoded, so a testnet build
 *  links to magi-test's block list instead of mainnet's. */
export function getVscBlocksUrl(): string {
	return `${vscExplorerBase()}/blocks`;
}

/** Hive L1 transaction on hivehub (e.g. governance vote/apply custom_json txs,
 *  which are Hive txs, not VSC ones). Hive has a single mainnet — no testnet switch. */
export function getHiveExplorerTxUrl(txId: string): string {
	return `https://hivehub.dev/tx/${bareTxId(txId)}`;
}

/** A Hive account profile on hivehub (e.g. a validator/witness account). */
export function getHiveAccountUrl(account: string): string {
	const name = account.startsWith('hive:') ? account.slice(5) : account;
	return `https://hivehub.dev/@${encodeURIComponent(name)}`;
}

/** Direct Hive avatar CDN URL (no API call — serves a default if unset). Use for
 *  lightweight inline avatars; the async getProfilePicUrl resolves nicer images
 *  but costs a lookup per account. */
export function getHiveAvatarUrl(account: string, size: 'small' | 'icon' = 'small'): string {
	const name = account.startsWith('hive:') ? account.slice(5) : account;
	return `https://images.hive.blog/u/${encodeURIComponent(name)}/avatar/${size}`;
}

export function getMemPoolTxUrl(btcTxId: string): string {
	const network = isVscTestnet() ? '/testnet' : '';
	return `https://mempool.space${network}/tx/${btcTxId}`;
}

/**
 * DEPOSIT-PROOFFEE-1 (owner 12-27, "proof payment on all actions that need
 * proofs"): a deposit from Ethereum pays the bridge's proving fee — `pf-<asset>`,
 * the same key a withdrawal pays on top of its debit — OUT OF its credit, before
 * anything is routed. So a deposit credits `amount - pf`, a swap paid from
 * Ethereum swaps `amount - pf`, and a deposit the bridge holds to send home is
 * held net (account-mapping `takeDepositProofFee`, branch
 * `feat/evm-deposit-proof-fee`, release 0.21). A `to_reserve` top-up pays
 * nothing. It reverses DEPOSIT-FREE-1 (11-20), which had made deposits free; the
 * 1% gas-reserve deposit tax that went with it stays removed.
 *
 * ⚠️ NETWORK-GATED, not a constant of the app: 0.21 lands on TESTNET first, so
 * mainnet keeps crediting deposits in full until it is updated there. Getting
 * the side wrong is only cosmetic in one direction and expensive in the other —
 * off when the bridge charges, `min_amount_out` is quoted on the gross amount
 * and a shallow pool fails the swap on slippage (the 12-26/27 resend storm); on
 * when it does not, the screens understate the credit by the fee and quote a
 * slightly lower floor than they could. Flip the mainnet side to `true` with the
 * mainnet contract update, and read the fee itself from the contract always
 * (`evmProofFee`): the owner changes it.
 */
export const EVM_DEPOSIT_PROOF_FEE_ACTIVE = isVscTestnet();

/**
 * How long a deposit from Ethereum takes to show up on Magi: Ethereum finality
 * (~13-15 min), then the operator batches header proofs for up to 10 min and
 * proves them, then the credit. Measured on testnet 11-19: sent 17:38, credited
 * 18:06. The screens promise "about 30 minutes" from this.
 */
export const EVM_DEPOSIT_ETA_MINUTES = 30;

/**
 * Deposit swaps paid with Bitcoin carry refund_to (the sender's own hive:
 * account or Bitcoin address) and min_amount_out.
 *
 * ON since 2026-11-17. The precondition was the BTC mapping contract that
 * refunds to refund_to being live on mainnet: before it, the contract honoured
 * min_amount_out but paid a swap that missed it to swap_to, which may be a
 * third party. That contract (vsc1BdrQ6EtbQ64rq2PkPd21x4MaLnVRcJj85d) activated
 * at Hive block 111727937 — verified on chain, and by simulating its sendHome
 * export, which only the new code has.
 *
 * The other end of the window: the mapping bot from go-vsc-node #309 REFUSES a
 * swap_to without refund_to, so this must be on before that bot is deployed or
 * every BTC deposit swap gets a 400. On first, bot second.
 */
export const DEPOSIT_SWAP_REFUNDS_ACTIVE = true;

/**
 * SENDER-REFUND-1 (owner 11-21): a swap paid with Bitcoin that does not complete
 * goes back to the address that SENT the BTC, which the BTC mapping contract
 * proves itself (proveSender, sent by the mapping bot before the map). Nobody
 * types a refund address, nothing lands in a Magi balance, and a swap can be
 * paid out on Ethereum (ETH or USDC to an Ethereum address): one that comes back
 * is swapped back to BTC and paid to the sender on Bitcoin.
 *
 * ON since 12-01: all of it is live on mainnet. The BTC mapping contract with
 * proveSender (567c207), the router that passes a Bitcoin return address
 * (dex-router 3c27336, return_address on BTC), the EVM bridge that swaps a
 * return back to BTC (2d17950, payoutreturn.go), and the mapping bot, which
 * accepted a swap paid out on Ethereum with a Bitcoin refund_to (HTTP 201,
 * 12-01 probe). Off, a swap paid with Bitcoin pays out on Magi or Hive only.
 */
export const BTC_SENDER_REFUNDS_ACTIVE = true;

/**
 * Smallest deposit swap paid with Bitcoin, in sats: a failed swap's refund goes
 * home on Bitcoin with its miner fee taken from it. The contract prices one vault
 * input, the payment and change at ~187 vB, so 10,000 sats still clears dust (546)
 * at up to ~50 sat/vB; a refund that needs two vault inputs (~275 vB), up to ~34.
 */
export const MIN_BTC_DEPOSIT_SWAP_SATS = 10_000;
