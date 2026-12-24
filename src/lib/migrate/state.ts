/**
 * Where a Hive Engine token's migration stands. The page keeps no progress of
 * its own: every look reads the chain, so it can be closed at any point and
 * opened again on another computer.
 *
 * The one exception is a deploy that was signed and has not shown up yet. Its
 * contract id is known from the transaction, and it is kept in this browser,
 * because offering the button again would cost the issuer a second 10 HBD.
 */
import { ContractsByStore, GetStateByKeysStore } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { DEX_ROUTER_CONTRACT_ID, vscNetworkId } from '../../client';
import { listingKey, parseListing } from '$lib/pools/listing';
import { contractIdOf, parseEntry, type Entry } from './lists';
import { fetchBuilds, fetchPools, type Kind } from './files';

/** List contract `requestLife`: a click is good for a day. */
const REQUEST_LIFE = 28_800;
/** A deploy that has not shown up after this many blocks never will. */
const LOST = 100;
/** Set by the pool's init (dex `types.KeyMigrateVer`). */
const POOL_READY = 'mv';

export type Step =
	| 'closed' // listing is not open on the router
	| 'taken' // Magi already has a token of this name
	| 'unknown' // no such Hive Engine token on the DAO's list
	| 'stays' // the name of a large coin, or a wrapped coin: never moves
	| 'not_issuer'
	| 'stopped' // the DAO stopped new migrations
	| 'request'
	| 'snapshot' // waits for the two services
	| 'deploy_token'
	| 'start' // init_migration
	| 'deploy_stake'
	| 'attach_stake' // init_stake
	| 'token_batches'
	| 'stake_batches'
	| 'finalize'
	| 'list_token'
	| 'approval' // waits for the DAO, see `byApproval`
	| 'pool' // waits for the fee account's deploy
	| 'init_pool'
	| 'list_pool'
	| 'done';

export type Migration = {
	step: Step;
	name: string;
	symbol: string;
	issuer?: string;
	/** The list contract and the network id in its hash chain. */
	list: string;
	network: string;
	/** A large coin's name, or a token that stands for something elsewhere: vsc.dao
	 *  approves the listing. */
	byApproval?: boolean;
	/** Hive block of the open request. */
	block?: number;
	/** A request that nobody claimed in time. */
	lapsed?: boolean;
	entry?: Entry | null;
	token?: string;
	stake?: string;
	pool?: string;
	/** The next batch, while batches go in. */
	batch?: number;
	/** A deploy is on its way. */
	sent?: boolean;
	/** The last deploy never came. */
	lost?: boolean;
};

type State = Record<string, string | undefined>;

export async function readState(contract: string, keys: string[]): Promise<State> {
	const res = await queryOnce(new GetStateByKeysStore(), {
		variables: { contractId: contract, keys },
		policy: 'NetworkOnly'
	});
	const s = res.data?.getStateByKeys as Record<string, string | null> | null | undefined;
	// What a node says about a contract nobody has called yet (state_read.go, cid.Parse).
	if (res.errors?.some((e) => e.message.includes('cid too short'))) return {};
	if (!s) throw new Error('The Magi node did not answer. Trying again.');
	return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v || undefined]));
}

type Found = { id: string; code?: string | null; owner?: string | null };

export async function contracts(by: { id?: string; code?: string }, limit = 100, offset = 0) {
	const res = await queryOnce(new ContractsByStore(), {
		variables: { ...by, limit, offset },
		policy: 'NetworkOnly'
	});
	const at = res.data?.localNodeInfo;
	if (!at) throw new Error('The Magi node did not answer. Trying again.');
	return {
		rows: (res.data?.findContract ?? []) as Found[], // null when there is none
		block: Number(at.last_processed_block),
		epoch: Number(at.epoch)
	};
}

/** Magi's last block and election. */
export const chainNow = () => contracts({ id: 'none' }, 1);

const savedKey = (name: string, kind: Kind) => `he-migrate:${vscNetworkId}:${name}:${kind}`;

/** Called with a deploy's transaction the moment Hive has it. */
export function rememberDeploy(name: string, kind: Kind, tx: string, block: number) {
	localStorage.setItem(savedKey(name, kind), JSON.stringify({ tx, block }));
}

/**
 * The owner's own contract of this kind that nothing uses yet: the one
 * this browser deployed, or any other with the approved code.
 */
export async function deployed(
	name: string,
	kind: Kind,
	owner: string,
	block: number,
	notThese: string[] = []
): Promise<{ id?: string; sent?: boolean; lost?: boolean }> {
	const usedKey = { token: 'mig', new: 'isInit', stake: 'cfg', pool: POOL_READY }[kind];
	const unused = async (id: string) =>
		!notThese.includes(id) && !(await readState(id, [usedKey]))[usedKey];
	const saved = localStorage.getItem(savedKey(name, kind));
	let lost = false;
	if (saved) {
		const { tx, block: at } = JSON.parse(saved) as { tx: string; block: number };
		const id = contractIdOf(tx);
		if ((await contracts({ id })).rows.length) {
			if (await unused(id)) return { id };
		} else if (block < at + LOST) return { sent: true };
		else lost = true;
	}
	const { builds } = await fetchBuilds();
	for (let offset = 0; ; offset += 100) {
		const { rows } = await contracts({ code: builds[kind].code }, 100, offset);
		for (const c of rows) if (c.owner === owner && (await unused(c.id))) return { id: c.id };
		if (rows.length < 100) return { lost };
	}
}

