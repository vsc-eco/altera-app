// Canonical public origin. The same build is served on several hostnames
// (osaswap.com, alterawallet.com, altera.okinoko.io, dev hosts); canonical links, the
// sitemap and structured data always point here so search engines
// consolidate them onto one domain.
export const SITE_URL = 'https://osaswap.com';

export const SITE_NAME = 'OsaSwap';
export const SITE_TITLE = 'OsaSwap - Swap native assets, no wrapped tokens, no custodian';
export const SITE_DESCRIPTION =
	'Swap real BTC, real ETH and real USDC. Zero transfer fees, non-custodial, any wallet. Powered by Magi Network.';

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

/**
 * The social card a path is shared with: what Discord, Slack, X and iMessage
 * draw when someone pastes the link.
 *
 * Every page gets its own (owner 21.12). The whole app is `ssr: false`
 * (`(authed)/+layout.ts`), so a crawler never runs a line of our JavaScript
 * and never sees a `<svelte:head>`: the only head it reads is `app.html`.
 * That is why these are not set per route in the pages themselves — they are
 * swapped into the shell by `hooks.server.ts`, which runs for every request
 * whether the page renders on the server or not.
 *
 * The images live in `static/og/` and are built from `tools/og-cards/`.
 */
export type SocialCard = { title: string; description: string; image: string };

export const DEFAULT_CARD: SocialCard = {
	title: 'OsaSwap - Swap native assets, no bridges',
	description: SITE_DESCRIPTION,
	image: 'og/default.png'
};

const CARDS: Record<string, SocialCard> = {
	'/pools': {
		title: 'Liquidity pools · OsaSwap',
		description: 'Every pool on Magi: depth, fees and what your share is worth.',
		image: 'og/pools.png'
	},
	'/market': {
		title: 'NFT market · OsaSwap',
		description: 'Buy, sell and bid on Magi NFTs, paid in the token you hold.',
		image: 'og/market.png'
	},
	'/stake': {
		title: 'Stake HBD · OsaSwap',
		description: 'Earn on your HBD without handing it to anyone.',
		image: 'og/stake.png'
	},
	'/portfolio': {
		title: 'Your assets · OsaSwap',
		description: 'Every balance you hold on Magi and its mainnets, in one place.',
		image: 'og/portfolio.png'
	},
	'/dashboard': {
		title: 'Dashboard · OsaSwap',
		description: 'What your account is doing on Magi, at a glance.',
		image: 'og/dashboard.png'
	},
	'/deposit': {
		title: 'Deposit · OsaSwap',
		description: 'Bring BTC, ETH, USDC or HIVE onto Magi from any wallet.',
		image: 'og/deposit.png'
	},
	'/withdraw': {
		title: 'Withdraw · OsaSwap',
		description: 'Send your assets back to their own chain, natively.',
		image: 'og/withdraw.png'
	},
	'/transfer': {
		title: 'Send · OsaSwap',
		description: 'Pay a Hive name, an Ethereum address or a Bitcoin address.',
		image: 'og/transfer.png'
	},
	'/receive': {
		title: 'Receive · OsaSwap',
		description: 'Your addresses for being paid on Magi and on every mainnet.',
		image: 'og/receive.png'
	},
	'/transactions': {
		title: 'Transactions · OsaSwap',
		description: 'Every swap, deposit and payout your account has made.',
		image: 'og/transactions.png'
	},
	'/custom-tokens': {
		title: 'Magi tokens and NFTs · OsaSwap',
		description: 'Issue a token or a collection on Magi, and trade it the same day.',
		image: 'og/custom-tokens.png'
	},
	'/migrate': {
		title: 'Move a Hive Engine token to Magi · OsaSwap',
		description: 'Everybody who holds it gets the same balance on Magi, and it gets a pool.',
		image: 'og/migrate.png'
	},
	'/witness-assistant': {
		title: 'Run a Magi witness · OsaSwap',
		description: 'Announce a node, take a seat and sign blocks on Magi.',
		image: 'og/witness.png'
	},
	'/hive-account': {
		title: 'Connect a Hive account · OsaSwap',
		description: 'Sign with Keychain, HiveAuth, Ledger, Peak Vault or MetaMask.',
		image: 'og/hive-account.png'
	},
	'/preferences': {
		title: 'App preferences · OsaSwap',
		description: 'Theme, network and which servers OsaSwap talks to.',
		image: 'og/preferences.png'
	}
};

/** Every card, for the test that proves each image is really in `static/`. */
export const ALL_CARDS: readonly SocialCard[] = [DEFAULT_CARD, ...Object.values(CARDS)];

