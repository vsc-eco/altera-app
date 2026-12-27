import { Coin, Network } from '$lib/sendswap/utils/sendOptions';
import { verifiedBtcDepositAddress } from './depositAddress';
import { hasPositiveMinAmountOut } from '$lib/sendswap/utils/minAmountOut';
import { getDidFromUsername } from '$lib/getAccountName';
import { ETH_ADDRESS_WRONG, isEthAddress } from '$lib/sendswap/utils/magiRecipient';
import {
	BTC_SENDER_REFUNDS_ACTIVE,
	DEPOSIT_SWAP_REFUNDS_ACTIVE,
	MIN_BTC_DEPOSIT_SWAP_SATS
} from '$lib/constants';
import {
	ALTERA_FEE_BENEFICIARY,
	ALTERA_FEE_BPS,
	applyAlteraFeeBig,
	swapPaysAlteraFee
} from '$lib/magiTransactions/hive/vscOperations/swap';

/**
 * Swaps paid with Bitcoin from the user's own wallet (Leather, Xverse, ...).
 *
 * Bitcoin on L1 is not on Magi yet, so there is no Magi transaction to sign.
 * The swap goes through a deposit address instead, the way the QuickSwap card
 * does it: the mapping bot returns an address bound to a swap instruction, the
 * user sends BTC there, and the BTC mapping contract runs the swap through the
 * DEX router when the deposit is mapped.
 */

/** The swap side of a BTC deposit instruction, as the user entered it. */
export type BtcSwapInstructionInput = {
	/** Hive name (`name`, `@name`, `hive:name`), DID, or BTC/EVM address. */
	recipient: string | undefined;
	/** Coin value of the swap output (`hbd`, `hive`, a custom token symbol). */
	toCoin: string;
	/** Network value the output settles on. */
	toNetwork: string;
	/** The BTC amount, in sats (refused below MIN_BTC_DEPOSIT_SWAP_SATS). */
	amountSats?: number;
	/**
	 * Where the BTC goes back if the swap does not complete: the sender's own
	 * hive: account or Bitcoin address (never a third party).
	 */
	refundTo?: string;
	/** Smallest output accepted, in the output asset's smallest units. */
	minAmountOut?: string;
	/** Defaults to DEPOSIT_SWAP_REFUNDS_ACTIVE (tests set it). */
	refundsActive?: boolean;
	/**
	 * Defaults to BTC_SENDER_REFUNDS_ACTIVE (tests set it): the contract refunds
	 * the address that sent the BTC, so refund_to is optional and the swap can be
	 * paid out on Ethereum.
	 */
	senderRefunds?: boolean;
	/** An ETH payout's Ethereum gas limit (ethPayoutGasLimit), when estimated. */
	payoutGasLimit?: number | null;
	/** The most an Ethereum payout may pay for gas, in wei (payoutFeeLimit). The
	 *  payout comes an hour or more after this is signed for. A contract from
	 *  before max_fee ignores it. */
	payoutMaxFee?: string | null;
	/**
	 * Which Bitcoin network this instruction is for, so a refund address on the
	 * other one is caught here instead of at the mapping bot. Omitted: unchecked.
	 */
	testnet?: boolean;
};

export type BtcSwapInstruction =
	| { ok: true; instruction: string; recipient: string }
	| { ok: false; error: string };

