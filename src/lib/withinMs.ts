/** Thrown by withinMs when the wait runs out. */
export class TimeoutError extends Error {
	constructor(ms: number) {
		super(`no answer within ${ms} ms`);
		this.name = 'TimeoutError';
	}
}

/**
 * `p`, or a TimeoutError after `ms`. For a request that has no timeout of its
 * own (a Houdini query): the request itself goes on, the caller stops waiting.
 */
export function withinMs<T>(p: Promise<T>, ms: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
		p.then(
			(v) => {
				clearTimeout(timer);
				resolve(v);
			},
			(e) => {
				clearTimeout(timer);
				reject(e);
			}
		);
	});
}
