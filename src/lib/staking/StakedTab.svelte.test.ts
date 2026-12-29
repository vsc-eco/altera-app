/** The third list of the token page: what is staked, and the way into each token's window. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const h = vi.hoisted(() => ({
	staking: {} as Record<string, { contract: string }>,
	stakes: {} as Record<string, object>,
	known: [] as object[],
	down: false,
	open: true
}));
vi.mock('./staking', async () => ({
	fetchStakedIn: async () => {
		if (h.down) throw new Error('The indexer did not answer.');
		return h.staking;
	},
	fetchStake: async (contract: string) => h.stakes[contract],
	totalStaked: (s: { own: bigint; delegated: { amount: bigint }[] }) =>
		s.own + s.delegated.reduce((n, d) => n + d.amount, 0n)
}));
vi.mock('$lib/tokens/customTokens', () => ({
	fetchTokenRegistry: async () => h.known,
	isHiddenContract: (id: string) => id === 'hidden'
}));
vi.mock('$lib/migrate/files', () => ({ filesOpen: () => h.open }));

const { StakedTab } = await import('./StakedTab');
const { fetchStaked } = await import('./staked');

const token = (contractId: string, label: string) => ({
	contractId,
	label,
	symbol: label.toLowerCase(),
	name: `${label} token`,
	decimals: 3
});
const none = { own: 0n, received: 0n, delegated: [], unstaking: [], returning: [] };
let root: Root;
let at: HTMLElement;
beforeEach(() => {
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	h.known = [token('A', 'WALK'), token('B', 'GONE'), token('C', 'LENT')];
	h.staking = {
		A: { contract: 'sA' },
		B: { contract: 'sB' },
		C: { contract: 'sC' },
		hidden: { contract: 'sH' }
	};
	h.stakes = {
		sA: {
			...none,
			own: 1500n,
			delegated: [{ to: 'bob', amount: 500n }],
			unstaking: [{ left: 250n }]
		},
		sB: none, // had something in it once
		sC: { ...none, received: 7000n }
	};
	[h.down, h.open] = [false, true];
	at = document.body.appendChild(document.createElement('div'));
	root = createRoot(at);
});
afterEach(() => {
	act(() => root.unmount());
	at.remove();
	vi.useRealTimers();
});
const show = (more: object = {}) =>
	act(async () => {
		root.render(
			createElement(StakedTab, {
				...{ account: 'alice', readOnly: false, refreshSeq: 0 },
				...{ iconOf: () => undefined, onOpen: () => {}, ...more }
			})
		);
	});

it('shows how much of each token is staked, and what of it is lent or leaving', async () => {
	const onOpen = vi.fn();
	await show({ onOpen });
	const rows = [...at.querySelectorAll('.magi-token-token-row')].map((r) => r.textContent);
	expect(rows).toEqual([
		'LENLENT token7 lent to you0LENT staked',
		'WALWALK token0.25 on the way out, 0.5 delegated2WALK staked'
	]);
	at.querySelector<HTMLButtonElement>('[title="Stake or unstake WALK"]')!.click();
	expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ contractId: 'A', decimals: 3 }));
});

it('keeps a token in the list until the last of it is paid out', async () => {
	h.stakes.sB = { ...none, unstaking: [{ left: 250n }] };
	await show();
	expect(at.textContent).toContain('0.25 on the way out0GONE staked');
});

it("has nothing to click in somebody else's list", async () => {
	await show({ readOnly: true });
	expect(at.querySelectorAll('.magi-token-token-row')).toHaveLength(2);
	expect(at.querySelector('button')).toBeNull();
	expect(at.textContent).toContain('7 lent to them');
});

it('never says "nothing" when the indexer does not answer, and asks again by itself', async () => {
	vi.useFakeTimers();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	h.down = true;
	await show();
	expect(at.textContent).toContain('cannot be read right now');
	h.down = false;
	await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
	expect(at.querySelectorAll('.magi-token-token-row')).toHaveLength(2);
	h.known = [];
	await expect(fetchStaked('hive:alice')).rejects.toThrow('did not answer');
});

it('says where staking starts, but only once it is open', async () => {
	h.staking = {};
	await show();
	expect(at.textContent).toContain('The lock beside a token');
	h.open = false;
	await show({ refreshSeq: 1 });
	expect(at.textContent).toContain('not open yet');
});
