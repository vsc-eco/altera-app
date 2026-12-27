import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { POST } from './+server';

// Two real local servers and the real fetch: only the bot's host is pointed
// at the first one, so redirect and abort behaviour is fetch's own.
type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const servers: Server[] = [];
async function serve(handler: Handler): Promise<string> {
	const s = createServer(handler);
	servers.push(s);
	await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
	return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

const realFetch = globalThis.fetch;
let internalHits = 0;
let internal = '';

beforeEach(async () => {
	internalHits = 0;
	internal = await serve((_req, res) => {
		internalHits++;
		res.end('address mapping created: INTERNAL-ONLY-ANSWER -> x');
	});
});
afterEach(async () => {
	globalThis.fetch = realFetch;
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

function botAt(base: string) {
	globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
		realFetch(String(input).replace('https://btc.magi.milohpr.com', base), init)) as typeof fetch;
}

const event = () => {
	const url = new URL('https://osaswap.test/api/mapping-bot');
	const request = new Request(url, {
		method: 'POST',
		headers: { origin: url.origin, 'content-type': 'application/json' },
		body: JSON.stringify({ instruction: 'swap_to=hive:alice', network: 'mainnet' })
	});
	return { request, url } as unknown as Parameters<typeof POST>[0];
};

describe('api/mapping-bot', () => {
	it('returns the address the bot names', async () => {
		botAt(
			await serve((_req, res) =>
				res.end('address mapping created: bc1qexample -> swap_to=hive:alice')
			)
		);
		const res = await POST(event());
		expect(await res.json()).toMatchObject({ address: 'bc1qexample' });
	});

	it('refuses a redirect: the server never asks the host it points to', async () => {
		botAt(
			await serve((_req, res) => {
				res.writeHead(307, { location: internal + '/latest/meta-data' });
				res.end();
			})
		);
		await expect(POST(event())).rejects.toMatchObject({ status: 502 });
		expect(internalHits).toBe(0);
	});

	it('a bot that uses its own 45 s (three steps of up to 15 s): its address, not a refusal', async () => {
		// Time scaled down 100 times: the cut-off fires after ms / 100 real ms,
		// the bot answers after 450 ms (45 s).
		const realTimeout = AbortSignal.timeout.bind(AbortSignal);
		vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => realTimeout(ms / 100));
		botAt(
			await serve((_req, res) => {
				setTimeout(() => res.end('address mapping created: bc1qslow -> swap_to=hive:alice'), 450);
			})
		);
		const res = await POST(event());
		expect(await res.json()).toMatchObject({ address: 'bc1qslow' });
	});

	it('gives up on a bot that never answers (bounded at 60 s)', async () => {
		botAt(await serve(() => {}));
		const ctrl = new AbortController();
		const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(ctrl.signal);
		const pending = POST(event());
		setTimeout(() => ctrl.abort(new DOMException('timed out', 'TimeoutError')), 50);
		await expect(pending).rejects.toMatchObject({ status: 502 });
		expect(timeout).toHaveBeenCalledWith(60_000);
	});
});
