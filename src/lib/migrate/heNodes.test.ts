import { afterEach, expect, test, vi } from 'vitest';
import { heAgreed, heFind } from './heNodes';

afterEach(() => vi.unstubAllGlobals());

/** What each node says: rows, or an error. */
const nodes = (...say: Array<unknown[] | Error | { error: { message: string } }>) => {
	const asked: string[] = [];
	const urls: string[] = [];
	vi.stubGlobal('fetch', async (url: string) => {
		asked.push(url);
		if (!urls.includes(url)) urls.push(url);
		const s = say[urls.indexOf(url)] ?? new Error('away');
		if (s instanceof Error) throw s;
		return { status: 200, json: async () => (Array.isArray(s) ? { result: s } : s) };
	});
	return asked;
};
const read = () => heFind('tokens', 'tokens', { symbol: 'FUN' });
const agreed = () => heAgreed((find) => find('mining', 'pools', {}));

test('the next node is asked when one is away or refuses', async () => {
	const asked = nodes(new Error('away'), { error: { message: 'busy' } }, [{ a: 1 }]);
	expect(await read()).toEqual([{ a: 1 }]);
	expect(asked.length).toBe(3);
	nodes([]);
	expect(await read(), 'nothing found is an answer').toEqual([]);
	nodes();
	await expect(read()).rejects.toThrow('Hive Engine did not answer');
});

test('for what goes on chain two nodes have to say the same', async () => {
	nodes([{ pay: '9' }], [{ pay: '7' }], new Error('away'), [{ pay: '7' }]);
	expect(await agreed()).toEqual([{ pay: '7' }]);
	nodes([{ pay: '9' }], [{ pay: '7' }]);
	await expect(agreed()).rejects.toThrow('No two Hive Engine nodes gave the same answer.');
	nodes([{ pay: '9' }]);
	await expect(agreed()).rejects.toThrow('No two');
});
