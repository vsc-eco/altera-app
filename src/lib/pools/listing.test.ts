import { describe, expect, it, vi } from 'vitest';

const queryOnceMock = vi.fn();
vi.mock('$lib/queryOnce', () => ({ queryOnce: (...a: unknown[]) => queryOnceMock(...a) }));
vi.mock('$houdini', () => ({
	GetStateByKeysStore: class {},
	SimulateContractCallsStore: class {},
	QueuedCodeStore: class {}
}));
vi.mock('../../client', () => ({ DEX_ROUTER_CONTRACT_ID: 'vsc1Router' }));

const { fetchTokenFacts, formatUnits, parseListing, poolDepth } = await import('./listing');
const { isPoolPrice } = await import('./lpQuote');

describe('parseListing', () => {
	it('reads the row the router writes', () => {
		expect(parseListing('live|vsc1T|vsc1P')).toEqual({ live: true, token: 'vsc1T', pool: 'vsc1P' });
		expect(parseListing('off|vsc1T|')).toEqual({ live: false, token: 'vsc1T', pool: '' });
	});
	it('is null for a token nobody self-listed', () => {
		for (const row of [null, undefined, '', 'live', '||']) expect(parseListing(row)).toBeNull();
	});
});

describe('formatUnits', () => {
	it('keeps every digit of an amount past 2^53', () => {
		expect(formatUnits(123456789012345678901n, 3)).toBe('123,456,789,012,345,678.901');
	});
	it('handles small amounts, whole amounts and no decimals', () => {
		expect(formatUnits(5n, 3)).toBe('0.005');
		expect(formatUnits(1000n, 3)).toBe('1');
		expect(formatUnits(1000n, 0)).toBe('1,000');
		expect(formatUnits(0n, 8)).toBe('0');
	});
});

describe('fetchTokenFacts', () => {
	it('reads owner, origin and what can still be made', async () => {
		queryOnceMock.mockImplementation(
			async (_: unknown, a: { variables: { encoding?: string } }) => ({
				data: {
					getStateByKeys:
						a.variables.encoding === 'hex'
							? { supply: '03e8', token_max_supply: '0f4240', token_decimals: '03' }
							: { owner: 'hive:leofinance', mig: 'live' }
				}
			})
		);
		expect(await fetchTokenFacts('vsc1T')).toEqual({
			owner: 'leofinance',
			migrated: true,
			supply: 1000n,
			mintable: 999_000n,
			decimals: 3
		});
	});
	it('says nothing when the token cannot be read', async () => {
		queryOnceMock.mockResolvedValue({ data: { getStateByKeys: null } });
		expect(await fetchTokenFacts('vsc1T')).toBeNull();
	});
});

describe('a pool that only holds dust', () => {
	it('is told apart from an empty and a real one', () => {
		expect(poolDepth(0, false)).toBe('empty');
		expect(poolDepth(999, true)).toBe('dust');
		expect(poolDepth(1000, true)).toBe('real');
	});
	// 0.001 HBD against 1,000 LEO, put there before the first real deposit.
	const dust = { r0: 1n, r1: 1_000_000n, tlp: 1000n };
	it('takes a deposit only at its own price', () => {
		expect(isPoolPrice(100_000n, 10_000_000n, dust)).toBe(false); // what the depositor meant
		expect(isPoolPrice(10_000n, 1n, dust)).toBe(false);
		expect(isPoolPrice(10n, 10_000_000n, dust)).toBe(true);
		expect(isPoolPrice(10n, 9_900_000n, dust)).toBe(true); // 1% off
		expect(isPoolPrice(10n, 9_899_999n, dust)).toBe(false);
	});
	it('lets the first deposit of an empty pool set the price', () => {
		expect(isPoolPrice(5n, 7n, { r0: 0n, r1: 0n, tlp: 0n })).toBe(true);
	});
});