/**
 * The card for a path.
 *
 * A page nested under a section is that section's page — the contract-update
 * screen under `/witness-assistant` is still the witness screen — so the
 * nearest listed ancestor wins before the default does. Without that, the one
 * genuinely shareable deep link in the app (a specific proposal) would have
 * gone out labelled "Swap native assets".
 *
 * A trailing slash is the same page. Anything with no ancestor listed falls
 * back to the swap card, which is what the domain itself is shared with.
 */
export function socialCard(pathname: string): SocialCard {
	const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
	if (CARDS[path]) return CARDS[path];
	const segments = path.split('/').filter(Boolean);
	// Longest ancestor first, so a deeper section always beats a shallower one.
	for (let i = segments.length - 1; i > 0; i--) {
		const ancestor = `/${segments.slice(0, i).join('/')}`;
		if (CARDS[ancestor]) return CARDS[ancestor];
	}
	return DEFAULT_CARD;
}

/**
 * Hosts a card may be served from.
 *
 * The card URLs used to be pinned to `SITE_URL`, which is right for a
 * canonical link and wrong for an image: dev.osaswap.com advertised
 * `https://osaswap.com/og/default.png`, and production is a release behind
 * dev, so the file 404'd and the embed came through with a title, a
 * description and no picture at all (owner 21.12 — and it will do the same
 * for every link shared from a host before production catches up).
 *
 * So the card points at the host that served the page. The list is a list
 * because `Host` is attacker-controlled: an unrecognised one falls back to
 * `SITE_URL` rather than letting a request name where our own image lives.
 */
const CARD_HOSTS = [
	/^(.+\.)?osaswap\.com$/,
	/^(.+\.)?alterawallet\.com$/,
	/^(.+\.)?okinoko\.io$/,
	/^(.+\.)?magi\.eco$/,
	/^localhost$/,
	/^127\.0\.0\.1$/
];

/**
 * The origin to build a card's URLs from: the one that served the page when
 * we recognise it, else the canonical site.
 *
 * Read from the forwarded headers rather than `url.origin`, because both
 * production and dev sit behind Cloudflare and adapter-node's own view of the
 * origin depends on an `ORIGIN` env var this repo does not set.
 */
export function cardOrigin(url: URL, headers: Headers): string {
	const forwarded = headers.get('x-forwarded-host') ?? headers.get('host') ?? url.host;
	if (!forwarded || !/^[a-z0-9.:[\]-]+$/i.test(forwarded)) return SITE_URL;
	const hostname = forwarded.split(':')[0].toLowerCase();
	if (!CARD_HOSTS.some((h) => h.test(hostname))) return SITE_URL;
	// Only the first value: a forwarded header can carry a list.
	const proto = (headers.get('x-forwarded-proto') ?? url.protocol.replace(':', ''))
		.split(',')[0]
		.trim()
		.toLowerCase();
	return `${proto === 'http' ? 'http' : 'https'}://${forwarded}`;
}

const escapeAttr = (v: string) =>
	v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const SOCIAL_START = '<!-- social:start -->';
export const SOCIAL_END = '<!-- social:end -->';

/** The og/twitter block for a path, markers included so the result can be
 *  swapped again and so the shell is readable in view-source. */
export function socialTags(pathname: string, origin: string = SITE_URL): string {
	const card = socialCard(pathname);
	const url = `${origin}${pathname === '/' ? '/' : pathname}`;
	const image = `${origin}/${card.image}`;
	const tag = (attr: 'property' | 'name', key: string, value: string) =>
		`\t\t<meta ${attr}="${key}" content="${escapeAttr(value)}" />`;
	return [
		`\t\t${SOCIAL_START}`,
		tag('property', 'og:type', 'website'),
		tag('property', 'og:site_name', SITE_NAME),
		tag('property', 'og:url', url),
		tag('property', 'og:title', card.title),
		tag('property', 'og:description', card.description),
		tag('property', 'og:image', image),
		tag('property', 'og:image:width', '1200'),
		tag('property', 'og:image:height', '630'),
		tag('property', 'og:image:alt', card.title),
		tag('name', 'twitter:card', 'summary_large_image'),
		tag('name', 'twitter:title', card.title),
		tag('name', 'twitter:description', card.description),
		tag('name', 'twitter:image', image),
		`\t\t${SOCIAL_END}`
	].join('\n');
}

/** Swap the shell's default block for this path's. Returns the html untouched
 *  when the markers are not both in it — `transformPageChunk` can be handed a
 *  piece of the document rather than all of it. */
export function withSocialTags(html: string, pathname: string, origin?: string): string {
	const start = html.indexOf(SOCIAL_START);
	const end = html.indexOf(SOCIAL_END);
	if (start === -1 || end === -1 || end < start) return html;
	const lineStart = html.lastIndexOf('\n', start) + 1;
	return (
		html.slice(0, lineStart) + socialTags(pathname, origin) + html.slice(end + SOCIAL_END.length)
	);
}
