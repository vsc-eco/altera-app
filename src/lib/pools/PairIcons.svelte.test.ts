import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { expect, it, vi } from 'vitest';

const files = vi.hoisted(() => ({ own: Promise.withResolvers<Record<string, string>>() }));
vi.mock('$lib/migrate/files', () => ({
	filesOpen: () => true,
	fetchIconNames: async () => [],
	fetchOwnLogos: () => files.own.promise,
	iconUrl: (n: string) => `https://files/icons/${n}.png`,
	ownLogoUrl: (c: string) => `https://files/icons/${c}.png`
}));
vi.mock('$lib/migrate/state', () => ({
	readState: async () => ({ 'asset-mycoin': '{"mapping_contract":"vsc1Mine"}' })
}));
const { loadOwnLogos } = await import('$lib/tokens/migratedIcons');
const { default: PairIcons } = await import('./PairIcons.svelte');

it('shows a logo that is known only after the pool is on the page', async () => {
	const { container } = render(PairIcons, { symbols: ['MYCOIN', 'HBD'] });
	const shown = () => [...container.querySelectorAll('img')].map((i) => i.getAttribute('src'));
	expect(shown()).not.toContain('https://files/icons/vsc1Mine.png');
	const loading = loadOwnLogos([{ contract_id: 'vsc1Mine', symbol: 'MYCOIN' }]);
	files.own.resolve({ vsc1Mine: 'aa' });
	await loading;
	await tick();
	expect(shown()).toContain('https://files/icons/vsc1Mine.png');
});
