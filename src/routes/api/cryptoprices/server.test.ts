import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { GET } from './+server';

// Real local servers and the real fetch; only v4v.app's host is pointed at
// the first one.
type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const servers: Server[] = [];
async function serve(handler: Handler): Promise<string> {
	const s = createServer(handler);
	servers.push(s);
	await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
	return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
afterEach(async () => {
	vi.restoreAllMocks();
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

const event = (upstream: string) => {
	const url = new URL('https://osaswap.test/api/cryptoprices');
	const request = new Request(url, { headers: { 'sec-fetch-site': 'same-origin' } });
	const fetchVia = ((input: RequestInfo | URL, init?: RequestInit) =>
		fetch(String(input).replace(/^https:\/\/(dev)?api\.v4v\.app/, upstream), init)) as typeof fetch;
	return { url, request, fetch: fetchVia } as unknown as Parameters<typeof GET>[0];
};

describe('api/cryptoprices', () => {
	it('passes the prices through', async () => {
		const up = await serve((_req, res) => res.end(JSON.stringify({ hive: { usd: 0.2 } })));
		const res = await GET(event(up));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ hive: { usd: 0.2 } });
	});

	it('refuses a redirect: the server never asks the host it points to', async () => {
		let internalHits = 0;
		const internal = await serve((_req, res) => {
			internalHits++;
			res.end(JSON.stringify({ internal: 'only' }));
		});
		const up = await serve((_req, res) => {
			res.writeHead(302, { location: internal + '/' });
			res.end();
		});
		const res = await GET(event(up));
		expect(res.status).toBe(502);
		expect(JSON.stringify(await res.json())).not.toContain('internal');
		expect(internalHits).toBe(0);
	});

	it('a slow upstream (40 s): its prices, not a refusal', async () => {
		// Time scaled down 100 times: the cut-off fires after ms / 100 real ms,
		// v4v answers after 400 ms (40 s).
		const realTimeout = AbortSignal.timeout.bind(AbortSignal);
		vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => realTimeout(ms / 100));
		const up = await serve((_req, res) => {
			setTimeout(() => res.end(JSON.stringify({ hive: { usd: 0.2 } })), 400);
		});
		const res = await GET(event(up));
		expect(res.status).toBe(200);
	});

	it('gives up on an upstream that never answers (bounded at 60 s)', async () => {
		const up = await serve(() => {});
		const ctrl = new AbortController();
		const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(ctrl.signal);
		const pending = GET(event(up));
		setTimeout(() => ctrl.abort(new DOMException('timed out', 'TimeoutError')), 50);
		expect((await pending).status).toBe(502);
		expect(timeout).toHaveBeenCalledWith(60_000);
	});
});
