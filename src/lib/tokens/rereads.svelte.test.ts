import { flushSync, mount, unmount } from 'svelte';
import { expect, it, vi } from 'vitest';
import { rereads } from './rereads';

it('reads at once and twice more, and not after the page is left', () => {
	vi.useFakeTimers();
	const read = vi.fn();
	let again = () => {};
	const page = mount(
		// A component without markup: its set-up is all that matters here.
		(() => {
			again = rereads(read);
			return {};
		}) as never,
		{ target: document.body }
	);
	flushSync();
	again();
	expect(read).toHaveBeenCalledTimes(1);
	vi.advanceTimersByTime(8_000);
	expect(read).toHaveBeenCalledTimes(2);
	again(); // a second signature starts anew
	vi.advanceTimersByTime(60_000);
	expect(read).toHaveBeenCalledTimes(5);
	again();
	void unmount(page);
	vi.advanceTimersByTime(60_000);
	expect(read).toHaveBeenCalledTimes(6);
	vi.useRealTimers();
});
