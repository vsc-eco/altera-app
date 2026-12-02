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
 * USDC cannot take this route: an ERC-20 Transfer carries no depositor-signed
 * intent. A USDC swap from Ethereum goes through MagiDeposit.depositToken with
 * the instructions in its recipient, once the bridge reads them there
 * (EXPLICIT-1); never "deposit first, then swap on Magi" (owner 12-02).
 */
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
import { hasPositiveMinAmountOut } from '$lib/sendswap/utils/minAmountOut';
import { getDidFromUsername } from '$lib/getAccountName';
import { hiveRegex } from '$lib/auth/validateHiveUsername';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { toChainUnits } from '$lib/currency/chainAmount';
import { EVM_MIN_ETH_DEPOSIT_WEI } from '$lib/constants';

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

/** The contract's cap on the instruction list; over it, parsing is skipped
 *  entirely and the depositor is credited (MaxDepositInstructions = 16). */
export const MAX_DEPOSIT_INSTRUCTIONS = 16;

/** `hiveRegex` has no trailing `$` — fine for an HTML `pattern=`, which anchors
 *  both ends, but it has to be anchored to reject a trailing "!" here. */
const HIVE_NAME = new RegExp(`${hiveRegex}$`);

export type EvmSwapInstructionInput = {
	/** The receiver, as typed: a Hive name, a Magi DID, or a 0x address. */
	recipient?: string;
	/** The output coin's value, which becomes `asset_out`. */
	toCoin: string;
	/** The network the output settles on, which becomes `destination_chain`. */
	toNetwork: string;
	/** The quote's floor in the output's smallest units. Required. */
	minAmountOut?: string;
	/**
	 * Deliberately absent: `payout_gas_limit` only applies to an ETH payout on
	 * Ethereum, and this route's input is ETH on Ethereum — the same asset on
	 * the same chain is not a swap and is refused above. The BTC route carries
	 * one because BTC to ETH is a real pair.
	 */
};

export type EvmSwapInstruction =
	| { ok: true; instruction: string; recipient: string }
	| { ok: false; error: string };

/**
 * Build the calldata for a swap paid with ETH from Ethereum, or say why it
 * cannot be built. The string is UTF-8, to be sent as the transaction's `data`.
 */
export function buildEvmSwapInstruction(input: EvmSwapInstructionInput): EvmSwapInstruction {
	if (input.toCoin === Coin.eth.value && input.toNetwork === Network.ethMainnet.value) {
		return { ok: false, error: 'Pick something other than ETH on Ethereum to swap into.' };
	}

	let destinationChain: string;
	if (input.toNetwork === Network.hiveMainnet.value) {
		destinationChain = 'HIVE';
	} else if (input.toNetwork === Network.ethMainnet.value) {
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
		// The router pays out on Bitcoin only with a Bitcoin return address for
		// the sender, and an Ethereum sender has none the BTC contract can name.
		return { ok: false, error: 'A swap paid with ETH can settle on Magi, Hive or Ethereum.' };
	} else {
		return { ok: false, error: 'A swap paid with ETH can settle on Magi, Hive or Ethereum.' };
	}

	const raw = (input.recipient ?? '').trim().replace(/^@/, '');
	if (!raw) return { ok: false, error: 'Enter a receiver.' };

	let recipient: string;
	if (destinationChain === 'ETH') {
		const addr = raw.replace(/^did:pkh:eip155:1:/i, '');
		if (!/^0x[0-9a-fA-F]{40}$/.test(addr) || /^0x0{40}$/.test(addr)) {
			return { ok: false, error: 'Enter an Ethereum address to receive on Ethereum.' };
		}
		recipient = `did:pkh:eip155:1:${addr.toLowerCase()}`;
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
	const parts = [
		`swap_to=${recipient}`,
		`asset_out=${input.toCoin}`,
		`min_amount_out=${min}`,
		`destination_chain=${destinationChain}`
	];
	if (parts.length > MAX_DEPOSIT_INSTRUCTIONS) {
		// Unreachable with today's fields; the cap is the contract's, so the
		// check belongs here rather than in a comment.
		return { ok: false, error: 'Too many swap instructions for the bridge to read.' };
	}
	return { ok: true, instruction: parts.join('&'), recipient };
}
