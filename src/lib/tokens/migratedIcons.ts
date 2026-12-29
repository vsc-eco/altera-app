/**
 * Logos of tokens: what an owner set here, and of those that came over from Hive Engine what
 * their issuer had there.
 *
 * Copies of what their issuers set there, on our own server, so a logo does not
 * depend on a third site and nobody's page visit is reported to one. Only the
 * contract the migration made for a name gets the name's logo: anybody can deploy
 * another token and call it LEO.
 */
import { SvelteMap } from 'svelte/reactivity';
import { fetchIconNames, fetchOwnLogos, filesOpen, iconUrl, ownLogoUrl } from '$lib/migrate/files';
import { readState } from '$lib/migrate/state';
import { DEX_ROUTER_CONTRACT_ID } from '../../client';

// Logos come after the lists that show them: a list looks again when one is here.
/** name -> its token contract, for the names that have a logo. */
const contracts = new SvelteMap<string, string>();
let names: Set<string> | null = null;
/** Set by the owner: by contract, and by the name OsaSwap trades that contract under. */
const own = new SvelteMap<string, string>();
const ownByName = new SvelteMap<string, string>();

export const ownLogo = (symbol: string, contractId?: string): string | undefined =>
	contractId ? own.get(contractId) : ownByName.get(symbol?.toLowerCase());

/** In this tab at once, before our machines have it. */
export function showLogo(contractId: string, symbol: string, url: string) {
	own.set(contractId, url);
	if (ownByName.has(symbol.toLowerCase())) ownByName.set(symbol.toLowerCase(), url);
}

/** The logo a Hive Engine token brings along, before it has moved. */
export async function heLogo(name: string): Promise<string | undefined> {
	try {
		names ??= new Set(await fetchIconNames());
		return names.has(name) ? iconUrl(name) : undefined;
	} catch {
		return undefined;
	}
}

/** Which of these tokens have a logo of their owner's. Never throws. */
export async function loadOwnLogos(
	tokens: Array<{ contract_id: string; symbol: string }>
): Promise<void> {
	try {
		if (!filesOpen()) return;
		const set = await fetchOwnLogos();
		const mine = tokens.filter((t) => set[t.contract_id]);
		for (const t of mine) own.set(t.contract_id, ownLogoUrl(t.contract_id, set[t.contract_id]));
		// Two tokens can have one name. A pool's is the one the router knows.
		for (let i = 0; i < mine.length; i += 100) {
			const part = mine.slice(i, i + 100);
			const key = (t: { symbol: string }) => `asset-${t.symbol.toLowerCase()}`;
			const router = await readState(DEX_ROUTER_CONTRACT_ID, [...new Set(part.map(key))]);
			for (const t of part)
				if (JSON.parse(router[key(t)] ?? '{}').mapping_contract === t.contract_id)
					ownByName.set(t.symbol.toLowerCase(), own.get(t.contract_id)!);
		}
	} catch (err) {
		console.warn('No logos set by owners', err);
	}
}

export function migratedIcon(symbol: string, contractId?: string): string | undefined {
	const name = symbol?.toLowerCase();
	const moved = contracts.get(name);
	return moved && (!contractId || contractId === moved) ? iconUrl(name) : undefined;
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
