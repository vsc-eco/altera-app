import { json } from '@sveltejs/kit';
import axios from 'axios';
import type { RequestHandler } from '@sveltejs/kit';
import type { CoinMarketResponse } from '$lib/currency/historical';
import { CMC_API_KEY } from '$env/static/private';
import { env } from '$env/dynamic/private';

export const GET: RequestHandler = async ({ url, request }) => {
	// APP-09: reject cross-origin callers so the CMC-keyed proxy is only
	// usable same-origin from the app itself.
	const allowedOrigin = (env.ALTERA_ORIGIN || url.origin).toLowerCase();
	const reqOrigin = request.headers.get('origin');
	if (reqOrigin === null || reqOrigin.toLowerCase() !== allowedOrigin) {
		return json({ error: 'forbidden' }, { status: 403 });
	}

	const id = url.searchParams.get('id');
	const time_start = url.searchParams.get('time_start');
	const time_end = url.searchParams.get('time_end');
	const interval = url.searchParams.get('interval') || '15m';

	try {
		const response = await axios.get<CoinMarketResponse>(
			'https://pro-api.coinmarketcap.com/v3/cryptocurrency/quotes/historical',
			{
				params: {
					id,
					time_start: time_start,
					time_end: time_end,
					interval,
					aux: 'price,quote_timestamp'
				},
				headers: {
					'X-CMC_PRO_API_KEY': CMC_API_KEY
				},
				// axios follows redirects and drops only Authorization, Cookie and
				// Proxy-Authorization on the way: the key header would go to any
				// host a redirect names. CoinMarketCap answers without one (24.12).
				maxRedirects: 0,
				// Only ends a hang (axios has no limit of its own): a slow answer
				// still makes the chart, as on main.
				timeout: 60_000
			}
		);
		return json(response.data);
	} catch (error) {
		console.error('CoinMarketCap API error:', error);
		return json({ error: 'Failed to fetch crypto data' }, { status: 500 });
	}
};
