import { afterEach, describe, expect, it, vi } from 'vitest';
import { addLocalTransaction, getLocalTransactions, type PendingTx } from './localStorageTxs';

// addLocalTransaction runs after the wallet broadcast: whatever the storage
// does, it must not throw (a thrown save showed a sent swap as failed).
function storage(opts: { full?: boolean; blocked?: boolean } = {}) {
	const m = new Map<string, string>();
	return {
		getItem: (k: string) => {
			if (opts.blocked) throw new DOMException('The operation is insecure.', 'SecurityError');
			return m.get(k) ?? null;
		},
		setItem: (k: string, v: string) => {
			if (opts.blocked) throw new DOMException('The operation is insecure.', 'SecurityError');
			if (opts.full) throw new DOMException('quota exceeded', 'QuotaExceededError');
			m.set(k, v);
		},
		removeItem: (k: string) => void m.delete(k)
	};
}

const tx = (): PendingTx => ({
	ops: [
		{
			data: { amount: '1.000', asset: 'hbd', from: 'hive:alice', to: 'hive:alice', type: 'swap' },
			type: 'call',
			index: 0
		}
	],
	id: 'abc123',
	timestamp: new Date(),
	type: 'hive'
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('addLocalTransaction after a broadcast', () => {
	it('saves the pending transaction', () => {
		vi.stubGlobal('localStorage', storage());
		addLocalTransaction(tx());
		expect(getLocalTransactions().map((t) => t.id)).toEqual(['abc123']);
	});

	it('does not throw when the storage is full', () => {
		vi.stubGlobal('localStorage', storage({ full: true }));
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(() => addLocalTransaction(tx())).not.toThrow();
	});

	it('does not throw when the storage is blocked', () => {
		vi.stubGlobal('localStorage', storage({ blocked: true }));
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(() => addLocalTransaction(tx())).not.toThrow();
	});
});
