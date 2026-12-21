import type { Handle } from '@sveltejs/kit';
import { cardOrigin, isIndexablePath, withSocialTags } from '$lib/seo';

export const handle: Handle = async ({ event, resolve }) => {
	const oldDomain = 'altera.vsc.eco';
	const newDomain = 'altera.magi.eco';

	if (event.url.hostname === oldDomain) {
		const newUrl = `https://${newDomain}${event.url.pathname}${event.url.search}`;

		return new Response(null, {
			status: 301,
			headers: {
				location: newUrl
			}
		});
	}

	// Chrome DevTools probes this on every local dev server — ignore it silently.
	if (event.url.pathname === '/.well-known/appspecific/com.chrome.devtools.json') {
		return new Response(null, { status: 204 });
	}

	// Each page is shared with its own card (owner 21.12). It has to happen
	// here: `(authed)/+layout.ts` sets `ssr = false`, so no route renders on
	// the server and no `<svelte:head>` ever reaches the HTML a crawler reads.
	// This shell does, on every request, rendered or not.
	// ...and from the host that served it, not from the canonical domain: dev
	// is a release ahead of production, so a card pinned to osaswap.com 404s
	// for every link shared from dev (owner 21.12).
	const origin = cardOrigin(event.url, event.request.headers);
	const response = await resolve(event, {
		transformPageChunk: ({ html }) => withSocialTags(html, event.url.pathname, origin)
	});

	// SEO: only the landing pages should be indexed. App pages behind the
	// wallet login render as an empty shell to a crawler, and dev hosts must
	// not compete with the production domain at all.
	const isDevHost = /(^|[.-])dev\./.test(event.url.hostname);
	const isHtml = response.headers.get('content-type')?.startsWith('text/html') ?? false;
	if (isHtml && (isDevHost || !isIndexablePath(event.url.pathname))) {
		response.headers.set('X-Robots-Tag', 'noindex');
	}

	// APP-08: baseline security headers. CSP is kept intentionally permissive
	// (self + inline styles + the API/GQL/indexer/Hive hosts already in use,
	// ws/wss, data: images) so it hardens framing/sniffing without breaking
	// the app. frame-ancestors 'none' is the primary clickjacking control.
	response.headers.set('X-Frame-Options', 'DENY');
	// ALTERA-CSP-PERMISSIVE-1 (row 69b): the site sent no HSTS, so a first
	// visit over http (or a downgrade) could be served a modified wallet. One
	// year, no includeSubDomains (a subdomain still served over http must not
	// be broken by this header); only over https, where browsers honour it.
	if (event.url.protocol === 'https:') {
		response.headers.set('Strict-Transport-Security', 'max-age=31536000');
	}
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
	// `script-src-elem` is listed alongside `script-src` because some browsers
	// consult it for <script> tag loads and fall back to `script-src` only
	// when it's absent.
	response.headers.set(
		'Content-Security-Policy',
		[
			"default-src 'self'",
			"script-src 'self' 'unsafe-inline' 'unsafe-eval'",
			"script-src-elem 'self' 'unsafe-inline'",
			"style-src 'self' 'unsafe-inline'",
			"img-src 'self' data: blob: https:",
			// fonts.reown.com is AppKit's own typeface, fetched by its wallet
			// modal. Blocked, the modal falls back to a system font and logs a
			// CSP violation on every visit; one named host, not a wildcard.
			"font-src 'self' data: https://fonts.reown.com",
			"connect-src 'self' https: wss: ws:",
			"frame-src 'self' https:",
			"frame-ancestors 'none'",
			"worker-src 'self'",
			"object-src 'none'",
			"base-uri 'self'",
			"form-action 'self'"
		].join('; ')
	);

	return response;
};
