/** The line a new token is asked for with, as the mover reads it (he-migration launch/order.go). */
import { expect, it, vi } from 'vitest';
vi.mock('$lib/queryOnce', () => ({ queryOnce: vi.fn() }));
vi.mock('$houdini', () => ({
	GetStateByKeysStore: class {},
	SimulateContractCallsStore: class {}
}));
vi.mock('../../client', () => ({}));
vi.mock('$lib/vscQuery', () => ({ vscQuery: vi.fn() }));

const { formOf, orderMemo, priceOf, readAsk, wish } = await import('./ask');

const good = {
	...{ symbol: 'MYCOIN', name: ' My coin: the "best" ', decimals: '3', max: '1000000', now: '2.5' },
	...{ staking: 'no' as 'no' | 'yes', days: '', parts: '' }
};
const ok = (f: typeof good) => {
	const w = wish(f, 'alice');
	if ('problem' in w) throw new Error(w.problem);
	return w;
};

it('says all of it in base units, and is read back as the same', () => {
	const w = ok(good);
	expect(w.order).toEqual({
		name: 'mycoin',
		ask: 'hive:alice:3:1000000000:2500:0:0:My coin: the "best"'
	});
	expect(orderMemo(w.order)).toBe(
		'New token mycoin hive:alice:3:1000000000:2500:0:0:My coin: the "best"'
	);
	const staked = ok({ ...good, staking: 'yes', days: '28', parts: '4' });
	expect(staked.order.ask).toBe('hive:alice:3:1000000000:2500:28:4:My coin: the "best"');
	const most = '9'.repeat(12) + '.' + '9'.repeat(18);
	const big = ok({ ...good, symbol: '12', decimals: '18', max: most, now: most });
	for (const x of [w, staked, big, ok({ ...good, now: '' })]) {
		expect(readAsk(x.order)).toEqual(x.wanted);
		expect(ok(formOf(x.wanted) as typeof good).order).toEqual(x.order);
	}
	expect([priceOf(w.wanted), priceOf(staked.wanted)]).toEqual([20_000, 30_000]);
});

it.each([
	[{ symbol: 'my' }, 'symbol'],
	[{ symbol: 'A.B' }, 'symbol'],
	[{ name: ' ' }, 'name'],
	[{ name: 'a|b' }, 'name'],
	[{ name: 'é' }, 'name'],
	[{ decimals: '19' }, 'Decimals'],
	[{ max: '1.0001' }, 'decimals'],
	[{ max: '1'.repeat(28) }, 'too many'],
	[{ max: '0', now: '0' }, 'ever be'],
	[{ now: '1000001' }, 'more now'],
	[{ staking: 'yes' as const, days: '0', parts: '4' }, '1 to 365 days'],
	[{ staking: 'yes' as const, days: '366', parts: '4' }, '1 to 365 days'],
	[{ staking: 'yes' as const, days: '1', parts: '18250' }, 'not more parts than days'],
	[{ staking: 'yes' as const, days: '28', parts: '1.5' }, '1 to 365 days']
])('refuses %o', (change, why) => {
	const w = wish({ ...good, ...change }, 'alice');
	expect('problem' in w && w.problem).toContain(why);
});

it.each([
	'hive:alice:3:1:1:0:0',
	'hive:alice:19:1:1:0:0:A',
	'hive:alice:3:0:0:0:0:A',
	'hive:alice:3:1:2:0:0:A',
	'hive:alice:3:01:1:0:0:A',
	'hive:alice:3:1:1:28:0:A',
	'hive:alice:3:1:1:0:4:A',
	'hive:alice:3:1:1:18251:1:A',
	`hive:alice:3:1:1:0:0:${'A'.repeat(65)}`,
	`hive:alice:3:${'9'.repeat(31)}:1:0:0:A`,
	'vsc1BkzCk5tmRaCi2qDoCM3S31Qp3yysDZyTB5'
])('does not read %s', (ask) => {
	expect(readAsk({ name: 'mycoin', ask })).toBeNull();
});