/** bech32/bech32m human-readable parts, by network. */
const BECH32_HRP: Record<string, 'mainnet' | 'testnet'> = {
	bc: 'mainnet',
	tb: 'testnet',
	bcrt: 'testnet'
};
/** base58check leading characters (version byte), by network. */
const BASE58_FIRST: Record<string, 'mainnet' | 'testnet'> = {
	'1': 'mainnet',
	'3': 'mainnet',
	m: 'testnet',
	n: 'testnet',
	'2': 'testnet'
};
const BASE58_BODY = /^[1-9A-HJ-NP-Za-km-z]{26,35}$/;
const BECH32_BODY = /^[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{6,71}$/;

/**
 * Which Bitcoin network `raw` is an address for, or null when it is not one.
 *
 * Checks the prefix, the charset and the length. A leading-character test alone
 * (the first cut of this accepted anything starting with 1, 2, 3, m or n) let
 * plain typos through as "a Bitcoin address" and could not tell mainnet from
 * testnet, so a wrong-network refund address only failed later at the mapping
 * bot. The bot and the contract remain authoritative (btcutil.DecodeAddress
 * verifies the checksum, which is not worth a dependency here); this only has
 * to stop what the user can still fix in the form.
 */
export function btcAddressNetwork(raw: string | undefined): 'mainnet' | 'testnet' | null {
	const addr = (raw ?? '').trim();
	if (!addr) return null;
	// bech32 is case-insensitive but must not be MIXED case (BIP173).
	if (addr === addr.toLowerCase() || addr === addr.toUpperCase()) {
		const lower = addr.toLowerCase();
		const sep = lower.lastIndexOf('1');
		if (sep > 0 && lower.length >= 14 && lower.length <= 74) {
			const net = BECH32_HRP[lower.slice(0, sep)];
			if (net && BECH32_BODY.test(lower.slice(sep + 1))) return net;
		}
	}
	const net = BASE58_FIRST[addr[0]];
	return net && BASE58_BODY.test(addr) ? net : null;
}

/**
 * Whether a failed Ethereum payout can come back to this Bitcoin address: the
 * router and the EVM bridge name the sender by its Magi identity, which the
 * node derives for P2PKH, P2SH and P2WPKH only (go-vsc-node lib/dids btc.go).
 * P2WPKH is a version-0 bech32 address with a 20-byte program (39 data
 * characters); P2WSH (59) and Taproot (version 1) have none.
 */
export function btcPayoutCanReturnTo(raw: string | undefined): boolean {
	const addr = (raw ?? '').trim();
	if (!btcAddressNetwork(addr)) return false;
	const lower = addr.toLowerCase();
	const sep = lower.lastIndexOf('1');
	if (sep > 0 && BECH32_HRP[lower.slice(0, sep)]) {
		const data = lower.slice(sep + 1);
		return data[0] === 'q' && data.length === 39;
	}
	return true; // base58: P2PKH or P2SH
}

/**
 * Whether the signed-in login already supplies a Bitcoin address the contract
 * can refund to.
 *
 * A `hive:` account or an 0x address is not one: the sender-refunds branch
 * drops it (btcAddressNetwork rejects both), so the instruction carries no
 * `refund_to` at all. That is harmless while the bot proves the sender, which
 * is the primary path — but when the proof races the map or cannot be made,
 * the BTC is HELD for a manual release (RefundNone, btc-mapping refund.go)
 * instead of going home by itself. Such a login can name a fallback by hand.
 */
export function loginHasBtcRefundAddress(loginRefundTo: string | undefined): boolean {
	return !!btcAddressNetwork(loginRefundTo);
}

export type BtcRefundAddressCheck = { ok: true } | { ok: false; reason: string };

/**
 * Check a Bitcoin refund address the user typed, for the field that offers one
 * to a login that has none.
 *
 * Empty is `ok`: the address is OPTIONAL. Left blank the instruction carries no
 * `refund_to` and behaves exactly as it does today, so the field can never make
 * a swap worse than not having it.
 *
 * Typing one is safe in the ordinary case because the PROVEN sender always
 * wins: btc-mapping `mapping.go` (SENDER-REFUND-1) sets the refund target from
 * the proven sending address first and only falls back to the instruction's
 * `refund_to`. A mistyped-but-valid address can therefore only matter in the
 * branch that today means "held for a manual release" — which is the branch
 * this field exists to fix.
 *
 * The Ethereum rule is not cosmetic. For a payout that settles asynchronously
 * (anything but Magi or Hive — `settlesSynchronously`) the contract needs the
 * return address to have a Magi identity, which the node derives for P2PKH,
 * P2SH and P2WPKH only. Given a Taproot or P2WSH `refund_to` it declares the
 * swap unusable and sends the BTC straight back instead of swapping, so a
 * Taproot address here would silently turn the swap into a refund. Refused
 * with the reason rather than accepted, since clearing the field is strictly
 * better than that outcome.
 */
export function checkBtcRefundAddress(args: {
	address: string | undefined;
	/** The network the swap OUTPUT settles on (txState.to.network.value). */
	toNetwork: string;
	testnet: boolean;
}): BtcRefundAddressCheck {
	const addr = (args.address ?? '').trim();
	if (!addr) return { ok: true };

	const net = btcAddressNetwork(addr);
	if (!net) {
		return {
			ok: false,
			reason: args.testnet
				? 'That is not a Bitcoin testnet address.'
				: 'That is not a Bitcoin address. It starts with 1, 3 or bc1.'
		};
	}
	const want = args.testnet ? 'testnet' : 'mainnet';
	if (net !== want) {
		return {
			ok: false,
			reason: `That address is for Bitcoin ${net}, but this swap is on ${want}.`
		};
	}
	// Mirrors the builder's own refusal, so the user reads it while typing
	// rather than on the dead deposit step.
	if (args.toNetwork === Network.ethMainnet.value && !btcPayoutCanReturnTo(addr)) {
		return {
			ok: false,
			reason:
				'A payout on Ethereum can only come back to an address starting with 1, 3 or bc1q - not a bc1p (Taproot) one.'
		};
	}
	return { ok: true };
}

/**
 * Whether `min_amount_out` is one the mapping-bot instruction will take: a
 * positive integer in the output asset's smallest units.
 *
 * Deliberately NOT `hasQuoteMinimum` (vscOperations/swap.ts), which counts a
 * minimum of 0 as a quote ("a dust swap is still a quote"). Both refund
 * branches below refuse 0, because `min_amount_out=0` lets the router fill at
 * any price an hour later, when the deposit has its confirmations — which is
 * the whole thing a refundable deposit swap is protecting. A UI that gates the
 * deposit route must therefore ask THIS, not that, or it waves a dust swap
 * through to a deposit step that then refuses to issue an address.
 */
export function hasBtcSwapMinAmountOut(min: string | undefined | null): boolean {
	return hasPositiveMinAmountOut(min);
}

/**
 * Build the mapping-bot instruction for a BTC deposit swap.
 *
 * Same keys and encoding as the QuickSwap card: `swap_to`, `swap_asset_out`,
 * and `destination_chain=HIVE` when the output settles on Hive. A Magi
 * destination leaves `destination_chain` out, which the router treats as Magi.
 * The contract refuses a BTC destination and any `swap_to` that is not a user
 * address, so both are rejected here before an address is requested.
 */
export function buildBtcSwapInstruction(input: BtcSwapInstructionInput): BtcSwapInstruction {
	if (input.toCoin === Coin.btc.value) {
		return { ok: false, error: 'Pick a coin other than BTC to swap into.' };
	}

	const senderRefunds = input.senderRefunds ?? BTC_SENDER_REFUNDS_ACTIVE;
	let destinationChain: string | undefined;
	if (input.toNetwork === Network.hiveMainnet.value) {
		destinationChain = 'HIVE';
	} else if (input.toNetwork === Network.ethMainnet.value && senderRefunds) {
		if (input.toCoin !== Coin.eth.value && input.toCoin !== Coin.usdc.value) {
			return { ok: false, error: 'On Ethereum a swap paid with Bitcoin pays ETH or USDC.' };
		}
		destinationChain = 'ETH';
	} else if (input.toNetwork !== Network.magi.value) {
		return {
			ok: false,
			error: senderRefunds
				? 'A swap paid with Bitcoin can settle on Magi, Hive or Ethereum.'
				: 'A swap paid with Bitcoin can settle on Magi or Hive only.'
		};
	}

	const raw = (input.recipient ?? '').trim().replace(/^@/, '');
	if (!raw) {
		return { ok: false, error: 'Enter a receiver.' };
	}
	if (destinationChain === 'ETH') {
		// The BTC contract pays a user identity: an Ethereum address as its DID,
		// which the router pays at the address.
		const addr = raw.replace(/^did:pkh:eip155:1:/i, '');
		if (!isEthAddress(addr) || /^0x0{40}$/.test(addr)) {
			return { ok: false, error: ETH_ADDRESS_WRONG };
		}
		return finishBtcSwapInstruction(
			input,
			`did:pkh:eip155:1:${addr.toLowerCase()}`,
			destinationChain,
			senderRefunds
		);
	}
	const recipient = getDidFromUsername(raw);
	if (!recipient || !(recipient.startsWith('hive:') || recipient.startsWith('did:pkh:'))) {
		return { ok: false, error: `"${raw}" is not a valid receiver.` };
	}
	if (destinationChain === 'HIVE' && !recipient.startsWith('hive:')) {
		return { ok: false, error: 'Enter a Hive account to receive on Hive.' };
	}

	return finishBtcSwapInstruction(input, recipient, destinationChain, senderRefunds);
}

/**
 * The smallest BTC a swap may be paid with, as a decimal string.
 *
 * A SECOND floor, well above the bridge's own deposit minimum (1,000 sats):
 * a swap that does not complete is refunded on Bitcoin with the miner fee
 * taken out of it, so anything smaller could not pay its own way home.
 * Exported because the screens have to refuse it where the user can still do
 * something about it — by the time the builder says no, the deposit dialog is
 * already open and promising an address.
 */
export const BTC_SWAP_MINIMUM_BTC = `${MIN_BTC_DEPOSIT_SWAP_SATS / 1e8}`;
export const BTC_SWAP_MINIMUM_MESSAGE = `A swap paid with Bitcoin needs at least ${BTC_SWAP_MINIMUM_BTC} BTC, so a refund can always cover its network fee.`;

/** Whether `sats` clears that floor. */
export function meetsBtcSwapMinimum(sats: number): boolean {
	return sats >= MIN_BTC_DEPOSIT_SWAP_SATS;
}

/**
 * AFFILIATE-HBD-1: the OsaSwap fee on a swap paid with Bitcoin. The BTC contract
 * passes `beneficiary`/`ref_bps` on to the router, which takes the fee once, at
 * the HBD point, and checks `min_amount_out` after it, so the floor comes down
 * by the same bps, as `buildRouterInstruction` does for a swap on Magi. A
 * contract from before the fee reads neither key and runs the swap without it.
 */
function withAlteraFee(params: URLSearchParams): void {
	if (!swapPaysAlteraFee()) return;
	const min = params.get('min_amount_out');
	if (min) params.set('min_amount_out', applyAlteraFeeBig(BigInt(min)).toString());
	params.set('beneficiary', ALTERA_FEE_BENEFICIARY);
	params.set('ref_bps', String(ALTERA_FEE_BPS));
}

function finishBtcSwapInstruction(
	input: BtcSwapInstructionInput,
	recipient: string,
	destinationChain: string | undefined,
	senderRefunds: boolean
): BtcSwapInstruction {
	if (input.amountSats !== undefined && !meetsBtcSwapMinimum(input.amountSats)) {
		return { ok: false, error: BTC_SWAP_MINIMUM_MESSAGE };
	}

	const params = new URLSearchParams({ swap_to: recipient, swap_asset_out: input.toCoin });
	if (destinationChain) params.set('destination_chain', destinationChain);
	if (destinationChain === 'ETH' && input.toCoin === Coin.eth.value && input.payoutGasLimit) {
		params.set('payout_gas_limit', String(input.payoutGasLimit));
	}
	if (destinationChain === 'ETH' && input.payoutMaxFee) params.set('max_fee', input.payoutMaxFee);

	if (senderRefunds) {
		// The contract refunds the address that sent the BTC (the mapping bot
		// proves it before the map; the mainnet bot takes these instructions, 12-01
		// probe): no refund address to give, and a hive: one would not be used. A
		// Bitcoin wallet login's own address still goes along, as a fallback when
		// the sending transaction cannot be proven.
		const refundTo = (input.refundTo ?? '').trim();
		const refundNetwork = btcAddressNetwork(refundTo);
		if (
			refundNetwork &&
			(input.testnet === undefined || refundNetwork === (input.testnet ? 'testnet' : 'mainnet'))
		) {
			// An Ethereum payout that fails is swapped back to BTC and paid to the
			// sender, named by its Magi identity, which exists only for P2PKH, P2SH
			// and P2WPKH: from Taproot or P2WSH the contract refunds the BTC at once
			// instead of swapping (btc-mapping mapping.go, magiNamesBtcAddress).
			if (destinationChain === 'ETH' && !btcPayoutCanReturnTo(refundTo)) {
				return {
					ok: false,
					error:
						'A payout on Ethereum needs a Bitcoin address starting with 1, 3 or bc1q (not bc1p Taproot) to come back to if it fails: send from one of those.'
				};
			}
			params.set('refund_to', refundTo);
		}
		const min = (input.minAmountOut ?? '').trim();
		if (!hasBtcSwapMinAmountOut(min)) {
			return {
				ok: false,
				error: 'The quote is not ready yet: wait for the minimum amount received, then try again.'
			};
		}
		params.set('min_amount_out', min);
		withAlteraFee(params);
		return { ok: true, instruction: params.toString(), recipient };
	}

	if (input.refundsActive ?? DEPOSIT_SWAP_REFUNDS_ACTIVE) {
		// The contract sends a swap that does not complete back to refund_to; a
		// payout on Magi or Hive settles in the swap itself, so a Bitcoin refund
		// address is enough (the mapping bot and the contract apply the same rule).
		const refundTo = (input.refundTo ?? '').trim();
		const hiveRefund = refundTo.startsWith('hive:');
		const refundNetwork = hiveRefund ? null : btcAddressNetwork(refundTo);
		if (!hiveRefund && !refundNetwork) {
			return {
				ok: false,
				error: 'Connect a Bitcoin wallet to swap BTC.'
			};
		}
		if (
			refundNetwork &&
			input.testnet !== undefined &&
			refundNetwork !== (input.testnet ? 'testnet' : 'mainnet')
		) {
			return {
				ok: false,
				error: `That refund address is for Bitcoin ${refundNetwork}, but this swap is on ${
					input.testnet ? 'testnet' : 'mainnet'
				}.`
			};
		}
		params.set('refund_to', refundTo);
		// Without a minimum the swap runs at whatever price it finds an hour later
		// (the deposit needs its confirmations first): never issue an address
		// without one.
		const min = (input.minAmountOut ?? '').trim();
		if (!hasBtcSwapMinAmountOut(min)) {
			return {
				ok: false,
				error: 'The quote is not ready yet: wait for the minimum amount received, then try again.'
			};
		}
		params.set('min_amount_out', min);
	}
	withAlteraFee(params);
	return { ok: true, instruction: params.toString(), recipient };
}

/**
 * Ask the mapping bot (through OsaSwap's same-origin proxy) for the deposit
 * address bound to `instruction` (a swap, or deposit_to=<account>). It is
 * returned only when it is the BTC contract's own address for that instruction
 * (verifiedBtcDepositAddress). Throws a readable Error on any failure.
 */
export async function requestBtcSwapDepositAddress(
	instruction: string,
	network: 'mainnet' | 'testnet',
	fetchImpl: typeof fetch = fetch
): Promise<string> {
	const res = await fetchImpl('/api/mapping-bot', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ instruction, network })
	});
	if (!res.ok) {
		const text = await res.text();
		throw new Error(`Mapping bot error (${res.status}): ${text}`);
	}
	const { address } = (await res.json()) as { address?: string };
	if (!address) throw new Error('Mapping bot returned no address');
	return verifiedBtcDepositAddress(instruction, address, network);
}

