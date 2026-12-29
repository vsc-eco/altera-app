import { Problem } from '$lib/magiTransactions/problem';
import { vscNetworkId } from '../../client';

/**
 * What pays for contracts runs in one tab at a time. A wallet that still asks in another
 * one cannot be seen here, and a yes in both would pay twice. A closed tab gives its
 * place back by itself.
 */
export async function oneTab<T>(account: string, work: () => Promise<T>): Promise<T> {
	if (!navigator.locks) return work();
	return navigator.locks.request(
		`he-pays:${vscNetworkId}:${account}`,
		{ ifAvailable: true },
		(free) => {
			if (!free)
				throw new Problem(
					'This is still running somewhere else.',
					'Your wallet waits for an answer, or it runs in another tab. Finish it there, or close that tab and click again here. Nothing was paid.',
					{ kind: 'again' }
				);
			return work();
		}
	);
}
