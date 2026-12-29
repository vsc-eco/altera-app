import { expect, it, vi } from 'vitest';

const names = vi.hoisted(() => ({
	get: vi.fn(async () => ['leo', 'scp', 'pob']),
	own: vi.fn(async (): Promise<Record<string, string>> => ({ vsc1Mine: 'aa', vsc1Copy: 'bb' })),
	open: true
}));
vi.mock('$lib/migrate/files', () => ({
	filesOpen: () => names.open,
	fetchIconNames: names.get,
	fetchOwnLogos: names.own,
	iconUrl: (n: string) => `https://files/icons/${n}.png`,
	ownLogoUrl: (c: string, which: string) => `https://files/icons/${c}.png?${which}`
}));
const readState = vi.hoisted(() => vi.fn());
vi.mock('$lib/migrate/state', () => ({ readState }));
vi.mock('../../client', () => ({ DEX_ROUTER_CONTRACT_ID: 'router' }));

const { heLogo, loadMigratedIcons, loadOwnLogos, migratedIcon, ownLogo, showLogo } =
	await import('./migratedIcons');

it('gives a logo to the contract the migration made, and to no other of that name', async () => {
	readState.mockImplementation(async (c: string, keys: string[]) =>
		c === 'router'
			? { 'lst-he': 'list' }
			: Object.fromEntries(keys.map((k) => [k, k === 'f|leo' ? 'vsc1Leo' : undefined]))
	);
	await loadMigratedIcons(['LEO', 'scp', 'diy']);
	expect(migratedIcon('LEO', 'vsc1Leo')).toBe('https://files/icons/leo.png');
	expect(migratedIcon('leo')).toBe('https://files/icons/leo.png'); // a pool's name: the router's
	expect(migratedIcon('leo', 'vsc1Copy')).toBeUndefined();
	expect(migratedIcon('scp', 'vsc1Scp')).toBeUndefined(); // not live yet
	expect(migratedIcon('diy')).toBeUndefined();
	expect(readState).toHaveBeenLastCalledWith('list', ['f|leo', 'f|scp']);
});

it('is quiet when nothing answers', async () => {
	readState.mockRejectedValue(new Error('down'));
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	await loadMigratedIcons(['pob']);
	expect(migratedIcon('pob')).toBeUndefined();
	expect(log).toHaveBeenCalled();
});

it("shows an owner's logo for that contract, and for a pool only when OsaSwap trades it", async () => {
	readState.mockImplementation(async () => ({
		'asset-mycoin': JSON.stringify({ mapping_contract: 'vsc1Mine', description: 'vsc1Copy' })
	}));
	await loadOwnLogos([
		{ contract_id: 'vsc1Copy', symbol: 'MYCOIN' },
		{ contract_id: 'vsc1Mine', symbol: 'MYCOIN' },
		{ contract_id: 'vsc1None', symbol: 'NONE' }
	]);
	expect(ownLogo('MYCOIN', 'vsc1Mine')).toBe('https://files/icons/vsc1Mine.png?aa');
	expect(ownLogo('MYCOIN', 'vsc1Copy')).toBe('https://files/icons/vsc1Copy.png?bb');
	expect(ownLogo('MYCOIN')).toBe('https://files/icons/vsc1Mine.png?aa');
	expect(ownLogo('NONE', 'vsc1None')).toBeUndefined();
	expect(ownLogo('NONE')).toBeUndefined();
	// A new one is there at once.
	showLogo('vsc1Mine', 'MYCOIN', 'data:x');
	expect(ownLogo('mycoin')).toBe('data:x');
	expect(ownLogo('mycoin', 'vsc1Copy')).toBe('https://files/icons/vsc1Copy.png?bb');
});

it('is quiet while nobody has set one', async () => {
	names.own.mockRejectedValue(new Error('404'));
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	await loadOwnLogos([{ contract_id: 'vsc1None', symbol: 'none' }]);
	expect(ownLogo('none')).toBeUndefined();
});

it('knows the Hive Engine logo of a token that has not moved', async () => {
	expect(await heLogo('leo')).toBe('https://files/icons/leo.png');
	expect(await heLogo('nologo')).toBeUndefined();
});
