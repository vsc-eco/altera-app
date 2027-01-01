import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const env = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('$env/dynamic/public', () => ({ env }));
let testnet = false;
vi.mock('../../client', () => ({ isVscTestnet: () => testnet }));

import { fetchPaid, filesOpen, iconUrl } from './files';

let asked: string[] = [];
const say = (answer: (url: string) => Response | Error) =>
	vi.stubGlobal('fetch', async (url: string) => {
		asked.push(url);
		const a = answer(url);
		if (a instanceof Error) throw a;
		return a;
	});
beforeEach(
	() => ((asked = []), (env.PUBLIC_MIGRATION_FILES_URL = 'https://a.x/files/, https://b.x'))
);
afterEach(() => vi.unstubAllGlobals());

test('closed without an address', () => {
	expect(filesOpen()).toBe(true);
	for (const none of ['', ' , ']) {
		env.PUBLIC_MIGRATION_FILES_URL = none;
		expect(filesOpen()).toBe(false);
	}
	expect(asked).toEqual([]);
});

test('nothing set: mainnet has its address, testnet stays closed', () => {
	delete env.PUBLIC_MIGRATION_FILES_URL;
	expect(iconUrl('fun')).toBe('https://lumensocial.net/magi-files/icons/fun.png');
	testnet = true;
	expect(filesOpen()).toBe(false);
	testnet = false;
});

test('the second machine is asked when the first is away or does not have it', async () => {
	for (const first of [() => new Error('away'), () => new Response('', { status: 404 })]) {
		asked = [];
		say((u) =>
			u.startsWith('https://a.x') ? first() : Response.json({ block: 7, deploys: { fun: 1 } })
		);
		expect(await fetchPaid()).toEqual({ block: 7, deploys: { fun: 1 } });
		expect(asked).toEqual(['https://a.x/files/paid.json', 'https://b.x/paid.json']);
	}
	expect(iconUrl('fun')).toBe('https://a.x/files/icons/fun.png');
});

test('nobody has it: an error, and nothing that looks like an answer', async () => {
	say(() => new Response('', { status: 404 }));
	await expect(fetchPaid()).rejects.toThrow('Could not read paid.json (404).');
});
