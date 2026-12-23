/**
 * The browser must cut and hash the lists exactly as the service and the
 * contracts do. The fixture is made by the Go code (he-migration): 230 holders,
 * 77 stakes, a symbol with a dot, plus contract ids from go-vsc-node.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLists, contractIdOf, parseEntry } from './lists';
import expected from './fixture/expected.json';

const file = (name: string) => readFileSync(new URL(`./fixture/${name}`, import.meta.url), 'utf8');
const holders = file('holders.txt');
const staking = file('staking.txt');
const entry = parseEntry(expected.entry)!;
const at = {
	network: 'mainnet',
	list: 'vsc1Ba4Mxqm5jCts1QSqbfKjHkk4D8UvifAu51',
	symbol: expected.symbol
};

describe('checkLists', () => {
	it('gives the hashes and payloads the Go code gives', () => {
		const l = checkLists(holders, staking, entry, at);
		expect(l.token.hashes).toEqual(expected.hashes);
		expect(l.stake.hashes).toEqual(expected.stakeHashes);
		expect(l.token.payloads.at(-1)).toBe(expected.lastPayload);
		expect(l.token.payloads).toHaveLength(entry.batches);
		expect(l.stake.payloads).toHaveLength(entry.stake!.batches);
	});

	it('refuses a list with one unit, one line or one name changed', () => {
		const lines = holders.split('\n');
		const more = lines.with(5, lines[5] + '0').join('\n');
		const fewer = lines.toSpliced(7, 1).join('\n');
		const other = holders.replace('holder001', 'holder0x1');
		for (const text of [more, fewer, other, ''])
			expect(() => checkLists(text, staking, entry, at)).toThrow(/not the ones/);
		expect(() => checkLists(holders, staking.replace('5000', '5001'), entry, at)).toThrow();
		expect(() => checkLists(holders, '', entry, at)).toThrow();
	});

	it('refuses the right list for another network, contract or token', () => {
		for (const wrong of [{ network: 'testnet' }, { list: 'vsc1Other' }, { symbol: 'FIX' }])
			expect(() => checkLists(holders, staking, entry, { ...at, ...wrong })).toThrow();
	});
});

describe('parseEntry', () => {
	it('reads the entry', () => {
		expect(entry).toMatchObject({ block: 112755546, tokenName: 'Fixture Token', decimals: 3 });
		expect(entry.stake).toMatchObject({ cooldown: 604800, installments: 4, lines: 77 });
	});
	it('is null for anything else', () => {
		for (const row of [undefined, '', '1|2', expected.entry + '|x'])
			expect(parseEntry(row)).toBeNull();
	});
});

it('contractIdOf gives the ids go-vsc-node gives', () => {
	for (const [tx, id] of Object.entries(expected.ids)) expect(contractIdOf(tx)).toBe(id);
});
