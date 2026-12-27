import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import axios from 'axios';

vi.mock('$env/static/private', () => ({ CMC_API_KEY: 'test-cmc-key' }));

const { GET } = await import('./+server');

// Real local servers and axios's own redirect handling; only CoinMarketCap's
// host is pointed at the first server.
type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const servers: Server[] = [];
async function serve(handler: Handler, host = '127.0.0.1'): Promise<string> {
	const s = createServer(handler);
	servers.push(s);
	await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
	return `http://${host}:${(s.address() as AddressInfo).port}`;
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

const realGet = axios.get.bind(axios);
function cmcAt(base: string) {
	vi.spyOn(axios, 'get').mockImplementation((url, config) =>
		realGet(String(url).replace('https://pro-api.coinmarketcap.com', base), config)
	);
}
const event = () => {
	const url = new URL('https://osaswap.test/api/coin-market-data?id=1');
	const request = new Request(url, { headers: { origin: url.origin } });
	return { url, request } as unknown as Parameters<typeof GET>[0];
};

describe('api/coin-market-data', () => {
	it('passes the quotes through, with the key', async () => {
		let key: string | undefined;
		cmcAt(
			await serve((req, res) => {
				key = req.headers['x-cmc_pro_api_key'] as string;
				res.setHeader('content-type', 'application/json');
				res.end(JSON.stringify({ data: { quotes: [] } }));
			})
		);
		const res = await GET(event());
		expect(res.status).toBe(200);
		expect(key).toBe('test-cmc-key');
	});

	it('never carries the key across a redirect', async () => {
		const seen: (string | undefined)[] = [];
		const other = await serve((req, res) => {
			seen.push(req.headers['x-cmc_pro_api_key'] as string | undefined);
			res.setHeader('content-type', 'application/json');
			res.end('{}');
		}, 'localhost');
		cmcAt(
			await serve((_req, res) => {
				res.writeHead(302, { location: other + '/' });
				res.end();
			})
		);
		const res = await GET(event());
		expect(seen).toEqual([]);
		expect(res.status).toBe(500);
	});

	// Mainnet flakiness: the bound only ends a hang. Time runs 100 times faster
	// here (the route's timeout is divided by 100): an answer at 450 ms stands
	// for 45 s, which main (axios has no limit) still turned into a chart.
	function scaledCmcAt(base: string) {
		let timeout: number | undefined;
		vi.spyOn(axios, 'get').mockImplementation((url, config) => {
			timeout = config?.timeout;
			return realGet(String(url).replace('https://pro-api.coinmarketcap.com', base), {
				...config,
				timeout: (config?.timeout ?? 0) / 100
			});
		});
		return () => timeout;
	}

	it('a CoinMarketCap 45 s slow still gives the chart', async () => {
		scaledCmcAt(
			await serve((_req, res) => {
				setTimeout(() => {
					res.setHeader('content-type', 'application/json');
					res.end(JSON.stringify({ data: { quotes: [] } }));
				}, 450);
			})
		);
		const res = await GET(event());
		expect(res.status).toBe(200);
	});

	it('a CoinMarketCap that never answers is cut off at 60 s, not held for ever', async () => {
		const seenTimeout = scaledCmcAt(await serve(() => {}));
		const res = await GET(event());
		expect(res.status).toBe(500);
		expect(seenTimeout()).toBe(60_000);
	});
});
