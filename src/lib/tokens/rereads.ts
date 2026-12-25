import { onDestroy } from 'svelte';

/**
 * Lists come from an indexer, which is some seconds behind the chain. What a signature
 * changed is read at once and twice more, so that the old balance does not stay on the
 * page after "Done". Call while a component is set up.
 */
export function rereads(read: () => void): () => void {
	let timers: ReturnType<typeof setTimeout>[] = [];
	const stop = () => timers.forEach(clearTimeout);
	onDestroy(stop);
	return () => {
		stop();
		read();
		timers = [8_000, 25_000].map((ms) => setTimeout(read, ms));
	};
}
