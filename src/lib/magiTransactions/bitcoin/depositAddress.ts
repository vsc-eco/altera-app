/**
 * The BTC deposit address is checked against the BTC contract's own vault keys.
 *
 * ALTERA-BTC-BOT-SINGLE-SOURCE-1: every BTC deposit and BTC-paid swap address
 * was the mapping bot's reply, shown as given. A hostile bot, or its host,
 * could hand out its own address. The address is now re-derived the way the
 * contract derives the addresses it credits (btc-mapping-contract
 * mapping/init.go depositAddressGenerations + utils.go
 * createP2WSHAddressWithBackup) from the vault keys nodes of two operators
 * agree on (readAgreed), and any other address is refused.
 */
import { hexToBytes, sha256 } from 'viem';
import { toBech32 } from 'bitcoinjs-lib/src/address';
import { BTC_MAPPING_CONTRACT_ID } from '$lib/constants';
import { readAgreed } from '$lib/nodeSelection/agreedRead';

/** The backup path's relative timelock (constants.go BackupCSVBlocks /
 *  TestnetBackupCSVBlocks) and the address prefix, by Bitcoin network. */
export const BTC_DEPOSIT_NETWORK = {
	mainnet: { csvBlocks: 4320, hrp: 'bc' },
	testnet: { csvBlocks: 2, hrp: 'tb' }
} as const;
export type BtcDepositNetwork = keyof typeof BTC_DEPOSIT_NETWORK;

/** A vault generation's key pair. */
export type VaultKeys = { generation: number; primary: Uint8Array; backup: Uint8Array };

const VAULT_ENTRY_SIZE = 91; // types.go VaultEntrySize
// isFundHoldingStatus (vault_lifecycle.go): Active, Retiring, Draining, Inactive.
const CREDITED_STATUSES = new Set([1, 2, 3, 4]);

/**
 * The key pairs whose addresses the contract credits, as
 * depositAddressGenerations lists them: every generation still holding funds
 * (the active one first), or, on a contract with no vault list yet, the
 * single registered pair ("pubkey"/"backupkey").
 */
export function creditedVaultKeys(state: {
	v: string | null;
	pubkey: string | null;
	backupkey: string | null;
	va: string | null;
}): VaultKeys[] {
	const blob = hexToBytesOrEmpty(state.v);
	if (blob.length % VAULT_ENTRY_SIZE !== 0) throw new Error('vault list is not whole entries');
	const active = state.va ? parseInt(state.va, 16) : 0;
	const out: (VaultKeys & { status: number })[] = [];
	for (let i = 0; i < blob.length; i += VAULT_ENTRY_SIZE) {
		const e = blob.subarray(i, i + VAULT_ENTRY_SIZE);
		const generation = new DataView(e.buffer, e.byteOffset, 4).getUint32(0);
		const primary = e.slice(4, 37);
		const backup = e.slice(37, 70);
		const status = e[70];
		if (CREDITED_STATUSES.has(status) && !isZero(primary) && !isZero(backup))
			out.push({ generation, primary, backup, status });
	}
	out.sort((a, b) => Number(b.generation === active) - Number(a.generation === active));
	if (out.length > 0)
		return out.map(({ generation, primary, backup }) => ({ generation, primary, backup }));
	const primary = hexToBytesOrEmpty(state.pubkey);
	const backup = hexToBytesOrEmpty(state.backupkey);
	if (primary.length !== 33 || backup.length !== 33) return [];
	return [{ generation: active, primary, backup }];
}

/** The P2WSH address the contract credits for `instruction` under one key pair:
 *  OP_IF <primary> OP_CHECKSIGVERIFY <sha256(instruction)> OP_ELSE <csv>
 *  OP_CHECKSEQUENCEVERIFY OP_DROP <backup> OP_CHECKSIG OP_ENDIF. */
export function btcDepositAddressFor(
	instruction: string,
	keys: Pick<VaultKeys, 'primary' | 'backup'>,
	network: BtcDepositNetwork
): string {
	const { csvBlocks, hrp } = BTC_DEPOSIT_NETWORK[network];
	const tag = hexToBytes(sha256(new TextEncoder().encode(instruction)));
	const script = new Uint8Array([
		0x63, // OP_IF
		33,
		...keys.primary,
		0xad, // OP_CHECKSIGVERIFY
		32,
		...tag,
		0x67, // OP_ELSE
		...scriptNumber(csvBlocks),
		0xb2, // OP_CHECKSEQUENCEVERIFY
		0x75, // OP_DROP
		33,
		...keys.backup,
		0xac, // OP_CHECKSIG
		0x68 // OP_ENDIF
	]);
	return toBech32(hexToBytes(sha256(script)), 0, hrp);
}

/**
 * `address` if it is the contract's own deposit address for `instruction` under
 * a generation it credits; throws otherwise, and when the vault keys cannot be
 * confirmed by two node operators.
 */
export async function verifiedBtcDepositAddress(
	instruction: string,
	address: string,
	network: BtcDepositNetwork
): Promise<string> {
	const agreed = await readAgreed<{ getStateByKeys?: Record<string, string | null> | null }>(
		'BTC vault keys',
		VAULT_KEYS_QUERY,
		{ c: BTC_MAPPING_CONTRACT_ID, k: ['v', 'va', 'pubkey', 'backupkey'] },
		(data) => {
			const s = data.getStateByKeys;
			if (!s || typeof s !== 'object') throw new Error('no state');
			return JSON.stringify([s.v ?? null, s.va ?? null, s.pubkey ?? null, s.backupkey ?? null]);
		}
	);
	if (!agreed)
		throw new Error(
			'The Bitcoin vault keys could not be confirmed by two Magi nodes just now, so no address is shown. Try again in a moment.'
		);
	const [v, va, pubkey, backupkey] = JSON.parse(agreed) as (string | null)[];
	const credited = creditedVaultKeys({ v, va, pubkey, backupkey }).map((k) =>
		btcDepositAddressFor(instruction, k, network)
	);
	if (!credited.includes(address.trim().toLowerCase()))
		throw new Error(
			`The deposit address ${address} is not the Bitcoin contract's address for this deposit, so it is not shown. Nothing was sent.`
		);
	return address.trim().toLowerCase();
}

const VAULT_KEYS_QUERY = `query BtcVaultKeys($c: String!, $k: [String!]!) {
	localNodeInfo { last_processed_block }
	getStateByKeys(contractId: $c, keys: $k, encoding: "hex")
}`;

function scriptNumber(n: number): number[] {
	if (n >= 1 && n <= 16) return [0x50 + n]; // OP_1..OP_16
	const bytes: number[] = [];
	for (let x = n; x > 0; x >>= 8) bytes.push(x & 0xff);
	if (bytes[bytes.length - 1] & 0x80) bytes.push(0);
	return [bytes.length, ...bytes];
}

function hexToBytesOrEmpty(hex: string | null): Uint8Array {
	if (!hex) return new Uint8Array();
	if (!/^(0x)?([0-9a-fA-F]{2})*$/.test(hex)) throw new Error('state is not hex');
	return hexToBytes((hex.startsWith('0x') ? hex : '0x' + hex) as `0x${string}`);
}

const isZero = (b: Uint8Array) => b.every((x) => x === 0);
