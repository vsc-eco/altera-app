/**
 * The holder and staking lists of a Hive Engine migration, checked in the
 * browser: the files our service published are cut into the same batches and
 * hashed to the same root as the list contract holds. A changed file cannot get
 * past this, and could not get past the token contract either.
 *
 * Ports he-migration `migrate/chain.go` and `migrate/package.go`; the fixture in
 * lists.test.ts comes from that code.
 */
import { keccak256, sha256, toBytes } from 'viem';

const MAX_ROWS = 100;
const MAX_STAKE_ROWS = 60;
const MAX_BYTES = 7000;
export const CHAIN_END = '0'.repeat(64);

export type Row = { account: string; value: string };

/** What the list contract holds for a name once both services agree. */
export type Entry = {
	block: number;
	tokenName: string;
	decimals: number;
	maxSupply: bigint;
	total: bigint;
	staked: bigint;
	holders: number;
	batches: number;
	root: string;
	/** Staking settings, or null for a token without staked balances. */
	stake: {
		cooldown: number;
		installments: number;
		lines: number;
		batches: number;
		root: string;
	} | null;
};

export function parseEntry(row: string | null | undefined): Entry | null {
	const f = row?.split('|');
	if (f?.length !== 10) return null;
	const s = f[9] ? f[9].split('/') : null;
	if (s && s.length !== 7) return null;
	return {
		block: Number(f[0]),
		tokenName: f[1],
		decimals: Number(f[2]),
		maxSupply: BigInt(f[3]),
		total: BigInt(f[4]),
		staked: BigInt(f[5]),
		holders: Number(f[6]),
		batches: Number(f[7]),
		root: f[8],
		stake: s && {
			cooldown: Number(s[0]),
			installments: Number(s[1]),
			lines: Number(s[4]),
			batches: Number(s[5]),
			root: s[6]
		}
	};
}

export function parseRows(text: string): Row[] {
	return text
		.split('\n')
		.filter(Boolean)
		.map((line) => {
			const i = line.indexOf(':');
			if (i < 1) throw new Error(`bad line in the list: ${line}`);
			return { account: line.slice(0, i), value: line.slice(i + 1) };
		});
}

/** Rows into batch texts. All of it is ASCII, so length is bytes. */
export function toBatches(rows: Row[], maxRows: number): string[] {
	const out: string[] = [];
	let batch = '';
	let n = 0;
	for (const r of rows) {
		const line = `${r.account}:${r.value}`;
		if (n > 0 && (n === maxRows || batch.length + 1 + line.length > MAX_BYTES)) {
			out.push(batch);
			batch = '';
			n = 0;
		}
		batch += n > 0 ? `,${line}` : line;
		n++;
	}
	if (n > 0) out.push(batch);
	return out;
}

/** hashes[i] is what batch i must hash to; hashes[0] is the root. */
export function hashChain(
	tag: 'HEM1' | 'HES1',
	network: string,
	list: string,
	symbol: string,
	batches: string[]
): string[] {
	const hashes = new Array<string>(batches.length + 1);
	hashes[batches.length] = CHAIN_END;
	for (let i = batches.length - 1; i >= 0; i--) {
		const text = [tag, network, list, symbol, i, batches[i], hashes[i + 1]].join('|');
		hashes[i] = keccak256(toBytes(text)).slice(2);
	}
	return hashes;
}

/** One contract's list, ready to send: payloads[i] is batch i's call. */
export type Payloads = { hashes: string[]; payloads: string[] };

function payloads(batches: string[], hashes: string[]): Payloads {
	return { hashes, payloads: batches.map((b, i) => `${hashes[i + 1]}|${b}`) };
}

export type Lists = { liquid: Row[]; staking: Row[]; token: Payloads; stake: Payloads };

/** Throws unless the files are exactly what the entry on chain stands for. */
export function checkLists(
	holdersTxt: string,
	stakingTxt: string,
	entry: Entry,
	at: { network: string; list: string; symbol: string }
): Lists {
	const symbol = at.symbol.replaceAll('.', '');
	const liquid = parseRows(holdersTxt);
	const staking = parseRows(stakingTxt);
	const a = toBatches(liquid, MAX_ROWS);
	const b = toBatches(staking, MAX_STAKE_ROWS);
	const ha = hashChain('HEM1', at.network, at.list, symbol, a);
	const hb = hashChain('HES1', at.network, at.list, symbol, b);
	if (
		ha[0] !== entry.root ||
		liquid.length !== entry.holders ||
		hb[0] !== (entry.stake?.root ?? CHAIN_END) ||
		staking.length !== (entry.stake?.lines ?? 0)
	)
		throw new Error('The published lists are not the ones the two services agreed on.');
	return { liquid, staking, token: payloads(a, ha), stake: payloads(b, hb) };
}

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