/**
 * Whether a staking contract of this owner already serves the token. The indexer says
 * so a little later, and in between a second contract would cost a second fee.
 */
export async function hasStaking(token: string, owner: string): Promise<boolean> {
	const { builds } = await fetchBuilds();
	for (let offset = 0; ; offset += 100) {
		const { rows } = await contracts({ code: builds.stake.code }, 100, offset);
		for (const c of rows)
			if (c.owner === owner && (await readState(c.id, ['cfg']))['cfg']?.split('|')[3] === token)
				return true;
		if (rows.length < 100) return false;
	}
}

/** Whether two looks show the same thing to sign. */
export const sameStep = (a: Migration, b: Migration) =>
	a.step === b.step &&
	a.batch === b.batch &&
	a.block === b.block &&
	a.token === b.token &&
	a.stake === b.stake &&
	a.pool === b.pool &&
	!a.sent === !b.sent;

/** `me` is a Hive account name. */
export async function readMigration(symbol: string, me: string): Promise<Migration> {
	const name = symbol.replaceAll('.', '').toLowerCase();
	const owner = `hive:${me}`;
	const [asset, blocked] = [`asset-${name}`, `lst-block-${name}`];
	const router = await readState(DEX_ROUTER_CONTRACT_ID, [
		'lst-open',
		'lst-he',
		listingKey(name),
		asset,
		blocked
	]);
	const list = router['lst-he'] ?? '';
	const m: Migration = { step: 'closed', name, symbol, list, network: '' };
	if (!list || !router['lst-open']) return m;
	const listing = parseListing(router[listingKey(name)]);
	// The router would only say so at the last step, after every fee is paid.
	if (router[asset] && !listing) return { ...m, step: 'taken' };

	const l = await readState(list, [
		'net',
		'stop',
		...['r|', 'q|', 'e|', 'c|', 's|', 'sd|', 'f|'].map((k) => k + name)
	]);
	const at = (k: string) => l[`${k}|${name}`];
	const [issuer, dotted] = (at('r') ?? '').split('|');
	// A name stands for one Hive Engine symbol: A.B is not AB.
	if (!issuer || (dotted || name.toUpperCase()) !== symbol) {
		const wrapped = /^SWAP\.|\.SWAP$/.test(symbol);
		return { ...m, step: wrapped || (!issuer && router[blocked]) ? 'stays' : 'unknown' };
	}
	Object.assign(m, {
		issuer,
		byApproval: !!router[blocked],
		network: l['net'] ?? '',
		block: at('q') ? Number(at('q')) : undefined,
		entry: parseEntry(at('e')),
		token: at('f') ?? at('c'),
		stake: at('s')
	});
	const go = (step: Step, more: Partial<Migration> = {}): Migration => ({ ...m, ...more, step });

	if (listing?.pool) return go('done', { token: listing.token, pool: listing.pool });
	if (issuer !== me) return go('not_issuer');

	if (listing) {
		const pool = (await fetchPools())[name];
		if (!pool) return go('pool');
		const ready = (await readState(pool, [POOL_READY]))[POOL_READY];
		return go(ready ? 'list_pool' : 'init_pool', { pool });
	}
	if (at('f')) {
		const pending = `lst-pend-${name}-${m.token}`;
		return go(
			(await readState(DEX_ROUTER_CONTRACT_ID, [pending]))[pending] ? 'approval' : 'list_token'
		);
	}
	if (at('c')) {
		const batch = (s: State) => Number((s['mig_cur'] ?? '0').split('|')[0]);
		const { block } = await chainNow();
		if (m.entry?.stake && !m.stake) {
			const d = await deployed(name, 'stake', owner, block);
			return go(d.id ? 'attach_stake' : 'deploy_stake', { ...d, stake: d.id });
		}
		const t = await readState(m.token!, ['mig', 'mig_cur']);
		if (t['mig'] === 'run') return go('token_batches', { batch: batch(t) });
		if (m.stake && !at('sd')) {
			return go('stake_batches', { batch: batch(await readState(m.stake, ['mig_cur'])) });
		}
		return go('finalize');
	}
	if (l['stop']) return go('stopped');
	if (!m.block) return go('request');
	const { block } = await chainNow();
	if (block > m.block + REQUEST_LIFE) return go('request', { lapsed: true, entry: null });
	if (!m.entry) return go('snapshot');
	const d = await deployed(name, 'token', owner, block);
	return go(d.id ? 'start' : 'deploy_token', { ...d, token: d.id });
}
