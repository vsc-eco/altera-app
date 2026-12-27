import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { probeHiveRpc, probeVscApi } from './probes';

// The probes run on OsaSwap's server (api/node-probe). A listed node that
// redirects must not send that server to a host off the list: real local
// servers, the real fetch.
type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const servers: Server[] = [];
async function serve(handler: Handler): Promise<string> {
	const s = createServer(handler);
	servers.push(s);
	await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
	return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
afterEach(async () => {
	await Promise.all(
		servers.splice(0).map(
			(s) =>
				new Promise<void>((r) => {
					s.closeAllConnections();
					s.close(() => r());
				})
		)
	);
});

const answer = (res: ServerResponse, body: unknown) => {
	res.setHeader('content-type', 'application/json');
	res.end(JSON.stringify(body));
};
const redirectTo = (target: string) => (req: IncomingMessage, res: ServerResponse) => {
	res.writeHead(307, { location: target + (req.url ?? '/') });
	res.end();
};

describe('node probes refuse a redirect', () => {
	it('Hive: a redirecting node is a failure, not the fresher host it points to', async () => {
		let internalHits = 0;
		const internal = await serve((_req, res) => {
			internalHits++;
			answer(res, { result: { head_block_number: 999_999_999 } });
		});
		const direct = await serve((_req, res) => answer(res, { result: { head_block_number: 100 } }));
		const redirecting = await serve(redirectTo(internal));
		expect(await probeHiveRpc([redirecting, direct])).toBe(direct);
		expect(internalHits).toBe(0);
	});

	it('Magi API: the same', async () => {
		let internalHits = 0;
		const internal = await serve((_req, res) => {
			internalHits++;
			answer(res, { data: { localNodeInfo: { last_processed_block: 999_999_999 } } });
		});
		const direct = await serve((_req, res) =>
			answer(res, { data: { localNodeInfo: { last_processed_block: 100 } } })
		);
		const redirecting = await serve(redirectTo(internal));
		expect(await probeVscApi([redirecting, direct])).toBe(direct);
		expect(internalHits).toBe(0);
	});
});
