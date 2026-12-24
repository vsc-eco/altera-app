/** Hive Engine's public nodes. Read only, and only to show things. */
const NODES = [
	'https://api.hive-engine.com/rpc/contracts',
	'https://herpc.dtools.dev/contracts',
	'https://he.c0ff33a.uk/contracts'
];
export const PAGE = 1000;

export async function heFind<T>(
	contract: string,
	table: string,
	query: object,
	offset = 0
): Promise<T[]> {
	let last: unknown;
	for (const node of NODES) {
		try {
			const res = await fetch(node, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				signal: AbortSignal.timeout(15_000),
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					method: 'find',
					params: { contract, table, query, limit: PAGE, offset, indexes: [] }
				})
			});
			const body = await res.json();
			if (Array.isArray(body.result)) return body.result;
			last = body.error?.message ?? res.status;
		} catch (err) {
			last = err;
		}
	}
	throw new Error(`Hive Engine did not answer (${last}).`);
}
