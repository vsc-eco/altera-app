/**
 * A swap paid with ETH that is still on Ethereum.
 *
 * The EVM bridge takes routing intent from ONE channel for a native ETH
 * deposit: the calldata of the depositor's own L1 transaction, which the
 * mapping proves. `parseCalldataInstructions` reads that `data` field as plain
 * UTF-8 and splits it on `&` — it is a query string, not an ABI-encoded call:
 *
 *     swap_to=hive:alice&asset_out=hbd&destination_chain=HIVE&min_amount_out=12345
 *
 * which is why this route is a plain transfer to the vault and NOT the
 * `MagiDeposit.deposit(recipient)` call the deposit page uses. That call is an
 * ABI-encoded contract call; its calldata would parse as one meaningless
 * instruction and the swap would never run.
 *
 * Three rules come from the contract rather than from taste, and getting any
 * of them wrong silently turns a swap into a plain deposit:
 *
 *  - `min_amount_out` is REQUIRED. routeDeposit runs a swap only with one and
 *    otherwise credits the deposit in its own asset (RP-8: "a swap runs at the
 *    moment the map lands, which any mapper picks. Without the depositor's
 *    min_amount_out that timing could be used to trade against the swap").
 *  - the key is `asset_out`, not the BTC route's `swap_asset_out`.
 *  - `swap_to` must be a Magi identity. A destination that is not one is
 *    IGNORED and the deposit stays with the depositor (A5) — the calldata is
 *    depositor-signed and final, so the contract will not refuse the map and
 *    strand the ETH on L1. It therefore has to be right before signing.
 *
 * USDC cannot take the CALLDATA route: an ERC-20 Transfer carries no
 * depositor-signed intent. It takes the other channel instead —
 * `MagiDeposit.depositToken(token, amount, recipient)` with the instructions in
 * that `recipient` argument, which the depositor signs as part of their own
 * call (EXPLICIT-1); never "deposit first, then swap on Magi" (owner 12-02).
 * account-mapping PR #35 taught the bridge to read it, and mainnet has run that
 * build since 2026-12-06.
 *
 * The two channels take the SAME grammar and differ in exactly one way, which
 * is why they share this builder rather than growing a second copy:
 *
 *  - calldata is unbounded, so an Ethereum payout can name a full
 *    `did:pkh:eip155:1:` DID.
 *  - the deposit recipient is capped at `MaxDepositRecipientLen` = 128 bytes,
 *    which mirrors MagiDeposit's own Solidity bound. A payout spelled as a full
 *    DID needs 135 bytes and CANNOT BE SENT; the bare `0x` address needs 118
 *    and fits, and the contract's `namedIdentity` re-derives the checksummed
 *    DID from it. So that channel names the bare address, and the cap is
 *    enforced here rather than discovered by a reverting deposit.
 */
import { validate as validateBtcAddr, Network as BtcNetwork } from 'bitcoin-address-validation';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
import { hasPositiveMinAmountOut } from '$lib/sendswap/utils/minAmountOut';
import { getDidFromUsername } from '$lib/getAccountName';
import { hiveRegex } from '$lib/auth/validateHiveUsername';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { toChainUnits } from '$lib/currency/chainAmount';
import { EVM_MIN_ETH_DEPOSIT_WEI } from '$lib/constants';
import { isVscTestnet } from '../../../client';
import {
	ALTERA_FEE_BENEFICIARY,
	ALTERA_FEE_BPS,
	applyAlteraFeeBig,
	swapPaysAlteraFee
} from '$lib/magiTransactions/hive/vscOperations/swap';

/**
 * Whether `amountEth` (ETH, as typed) reaches the bridge's minimum deposit. The
 * bridge never acts on a smaller transfer to the vault (DUST-1: not mapped), so
 * it would be neither swapped nor sent back: it must not be sent at all.
 */
export function meetsEthDepositMinimum(amountEth: string): boolean {
	try {
		return (
			BigInt(toChainUnits(new CoinAmount(amountEth || '0', Coin.eth))) >=
			BigInt(EVM_MIN_ETH_DEPOSIT_WEI)
		);
	} catch {
		return false;
	}
}

/** The minimum as text, e.g. "0.001 ETH". */
export const ETH_DEPOSIT_MINIMUM_TEXT = `${EVM_MIN_ETH_DEPOSIT_WEI / 1e18} ETH`;

/**
 * Whether `amountUsdc` (USDC, as typed) reaches the bridge's minimum. Below it
 * a deposit is not credited and stays in the vault (DUST-1) — neither swapped
 * nor sent back — so it must not be signed at all.
 *
 * Unlike ETH's, this minimum is read from the bridge rather than being a
 * constant, so the caller passes it in (`evmMinDeposit.usdc`). `null` means it
 * has not been read yet: that is not a reason to block, and the deposit path
 * checks the amount again against fresh numbers before anything is signed.
 */
