/** Hive Engine's public nodes, of different operators. Read only. */
const NODES = [
	'https://api.hive-engine.com/rpc/contracts',
	'https://herpc.dtools.dev/contracts',
	'https://he.c0ff33a.uk/contracts',
	'https://enginerpc.com/contracts',
	'https://api.primersion.com/contracts'
];
export const PAGE = 1000;

export type HeFind = <T>(
	contract: string,
	table: string,
	query: object,
	newest?: boolean
) => Promise<T[]>;

/** The first of these nodes that answers. `newest`: only the row that came last. */
const from =
	(nodes: string[]): HeFind =>
	async <T>(contract: string, table: string, query: object, newest?: boolean) => {
		let last: unknown;
		for (const node of nodes) {
			try {
				const res = await fetch(node, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					signal: AbortSignal.timeout(15_000),
					body: JSON.stringify({
						jsonrpc: '2.0',
						id: 1,
						method: 'find',
						params: {
							contract,
							table,
							query,
							limit: newest ? 1 : PAGE,
							offset: 0,
							indexes: newest ? [{ index: '_id', descending: true }] : []
						}
					})
				});
				const body = await res.json();
				if (Array.isArray(body.result)) return body.result as T[];
				last = body.error?.message ?? res.status;
			} catch (err) {
				last = err;
			}
		}
		throw new Error(`Hive Engine did not answer (${last}).`);
	};

export const heFind = from(NODES);

/** For what goes on chain: what two nodes say, each asked on its own. */
export async function heAgreed<T>(read: (find: HeFind) => Promise<T>): Promise<T> {
	const said = new Set<string>();
	return Promise.any(
		NODES.map(async (node) => {
			const got = await read(from([node]));
			const text = JSON.stringify(got, (_, v) => (typeof v === 'bigint' ? `${v}` : v));
			if (said.has(text)) return got;
			said.add(text);
			throw new Error('Only one node says so.');
		})
	).catch(() => {
		throw new Error('No two Hive Engine nodes gave the same answer.');
	});
}
