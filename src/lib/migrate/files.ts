/** What our service publishes for the migration page (he-migration, deploy/README.md). */
import { env } from '$env/dynamic/public';
import { isVscTestnet } from '../../client';

const MAINNET = 'https://lumensocial.net/magi-files';

/**
 * Mainnet has an address of its own; an empty PUBLIC_MIGRATION_FILES_URL on the server closes
 * the page again. With commas it is several places: both our machines make the same lists,
 * and the next one is asked when one is away.
 */
const bases = () =>
	(isVscTestnet()
		? (env.PUBLIC_MIGRATION_FILES_URL_TESTNET ?? '')
		: (env.PUBLIC_MIGRATION_FILES_URL ?? MAINNET)
	)
		.split(',')
		.map((b) => b.trim().replace(/\/+$/, ''))
		.filter(Boolean);

export const filesOpen = () => bases().length > 0;

async function get(path: string, cache: RequestCache = 'no-store'): Promise<Response> {
	let last: unknown = new Error('No address for the files is set.');
	for (const base of bases()) {
		try {
			const res = await fetch(`${base}/${path}`, { cache, signal: AbortSignal.timeout(60_000) });
			if (res.ok) return res;
			last = new Error(`Could not read ${path} (${res.status}).`);
		} catch (err) {
			last = err;
		}
	}
	throw last;
}

/** `token` takes a migration, `new` starts from nothing. */
export type Kind = 'token' | 'new' | 'stake' | 'pool';
export type Build = { code: string; proof: unknown };

/** The approved builds, with proofs that hold for one election only. */
export const fetchBuilds = async (): Promise<{ epoch: number; builds: Record<Kind, Build> }> =>
	(await get('builds.json')).json();

/**
 * As counted up to a Hive block: contracts that are paid and not used, by name, and what
 * lies there for new tokens, in thousandths by the payment's memo.
 */
export const fetchPaid = async (): Promise<{
	block: number;
	deploys: Record<string, number>;
	orders?: Record<string, number>;
}> => (await get('paid.json')).json();

/** Names with a logo at `iconUrl`, taken from Hive Engine (he-migration, cmd/icons). */
export const fetchIconNames = async (): Promise<string[]> =>
	(await get('icons/names.json', 'default')).json();
export const iconUrl = (name: string) => `${bases()[0]}/icons/${name}.png`;

/** Logos owners set themselves (he-migration, logos): contract -> which picture. */
export const fetchOwnLogos = async (): Promise<Record<string, string>> =>
	(await get('icons/own.json', 'no-cache')).json();
export const ownLogoUrl = (contract: string, which: string) => `${iconUrl(contract)}?${which}`;

/** Of one name, see service.go. */
export type NameStatus = {
	/** The click's block. */
	request?: string;
	code?: 'soon' | 'other' | 'often' | 'issuer' | 'staking' | 'old' | 'trouble';
	/** Clicks that are still answered at once. */
	left: number;
	/** With none left: when a click is answered again, in unix seconds. */
	next?: number;
};

/** Why a snapshot is still to come. Without an answer the page just does not say. */
export const fetchStatus = async (name: string): Promise<NameStatus | null> => {
	try {
		return (await (await get('status.json')).json()).names?.[name] ?? null;
	} catch {
		return null;
	}
};