export function meetsUsdcDepositMinimum(amountUsdc: string, minChainUnits: number | null): boolean {
	if (minChainUnits == null) return true;
	try {
		return (
			BigInt(toChainUnits(new CoinAmount(amountUsdc || '0', Coin.usdc))) >= BigInt(minChainUnits)
		);
	} catch {
		return false;
	}
}

/** That minimum as text, e.g. "1 USDC". */
export function usdcDepositMinimumText(minChainUnits: number | null): string {
	if (minChainUnits == null) return '';
	return `${minChainUnits / 10 ** Coin.usdc.decimalPlaces} ${Coin.usdc.label}`;
}

/** The contract's cap on the instruction list; over it, parsing is skipped
 *  entirely and the depositor is credited (MaxDepositInstructions = 16). */
export const MAX_DEPOSIT_INSTRUCTIONS = 16;

/** `hiveRegex` has no trailing `$` — fine for an HTML `pattern=`, which anchors
 *  both ends, but it has to be anchored to reject a trailing "!" here. */
const HIVE_NAME = new RegExp(`${hiveRegex}$`);

/** Which of the bridge's two instruction channels the string will travel in.
 *  `calldata` = a native-ETH transfer's `data`; `deposit_recipient` =
 *  MagiDeposit.depositToken's `recipient` argument, used by USDC. */
export type EvmInstructionChannel = 'calldata' | 'deposit_recipient';

/** MagiDeposit's own bound on the recipient string, mirrored from the
 *  contract (`constants.MaxDepositRecipientLen`). A longer one is refused by
 *  `parseDepositLog` and the deposit is never routed. */
export const MAX_DEPOSIT_RECIPIENT_BYTES = 128;

/** MagiDepositV2's bound (account-mapping l1-deposit/MagiDepositV2.sol,
 *  `constants.MaxDepositRecipientLenV2`): room for a swap with the OsaSwap fee
 *  for every receiver. The bridge names its address (`depositAddressV2`) only
 *  once its code is attested. */
export const MAX_DEPOSIT_RECIPIENT_BYTES_V2 = 256;

export type EvmSwapInstructionInput = {
	/** The receiver, as typed: a Hive name, a Magi DID, or a 0x address. */
	recipient?: string;
	/** The INPUT coin's value. A swap into the same asset on the same chain is
	 *  not a swap; which asset that is depends on what is being paid with. */
	fromCoin?: string;
	/** Which channel carries the string. Decides the Ethereum-payout spelling
	 *  and whether the 128-byte bound applies. */
	channel?: EvmInstructionChannel;
	/** The output coin's value, which becomes `asset_out`. */
	toCoin: string;
	/** The network the output settles on, which becomes `destination_chain`. */
	toNetwork: string;
	/** The quote's floor in the output's smallest units, before the OsaSwap
	 *  fee (the builder takes the fee off, as `buildRouterInstruction` does).
	 *  Required. */
	minAmountOut?: string;
	/** The deposit contract's bound on the `deposit_recipient` channel:
	 *  `MAX_DEPOSIT_RECIPIENT_BYTES` for MagiDeposit (the default),
	 *  `MAX_DEPOSIT_RECIPIENT_BYTES_V2` for MagiDepositV2. */
	recipientCap?: number;
	/** The most a payout on Bitcoin or Ethereum may pay in fees (payoutFeeLimit):
	 *  sats, or wei of gas. A bridge from before max_fee ignores it. */
	payoutMaxFee?: string | null;
	/**
	 * Deliberately absent: `payout_gas_limit` only applies to an ETH payout on
	 * Ethereum, and this route's input is ETH on Ethereum — the same asset on
	 * the same chain is not a swap and is refused above. The BTC route carries
	 * one because BTC to ETH is a real pair.
	 */
};

export type EvmSwapInstruction =
	| { ok: true; instruction: string; recipient: string; paysAlteraFee: boolean }
	| { ok: false; error: string };

/**
 * Build the calldata for a swap paid with ETH from Ethereum, or say why it
 * cannot be built. The string is UTF-8, to be sent as the transaction's `data`.
 */
