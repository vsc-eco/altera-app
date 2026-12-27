import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const env = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('$env/dynamic/public', () => ({ env }));
vi.mock('../../client', () => ({ isVscTestnet: () => false }));

import { fetchPools, fetchSnapshot, filesOpen, iconUrl } from './files';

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

test('the second machine is asked when the first is away or does not have it', async () => {
	for (const first of [() => new Error('away'), () => new Response('', { status: 404 })]) {
		asked = [];
		say((u) => (u.startsWith('https://a.x') ? first() : Response.json({ fun: 'vsc1' })));
		expect(await fetchPools()).toEqual({ fun: 'vsc1' });
		expect(asked).toEqual(['https://a.x/files/pools.json', 'https://b.x/pools.json']);
	}
	expect(iconUrl('fun')).toBe('https://a.x/files/icons/fun.png');
});

test('nobody has it: an error, and one file missing is one list missing', async () => {
	say(() => new Response('', { status: 404 }));
	await expect(fetchPools()).rejects.toThrow('Could not read pools.json (404).');
	say((u) => (u.includes('staking') ? new Error('away') : Response.json({})));
	await expect(fetchSnapshot('fun', 5)).rejects.toThrow('away');
});