/**
 * True when `name` is the connected Hive account itself (`callerDid`
 * hive:<name>): it signed in, so Hive has it, and asking the Hive nodes again
 * only adds a way to refuse when they are slow.
 */
export function isOwnHiveAccount(name: string, callerDid: string | undefined | null): boolean {
	if (!callerDid?.startsWith('hive:')) return false;
	const bare = (s: string) =>
		s
			.trim()
			.replace(/^hive:/, '')
			.replace(/^@/, '')
			.toLowerCase();
	return bare(name) !== '' && bare(name) === bare(callerDid);
}

/**
 * Whether a Hive account exists. A payout to a name Hive has no account for
 * fails at the gateway and holds every Hive withdrawal behind it (NEW-GW-2), so
 * an address is never issued for one.
 *
 * Every listed Hive node is asked (5 s each, all at once), and the
 * answer is the one at least two of them give with fewer saying otherwise (one
 * when only one node is listed, as on the testnet). One node alone used to
 * decide, and a wrong or lagging one could take a typo for an account. Throws when Hive cannot be asked
 * or the nodes do not agree. `getAccounts`: the caller's own single source.
 */
export async function hiveAccountExists(
	name: string,
	getAccounts?: (names: string[]) => Promise<unknown[]>
): Promise<boolean> {
	const bare = name.replace(/^hive:/, '').replace(/^@/, '');
	if (getAccounts) {
		const found = await getAccounts([bare]);
		return Array.isArray(found) && found.length > 0;
	}
	const { hiveAccountAnswers } = await import('$lib/magiTransactions/dhive');
	const { asked, answers } = await hiveAccountAnswers(
		bare,
		(got, open, n) => accountVerdict(got, open, n) !== null
	);
	const v = accountVerdict(answers, 0, asked);
	if (v === null) throw new Error(`The Hive nodes did not agree whether ${bare} exists.`);
	return v;
}

/**
 * The agreed answer, or null while there is none: at least two nodes (one when
 * only one is listed) and more than the others could still say, counting every
 * node not yet answered (`open`) as the other side.
 */
export function accountVerdict(answers: boolean[], open: number, asked: number): boolean | null {
	const need = Math.min(2, asked);
	const yes = answers.filter(Boolean).length;
	const no = answers.length - yes;
	if (need > 0 && yes >= need && yes > no + open) return true;
	if (need > 0 && no >= need && no > yes + open) return false;
	return null;
}
