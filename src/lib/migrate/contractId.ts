import { sha256, toBytes } from 'viem';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58(bytes: Uint8Array): string {
	let n = bytes.reduce((sum, b) => sum * 256n + BigInt(b), 0n);
	let out = '';
	for (; n > 0n; n /= 58n) out = ALPHABET[Number(n % 58n)] + out;
	for (const b of bytes) {
		if (b !== 0) break;
		out = ALPHABET[0] + out;
	}
	return out;
}

/**
 * The id of the contract a deploy transaction creates, known before any node has
 * seen it. go-vsc-node `common.ContractId`: base58check, version 0x1a, of the
 * last 20 bytes of the DAG-CBOR block {index, ref_id}'s hash.
 */
export function contractIdOf(txId: string): string {
	const text = (s: string) => {
		const b = toBytes(s);
		return b.length < 24 ? [0x60 + b.length, ...b] : [0x78, b.length, ...b];
	};
	const block = Uint8Array.from([
		0xa2,
		...text('index'),
		...text('0'),
		...text('ref_id'),
		...text(txId)
	]);
	const body = Uint8Array.from([0x1a, ...sha256(block, 'bytes').slice(-20)]);
	const check = sha256(sha256(body, 'bytes'), 'bytes').slice(0, 4);
	return 'vsc1' + base58(Uint8Array.from([...body, ...check]));
}
