/**
 * Where a Hive Engine token's migration stands. The issuer signs once, our program does the
 * rest (he-migration, launch/mover.go). The page keeps no progress of its own: every look
 * reads the chain, so it can be closed at any point and opened again on another computer.
 *
 * Also where a contract stands that an account makes itself, for a new token or its staking:
 * a deploy that was signed and has not shown up yet is looked up on Hive, because offering
 * the button again would cost a second 10 HBD. This browser keeps it too, for the seconds
 * until Hive's history has it.
 */
import { ContractsByStore, GetStateByKeysStore } from '$houdini';
import { DHive } from '$lib/magiTransactions/dhive';
import { inTime } from '$lib/magiTransactions/inTime';
import { queryOnce } from '$lib/queryOnce';
import { DEX_ROUTER_CONTRACT_ID, vscNetworkId } from '../../client';
import { listingKey, parseListing } from '$lib/pools/listing';
import { contractIdOf } from './contractId';
import { fetchBuilds, fetchPaid, type Kind } from './files';

/** List contract `requestLife`: a click is good for a day. */
export const REQUEST_LIFE = 28_800;
/** Hive takes a signed transaction within this many blocks or never. */
const LOST = 100;
/** Magi has carried out a block this many blocks after it, or its node says it is not there yet. */
const CARRIED_OUT = 3;
/** Older deploys say nothing about the one that is wanted now. */
const LATELY = 28_800;
/** Set by the pool's init (dex `types.KeyMigrateVer`). */
const POOL_READY = 'mv';

export type Step =
	| 'closed' // listing is not open on the router, or nobody is named to carry it out
	| 'taken' // Magi already has a token of this name
	| 'unknown' // no such Hive Engine token on the DAO's list
	| 'stays' // the name of a large coin, or a wrapped coin: never moves
	| 'not_issuer'
	| 'stopped' // the DAO stopped new migrations
	| 'request' // the one signature
	// From here on the mover does it (he-migration launch/mover.go), and the page looks on.
	| 'snapshot' // the two services read Hive Engine
	| 'contracts'
	| 'copying'
	| 'list_token'
	| 'approval' // waits for the DAO, see `byApproval`
	| 'declined' // the DAO said no, see `why`
	| 'pool'
	| 'done';

export type Migration = {
	step: Step;
	name: string;
	symbol: string;
	issuer?: string;
	/** The list contract. */
	list: string;
	/** Who carries out what the issuer signed, and is paid for the contracts. */
	mover?: string;
	/** A large coin's name, or a token that stands for something elsewhere: magi.dao
	 *  approves the listing. */
	byApproval?: boolean;
	/** Hive block of the open request. */
	block?: number;
	/** A request that nobody claimed in time. */
	lapsed?: boolean;
	/** The last request, which the two services answered with two different lists. */
	voided?: boolean;
	/** What magi.dao wrote with its no. */
	why?: string;
	token?: string;
	/** Batches that are in, and all there are. */
	batch?: number;
	batches?: number;
};

export type DeployState = {
	/** A deploy is on its way. */
	sent?: boolean;
	/** The last deploy: Magi refused it, and the fee is on Magi. Or Hive never took it. */
	failed?: 'refused' | 'never';
	/** The files a deploy needs are of the last election. New ones come within minutes. */
	renewing?: boolean;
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
	try {
		localStorage.setItem(savedKey(name, kind), JSON.stringify({ tx, block }));
	} catch {
		// Hive's own history has it as well, some seconds later
	}
}

type Sent = { tx: string; block: number };
type HistoryRow = [
	number,
	{
		trx_id: string;
		block: number;
		op: [
			string,
			{ id?: string; json?: string; required_auths?: string[]; to?: string; memo?: string }
		];
	}
];

/**
 * Deploys of this code that the account has signed, the newest first, from Hive itself.
 * Another browser, a closed tab, or a wallet that answered an error for something Hive
 * did take: none of them hides a deploy that was paid for.
 */
export async function deploysOnHive(account: string, code: string): Promise<Sent[]> {
	const customJson = 1 << 18; // of the filter's first 64 operations
	const history = DHive.call('condenser_api', 'get_account_history', [
		account,
		-1,
		250,
		customJson,
		0
	]);
	const rows = (await inTime(history, 'Hive', 20_000)) as HistoryRow[];
	const out: Sent[] = [];
	for (const [, { trx_id, block, op }] of rows) {
		if (op[1].id !== 'vsc.create_contract' || !op[1].required_auths?.includes(account)) continue;
		try {
			const d = JSON.parse(op[1].json ?? '');
			if (
				d.code === code &&
				d.net_id === vscNetworkId &&
				[account, `hive:${account}`].includes(d.owner)
			)
				out.push({ tx: trx_id, block });
		} catch {
			// not a deploy Magi could read
		}
	}
	return out.reverse();
}