export function buildEvmSwapInstruction(input: EvmSwapInstructionInput): EvmSwapInstruction {
	const fromCoin = input.fromCoin ?? Coin.eth.value;
	const channel: EvmInstructionChannel = input.channel ?? 'calldata';
	const payLabel = fromCoin === Coin.usdc.value ? Coin.usdc.label : Coin.eth.label;
	// The same asset on the same chain is not a swap. Which asset that is
	// depends on what is being paid with: USDC into ETH on Ethereum is a real
	// pair and must stay allowed, so this cannot stay hardcoded to ETH.
	if (input.toCoin === fromCoin && input.toNetwork === Network.ethMainnet.value) {
		return {
			ok: false,
			error: `Pick something other than ${payLabel} on Ethereum to swap into.`
		};
	}

	let destinationChain: string;
	if (input.toNetwork === Network.hiveMainnet.value) {
		destinationChain = 'HIVE';
	} else if (input.toNetwork === Network.ethMainnet.value) {
		// ⚠️ Not on the deposit channel. The only Ethereum payout a USDC input
		// can ask for is ETH (USDC into USDC is the same-asset case above), and
		// an ETH payout wants `payout_gas_limit` — the BTC route sets one, and a
		// payout to an address that has never been seen mines status 0 without
		// it. The budget cannot carry both: the bare-address instruction is
		// already 118 of the 128 bytes and `&payout_gas_limit=25200` needs 23
		// more. Refused here with the reason rather than sent as a swap whose
		// payout can silently fail on L1.
		if (channel === 'deposit_recipient') {
			return {
				ok: false,
				error: `A swap paid with ${payLabel} from Ethereum can settle on Magi or Hive, not back on Ethereum.`
			};
		}
		destinationChain = 'ETH';
	} else if (input.toNetwork === Network.magi.value) {
		// Settling on Magi names MAGI rather than leaving the key out. The
		// router upper-cases the value and normalizes "MAGI" to empty before
		// every swap path (dex-router-v2 `validateInstruction`, called from both
		// `execute` and `swap_drawn`), so naming it behaves exactly as an absent
		// key does today, and the bridge passes the value straight through
		// without reading it (evm-mapping-contract `routeDeposit`). After the
		// bridge update a swap from Ethereum carrying NO destination_chain is
		// refunded instead of swapped, so the key has to be there — and an
		// absent key cannot be told apart from a lost one.
		destinationChain = 'MAGI';
	} else if (input.toNetwork === Network.btcMainnet.value) {
		// Paid out on Bitcoin by the router through the BTC mapping, to a plain
		// Bitcoin address (evm-mapping f0668ee, owner 12-17). A payout the BTC
		// contract refuses reverts the swap, and the deposit goes back to the
		// sender on Ethereum, never to a Magi balance.
		destinationChain = 'BTC';
	} else {
		return {
			ok: false,
			error: `A swap paid with ${payLabel} can settle on Magi, Hive, Ethereum or Bitcoin.`
		};
	}

	const raw = (input.recipient ?? '').trim().replace(/^@/, '');
	if (!raw) return { ok: false, error: 'Enter a receiver.' };

	let recipient: string;
	if (destinationChain === 'BTC') {
		// A plain address on the Bitcoin network the bridge pairs with (mainnet;
		// testnet3 on the Magi testnet, which pairs with Sepolia): the bridge
		// takes nothing else for a Bitcoin payout (a Hive name, 0x or DID leaves
		// the swap unrun and the deposit goes back), and the BTC contract
		// refuses another network's address.
		if (!validateBtcAddr(raw, isVscTestnet() ? BtcNetwork.testnet : BtcNetwork.mainnet)) {
			return { ok: false, error: 'Enter a Bitcoin address to receive on Bitcoin.' };
		}
		recipient = raw;
	} else if (destinationChain === 'ETH') {
		const addr = raw.replace(/^did:pkh:eip155:1:/i, '');
		if (!/^0x[0-9a-fA-F]{40}$/.test(addr) || /^0x0{40}$/.test(addr)) {
			return { ok: false, error: 'Enter an Ethereum address to receive on Ethereum.' };
		}
		// 118 bytes as a bare address against 135 as a full DID: only the bare
		// form fits the 128-byte deposit recipient, and the contract's
		// `namedIdentity` turns it back into the checksummed DID that reaches
		// the router. Calldata has no such bound, so it keeps the explicit DID.
		recipient =
			channel === 'deposit_recipient'
				? addr.toLowerCase()
				: `did:pkh:eip155:1:${addr.toLowerCase()}`;
	} else {
		const did = getDidFromUsername(raw);
		if (!did || !(did.startsWith('hive:') || did.startsWith('did:pkh:'))) {
			return { ok: false, error: `"${raw}" is not a valid receiver.` };
		}
		// getDidFromUsername prefixes anything, so the name itself is checked:
		// a malformed one is IGNORED by the contract (A5) and the ETH silently
		// stays with the depositor instead of swapping.
		if (did.startsWith('hive:') && !HIVE_NAME.test(did.slice('hive:'.length))) {
			return { ok: false, error: `"${raw}" is not a valid Hive account name.` };
		}
		if (destinationChain === 'HIVE' && !did.startsWith('hive:')) {
			return { ok: false, error: 'Enter a Hive account to receive on Hive.' };
		}
		recipient = did;
	}

	const min = (input.minAmountOut ?? '').trim();
	if (!hasPositiveMinAmountOut(min)) {
		return {
			ok: false,
			error: 'The quote is not ready yet: wait for the minimum amount received, then try again.'
		};
	}

	// Built by hand rather than with URLSearchParams: the bridge splits the raw
	// bytes on "&" and reads each part as `key=value`, so percent-encoding a
	// value would be stored and compared encoded. The pieces here are a DID, a
	// coin value, a chain name and digits — none can contain "&" or "=".
	// The bridge reads one-letter keys as the long ones (EXPLICIT-1 / D1,
	// `expandInstructionKey`, on both the ETH and the USDC path). The bounded
	// deposit channel needs them when the long form does not fit: a Bitcoin
	// payout to a 62-character taproot address is 128 bytes before the floor's
	// digits, and a payout on Magi to an EVM account (its full DID) is 124 plus
	// the floor's digits. Everything that fits keeps the long keys.
	//
	// AFFILIATE-HBD-1: the OsaSwap fee rides along as beneficiary/ref_bps (b/r).
	// The bridge passes them on to the router, which takes the fee once at the
	// HBD point and checks min_amount_out after it, so the floor comes down by
	// the same bps. A bridge from before the fee reads neither key.
	const cap = input.recipientCap ?? MAX_DEPOSIT_RECIPIENT_BYTES;
	const byteLen = (p: string[]) => new TextEncoder().encode(p.join('&')).length;
	const fits = (p: string[]) => channel !== 'deposit_recipient' || byteLen(p) <= cap;
	const maxFee =
		destinationChain === 'BTC' || destinationChain === 'ETH' ? input.payoutMaxFee : null;
	const assemble = (withFee: boolean): string[] => {
		const m = withFee ? applyAlteraFeeBig(BigInt(min)).toString() : min;
		const long = [
			`swap_to=${recipient}`,
			`asset_out=${input.toCoin}`,
			`min_amount_out=${m}`,
			`destination_chain=${destinationChain}`,
			...(maxFee ? [`max_fee=${maxFee}`] : []),
			...(withFee ? [`beneficiary=${ALTERA_FEE_BENEFICIARY}`, `ref_bps=${ALTERA_FEE_BPS}`] : [])
		];
		const short = channel === 'deposit_recipient' && (destinationChain === 'BTC' || !fits(long));
		if (!short) return long;
		return [
			`s=${recipient}`,
			`a=${input.toCoin}`,
			`m=${m}`,
			`c=${destinationChain}`,
			...(maxFee ? [`f=${maxFee}`] : []),
			...(withFee ? [`b=${ALTERA_FEE_BENEFICIARY}`, `r=${ALTERA_FEE_BPS}`] : [])
		];
	};
	let paysAlteraFee = swapPaysAlteraFee();
	let parts = assemble(paysAlteraFee);
	// Only where the bridge has no MagiDepositV2 yet (it names one once attested,
	// and OsaSwap then uses it): a swap whose fee does not fit MagiDeposit's 128
	// bytes goes as it went before the fee, rather than not at all.
	if (paysAlteraFee && !fits(parts) && cap <= MAX_DEPOSIT_RECIPIENT_BYTES) {
		paysAlteraFee = false;
		parts = assemble(false);
	}
	if (parts.length > MAX_DEPOSIT_INSTRUCTIONS) {
		// Unreachable with today's fields; the cap is the contract's, so the
		// check belongs here rather than in a comment.
		return { ok: false, error: 'Too many swap instructions for the bridge to read.' };
	}
	const instruction = parts.join('&');
	// The deposit channel's hard bound. Over it the Deposit log is refused
	// outright (`parseDepositLog`), so the USDC would arrive unrouted rather
	// than swapped — refuse before signing instead.
	if (channel === 'deposit_recipient') {
		const bytes = new TextEncoder().encode(instruction).length;
		if (bytes > cap) {
			return {
				ok: false,
				error:
					`Too long for a ${payLabel} deposit (${bytes} of ${cap} bytes). ` +
					`Send to a Hive username instead.`
			};
		}
	}
	return { ok: true, instruction, recipient, paysAlteraFee };
}
