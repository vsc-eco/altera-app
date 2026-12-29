import { expect, it, vi } from 'vitest';
import { inTime } from './inTime';

it('answers, passes an error on, and does not wait for ever', async () => {
	vi.useFakeTimers();
	expect(await inTime(Promise.resolve(1), 'Hive')).toBe(1);
	await expect(inTime(Promise.reject(new Error('x')), 'Hive')).rejects.toThrow('x');
	expect(vi.getTimerCount()).toBe(0);
	const never = expect(inTime(new Promise(() => {}), 'Hive')).rejects.toThrow(
		'Hive did not answer.'
	);
	await vi.advanceTimersByTimeAsync(10_000);
	await never;
	vi.useRealTimers();
});
