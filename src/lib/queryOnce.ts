/**
 * One-shot Houdini query that does NOT leak a cache subscription.
 *
 * ## Why this exists
 *
 * `new SomeQueryStore().fetch(...)` does two things: it runs the query AND it
 * registers the document as a subscriber of the Houdini cache (see the query
 * plugin's `end` hook in houdini/runtime/client/plugins/query.js). That
 * subscription is only released when the store's last *Svelte* subscriber goes
 * away — the store is a Svelte store, and `DocumentStore` runs its `cleanup()`
 * from the writable's stop-notifier.
 *
 * Fire-and-forget call sites never subscribe: they construct a store, await
 * `.fetch()`, read `.data` and drop the instance. Nothing ever unsubscribes,
 * so every call permanently adds one subscriber per selected field to the
 * cache. Worse, the cache reacts to a write by walking *every* registered
 * subscriber and re-reading the full selection for each one
 * (`#notifySubscribers` in houdini/runtime/cache/cache.js).
 *
 * With a poller that builds a fresh store each tick that grows without bound:
 * the 5s balance poll adds 11 subscribers per tick (≈8000/h) and the 2s
 * transaction poll adds ~50 (tens of thousands per hour), each one costing a
 * full selection re-read on every subsequent write. A tab left open long
 * enough spends all its time in the cache and locks up.
 *
 * `queryOnce` fetches and then calls `observer.cleanup()`, which runs the
 * query plugin's cleanup and unsubscribes the document from the cache, so the
 * store instance becomes garbage as intended.
 *
 * ## When to use it
 *
 * Use it for every fetch whose store instance is thrown away afterwards —
 * pollers, one-shot loads, anything of the form `new XStore().fetch(...)`.
 *
 * Do NOT use it for a store a component subscribes to (`$store` in markup, or
 * `store.subscribe(...)`): those rely on the cache subscription to stay live
 * and Houdini already releases it when the component unmounts.
 */

type OneShotStore = {
	fetch: (args?: never) => Promise<unknown>;
	observer: { cleanup: () => Promise<void> };
	/** The document's name, off the artifact. A plain property read — unlike
	 *  `observer`, which is a lazy getter that builds one from the Houdini
	 *  client and THROWS before `fetch()` has initialised it. */
	name?: string;
};

/**
 * Identical queries that are in flight AT THE SAME MOMENT, by document and
 * variables.
 *
 * Several parts of a page ask the same question as it loads — the balance
 * loop, the pools table and the swap card all read the same contract state,
 * and each builds its own store — so the node was answering the same question
 * two and three times within a few milliseconds. Joining a request that has
 * not come back yet cannot return anything different from making it again, so
 * this is a saving with no change in what callers see.
 *
 * Entries live only until the request settles: nothing is cached, and the next
 * call after that goes to the network as before.
 */
const inFlight = new Map<string, Promise<unknown>>();

function coalesceKey(store: OneShotStore, args: unknown): string | null {
	const name = store.name;
	if (!name) return null;
	try {
		return `${name}|${JSON.stringify(args ?? null)}`;
	} catch {
		// A variable that will not serialise (a cyclic object): don't join.
		return null;
	}
}

async function runOnce<S extends OneShotStore>(
	store: S,
	args: Parameters<S['fetch']>[0]
): Promise<Awaited<ReturnType<S['fetch']>>> {
	try {
		return (await store.fetch(args)) as Awaited<ReturnType<S['fetch']>>;
	} finally {
		// Never let a cleanup failure mask the query result.
		try {
			await store.observer.cleanup();
		} catch (err) {
			console.warn('queryOnce: cache cleanup failed', err);
		}
	}
}

export function queryOnce<S extends OneShotStore>(
	store: S,
	args: Parameters<S['fetch']>[0]
): Promise<Awaited<ReturnType<S['fetch']>>> {
	const key = coalesceKey(store, args);
	if (key) {
		const running = inFlight.get(key);
		if (running) return running as Promise<Awaited<ReturnType<S['fetch']>>>;
	}
	if (!key) return runOnce(store, args);
	// The entry has to go BEFORE the promise resolves. Clearing it from a
	// `.finally()` on a derived promise is a microtask too late: the next
	// caller, running in the continuation right after this one's `await`,
	// would join the request that has already answered and be handed the
	// previous answer.
	const run = runOnce(store, args).then(
		(value) => {
			inFlight.delete(key);
			return value;
		},
		(err) => {
			inFlight.delete(key);
			throw err;
		}
	);
	inFlight.set(key, run);
	return run;
}
