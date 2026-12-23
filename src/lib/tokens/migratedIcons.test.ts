import { expect, it, vi } from 'vitest';

const names = vi.hoisted(() => ({ get: vi.fn(async () => ['leo', 'scp', 'pob']), open: true }));
vi.mock('$lib/migrate/files', () => ({
	filesOpen: () => names.open,
	fetchIconNames: names.get,
	iconUrl: (n: string) => `https://files/icons/${n}.png`
}));
const readState = vi.hoisted(() => vi.fn());
vi.mock('$lib/migrate/state', () => ({ readState }));
vi.mock('../../client', () => ({ DEX_ROUTER_CONTRACT_ID: 'router' }));

const { loadMigratedIcons, migratedIcon } = await import('./migratedIcons');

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
