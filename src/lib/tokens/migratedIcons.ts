/**
 * Logos of tokens that came over from Hive Engine.
 *
 * Copies of what their issuers set there, on our own server, so a logo does not
 * depend on a third site and nobody's page visit is reported to one. Only the
 * contract the migration made for a name gets the name's logo: anybody can deploy
 * another token and call it LEO.
 */
import { fetchIconNames, filesOpen, iconUrl } from '$lib/migrate/files';
import { readState } from '$lib/migrate/state';
import { DEX_ROUTER_CONTRACT_ID } from '../../client';

/** name -> its token contract, for the names that have a logo. */
const contracts = new Map<string, string>();
let names: Set<string> | null = null;

export function migratedIcon(symbol: string, contractId?: string): string | undefined {
	const name = symbol?.toLowerCase();
	const own = contracts.get(name);
	return own && (!contractId || contractId === own) ? iconUrl(name) : undefined;
}

/** Looks up which of these tokens came over. Never throws: a logo is an extra. */
export async function loadMigratedIcons(symbols: string[]): Promise<void> {
	try {
		if (!filesOpen()) return;
		names ??= new Set(await fetchIconNames());
		const wanted = [...new Set(symbols.map((s) => (s ?? '').toLowerCase()))].filter(
			(n) => names!.has(n) && !contracts.has(n)
		);
		if (!wanted.length) return;
		const list = (await readState(DEX_ROUTER_CONTRACT_ID, ['lst-he']))['lst-he'];
		if (!list) return;
		for (let i = 0; i < wanted.length; i += 100) {
			const part = wanted.slice(i, i + 100);
			const live = await readState(
				list,
				part.map((n) => `f|${n}`)
			);
			for (const n of part) if (live[`f|${n}`]) contracts.set(n, live[`f|${n}`]!);
		}
	} catch (err) {
		console.error('Failed to load token logos', err);
	}
}
