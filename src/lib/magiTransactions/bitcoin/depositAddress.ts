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
// VaultStatusActive (btcvault): the only status the bot derives new addresses from.
const VAULT_ACTIVE = 1;

/**
 * The key pair new deposit addresses come from, chosen as the honest mapping
 * bot chooses it (go-vsc-node cmd/mapping-bot/mapper/graphql_client.go
 * FetchPublicKeys): the ACTIVE generation (va) when the contract has a vault
 * list, else the single registered pair ("pubkey"/"backupkey"). An older
 * generation stays credited only until it is purged, so its address, saved and
 * reused later, would stop crediting: it is never shown. Throws where the bot
 * refuses.
 */
export function activeVaultKeys(state: {
	v: string | null;
	pubkey: string | null;
	backupkey: string | null;
	va: string | null;
}): VaultKeys {
	const blob = hexToBytesOrEmpty(state.v);
	const vaBytes = hexToBytesOrEmpty(state.va);
	const active =
		vaBytes.length === 4 ? new DataView(vaBytes.buffer, vaBytes.byteOffset).getUint32(0) : null;
	if (blob.length === 0) {
		// C1: a rotation always leaves vault entries, so a generation above 0
		// with no list is a broken read; the registered pair is gen 0's.
		if (active !== null && active > 0)
			throw new Error(`vault list missing while generation ${active} is active`);
		const primary = hexToBytesOrEmpty(state.pubkey);
		const backup = hexToBytesOrEmpty(state.backupkey);
		if (primary.length !== 33 || backup.length !== 33) throw new Error('no vault keys');
		return { generation: 0, primary, backup };
	}
	if (blob.length % VAULT_ENTRY_SIZE !== 0) throw new Error('vault list is not whole entries');
	if (active === null) throw new Error('vault list present but no active generation (va)');
	for (let i = 0; i < blob.length; i += VAULT_ENTRY_SIZE) {
		const e = blob.subarray(i, i + VAULT_ENTRY_SIZE);
		if (new DataView(e.buffer, e.byteOffset, 4).getUint32(0) !== active) continue;
		if (e[70] !== VAULT_ACTIVE) throw new Error(`generation ${active} is ${e[70]}, not active`);
		const primary = e.slice(4, 37);
		const backup = e.slice(37, 70);
		if (isZero(primary) || isZero(backup)) throw new Error(`generation ${active} has no keys`);
		return { generation: active, primary, backup };
	}
	throw new Error(`active generation ${active} is not in the vault list`);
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
 * the active generation, the one the honest bot derives from; throws otherwise,
 * and when the vault keys cannot be confirmed by two node operators.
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
	let keys: VaultKeys;
	try {
		keys = activeVaultKeys({ v, va, pubkey, backupkey });
	} catch (e) {
		throw new Error(
			`The Bitcoin vault has no usable active keys just now (${(e as Error).message}), so no address is shown. Try again in a moment.`
		);
	}
	if (btcDepositAddressFor(instruction, keys, network) !== address.trim().toLowerCase())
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
