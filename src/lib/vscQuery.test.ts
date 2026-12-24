import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../client', () => ({
	currentGqlUrl: 'https://node',
	GQL_PROXY_VSC: '/api/gql?service=vsc',
	gqlUpstreamHeaders: (base: string) => ({ 'x-gql-upstream': base })
}));
const { vscQuery } = await import('./vscQuery');
afterEach(() => vi.unstubAllGlobals());

it('gives every row of one id as the node sent it', async () => {
	const rows = [
		{ id: 'c', code: 'new' },
		{ id: 'c', code: 'old' }
	];
	const fetch = vi.fn(async () => ({ json: async () => ({ data: { findContract: rows } }) }));
	vi.stubGlobal('fetch', fetch);
	expect(await vscQuery('query', { id: 'c' })).toEqual({ findContract: rows });
	expect(fetch).toHaveBeenCalledWith('/api/gql?service=vsc', {
		method: 'POST',
		headers: { 'x-gql-upstream': 'https://node' },
		body: '{"query":"query","variables":{"id":"c"}}'
	});
});

it('throws on an error or an empty answer', async () => {
	vi.stubGlobal('fetch', async () => ({ json: async () => ({ errors: [{ message: 'bad' }] }) }));
	await expect(vscQuery('q', {})).rejects.toThrow('bad');
	vi.stubGlobal('fetch', async () => ({ json: async () => ({ data: null }) }));
	await expect(vscQuery('q', {})).rejects.toThrow('did not answer');
});