/**
 * The owner's own contract of this kind that nothing uses yet, whoever deployed it and
 * where: from this browser, from another one, or any other with the approved code.
 */
export async function deployed(
	name: string,
	kind: Kind,
	owner: string,
	block: number
): Promise<{ id?: string } & DeployState> {
	const usedKey = { token: 'mig', new: 'isInit', stake: 'cfg', pool: POOL_READY }[kind];
	const unused = async (id: string) => !(await readState(id, [usedKey]))[usedKey];
	const { epoch: proofs, builds } = await fetchBuilds();
	const code = builds[kind].code;

	const onHive = (await deploysOnHive(owner.replace(/^hive:/, ''), code)).filter(
		(d) => d.block > block - LATELY
	);
	let mine: Sent | null = null;
	try {
		mine = JSON.parse(localStorage.getItem(savedKey(name, kind)) ?? 'null');
	} catch {
		// as in rememberDeploy
	}
	const here = mine && mine.block > block - LATELY ? mine : null;
	const known = !!here && onHive.some((d) => d.tx === here.tx);
	const tries = here && !known ? [here, ...onHive] : onHive;
	let failed: DeployState['failed'];
	for (const [i, d] of tries.entries()) {
		const id = contractIdOf(d.tx);
		const { rows, block: at } = await contracts({ id });
		if (rows.length) {
			if (await unused(id)) return { id };
			break; // used up, and what is older counts no more
		}
		const seen = d !== here || known;
		if (at < d.block + (seen ? CARRIED_OUT : LOST)) return { sent: true };
		if (!i) failed = seen ? 'refused' : 'never';
	}
	let epoch = proofs;
	for (let offset = 0; ; offset += 100) {
		const page = await contracts({ code }, 100, offset);
		epoch = page.epoch;
		for (const c of page.rows) if (c.owner === owner && (await unused(c.id))) return { id: c.id };
		if (page.rows.length < 100) return { failed, renewing: epoch !== proofs };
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

/** Two looks with the same mark show the same thing to sign. */
export const markOf = (m: Migration) => [m.step, m.batch, m.block, m.token, !!m.voided].join(' ');

/** What came of asking magi.dao for a listing (dex-router-v2 listing.go). */
export async function asked(name: string, token: string) {
	const [yes, no] = [`lst-pend-${name}-${token}`, `lst-no-${name}-${token}`];
	const s = await readState(DEX_ROUTER_CONTRACT_ID, [yes, no]);
	return { pending: !!s[yes], declined: s[no] };
}

export const nameOf = (symbol: string) => symbol.replaceAll('.', '').toLowerCase();
/** Tokens in one question: a node answers for 100 keys at most (state_read.go). */
const AT_ONCE = 33;

/**
 * Which of these Hive Engine tokens are this account's to sign for, and whether it has
 * begun or is done. Null while moving is not open. Why one is missing, readMigration
 * says, when somebody asks for it by name.
 */
export async function movable(
	symbols: string[],
	me: string
): Promise<Record<string, { begun: boolean; done: boolean }> | null> {
	const open = await readState(DEX_ROUTER_CONTRACT_ID, ['lst-open', 'lst-he']);
	const list = open['lst-he'];
	if (!list || !open['lst-open']) return null;
	const can: Record<string, { begun: boolean; done: boolean }> = {};
	const look = async (some: string[]) => {
		const names = some.map(nameOf);
		const [l, router] = await Promise.all([
			readState(
				list,
				names.flatMap((n) => [`r|${n}`, `q|${n}`, `c|${n}`])
			),
			readState(
				DEX_ROUTER_CONTRACT_ID,
				names.flatMap((n) => [listingKey(n), `asset-${n}`])
			)
		]);
		for (const [i, symbol] of some.entries()) {
			const n = names[i];
			// As the contract keeps it: the symbol stands behind the issuer when it has a dot.
			const mine = l[`r|${n}`] === (symbol.includes('.') ? `${me}|${symbol}` : me);
			const listing = parseListing(router[listingKey(n)]);
			const [done, taken] = [!!listing?.pool, !listing && !!router[`asset-${n}`]];
			if (mine && !taken) can[symbol] = { begun: !!(l[`q|${n}`] || l[`c|${n}`]), done };
		}
	};
	const groups = Array.from({ length: Math.ceil(symbols.length / AT_ONCE) }, (_, i) =>
		symbols.slice(i * AT_ONCE, (i + 1) * AT_ONCE)
	);
	await Promise.all(groups.map(look));
	return can;
}

/** `me` is a Hive account name. */
export async function readMigration(symbol: string, me: string): Promise<Migration> {
	const name = nameOf(symbol);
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
	const m: Migration = { step: 'closed', name, symbol, list };
	if (!list || !router['lst-open']) return m;
	const listing = parseListing(router[listingKey(name)]);
	// The router would only say so at the last step, after every fee is paid.
	if (router[asset] && !listing) return { ...m, step: 'taken' };

	const l = await readState(list, [
		'mv',
		'stop',
		...['r|', 'q|', 'e|', 'c|', 's|', 'sd|', 'f|', 'v|'].map((k) => k + name)
	]);
	if (!l['mv']) return m;
	const at = (k: string) => l[`${k}|${name}`];
	const [issuer, dotted] = (at('r') ?? '').split('|');
	// A name stands for one Hive Engine symbol: A.B is not AB.
	if (!issuer || (dotted || name.toUpperCase()) !== symbol) {
		const wrapped = /^SWAP\.|\.SWAP$/.test(symbol);
		return { ...m, step: wrapped || (!issuer && router[blocked]) ? 'stays' : 'unknown' };
	}
	Object.assign(m, {
		issuer,
		mover: l['mv'],
		byApproval: !!router[blocked],
		block: at('q') ? Number(at('q')) : undefined,
		voided: !!at('v'),
		token: at('f') ?? at('c')
	});
	const go = (step: Step, more: Partial<Migration> = {}): Migration => ({ ...m, ...more, step });

	if (listing?.pool) return go('done');
	if (issuer !== me) return go('not_issuer');
	if (listing) return go('pool');
	if (at('f')) {
		const { pending, declined } = await asked(name, m.token!);
		if (declined) return go('declined', { why: declined });
		return go(pending ? 'approval' : 'list_token');
	}
	const entry = at('e')?.split('|'); // he-migration migrate.Entry, without the name
	if (at('c')) {
		const parts = await Promise.all(
			[m.token, at('s')].map((c) => (c ? readState(c, ['mig', 'mig_cur']) : ({} as State)))
		);
		const [a, b] = [Number(entry?.[7] ?? 0), Number(entry?.[9]?.split('/')[5] ?? 0)];
		const done = (s: State, all: number) =>
			s['mig'] === 'run' ? Number((s['mig_cur'] ?? '0').split('|')[0]) : s['mig'] ? all : 0;
		return go('copying', { batch: done(parts[0], a) + done(parts[1], b), batches: a + b });
	}
	if (l['stop']) return go('stopped');
	if (!m.block) return go('request');
	const { block } = await chainNow();
	if (block > m.block + REQUEST_LIFE) return go('request', { lapsed: true });
	return go(entry ? 'contracts' : 'snapshot');
}

/** What the payment for a move carries (he-migration magi.Memo). */
export const memoFor = (name: string) => `Move ${name} to Magi`;

/** What this account paid the mover with this memo, the newest first, from Hive itself. */
export async function paymentsOnHive(me: string, mover: string, memo: string) {
	const transfer = 1 << 2; // of the filter's first 64 operations
	const history = DHive.call('condenser_api', 'get_account_history', [me, -1, 250, transfer, 0]);
	const rows = (await inTime(history, 'Hive', 20_000)) as HistoryRow[];
	return rows
		.filter(([, { op }]) => op[1].to === mover && op[1].memo === memo)
		.map(([, { trx_id, block }]) => ({ tx: trx_id, block }))
		.reverse();
}

/**
 * Contracts that are paid for this name and not used: a request can fail while its payment
 * goes through, and then the next one takes nothing. Null while a payment is so new that
 * the mover has not counted it.
 */
export async function unused(me: string, m: Migration): Promise<number | null> {
	const payments = paymentsOnHive(me, m.mover ?? '', memoFor(m.name));
	const [paid, [last]] = await Promise.all([fetchPaid(), payments]);
	return last && last.block > paid.block ? null : (paid.deploys[m.name] ?? 0);
}
