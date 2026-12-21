// Canonical public origin. The same build is served on several hostnames
// (osaswap.com, alterawallet.com, altera.okinoko.io, dev hosts); canonical links, the
// sitemap and structured data always point here so search engines
// consolidate them onto one domain.
export const SITE_URL = 'https://osaswap.com';

export const SITE_NAME = 'OsaSwap';
export const SITE_TITLE = 'OsaSwap - Swap native assets, no wrapped tokens, no custodian';
export const SITE_DESCRIPTION =
	'Swap real BTC, real DASH and real HIVE. Zero fees, non-custodial, any wallet. Powered by Magi Network.';

/** Pages that are meant to show up in search results. Everything else is the
 *  logged-in app and is sent with noindex. `/` (swap) and `/pools` render
 *  for logged-out visitors (see `redesign/publicRoutes.ts`), which is what
 *  makes them worth crawling. `/login` was here too, for its canonical tag;
 *  the route is now a 308 to `/`, which carries that tag itself. */
export const INDEXABLE_PATHS = ['/', '/pools'] as const;
export const SITEMAP_PATHS = ['/', '/pools'] as const;

export function isIndexablePath(pathname: string): boolean {
	return (INDEXABLE_PATHS as readonly string[]).includes(pathname);
}

/** schema.org description of the site, embedded as JSON-LD on the landing page. */
export const STRUCTURED_DATA = {
	'@context': 'https://schema.org',
	'@graph': [
		{
			'@type': 'WebSite',
			'@id': `${SITE_URL}/#website`,
			url: `${SITE_URL}/`,
			name: SITE_NAME,
			description: SITE_DESCRIPTION
		},
		{
			'@type': 'WebApplication',
			'@id': `${SITE_URL}/#app`,
			name: SITE_NAME,
			url: `${SITE_URL}/`,
			description: SITE_DESCRIPTION,
			applicationCategory: 'FinanceApplication',
			operatingSystem: 'Any',
			browserRequirements: 'Requires JavaScript',
			offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }
		}
	]
};
