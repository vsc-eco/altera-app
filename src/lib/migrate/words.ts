/** What the migration page says at each step. */
import { getHbdAssetName } from '../../client';
import { DEPLOY_FEE } from './calls';
import type { NameStatus } from './files';
import { REQUEST_LIFE, type Migration, type Step } from './state';

/** What the list shows. A step without staking is left out. */
export const STEPS: Array<{ title: string; at: Step[]; staking?: true }> = [
	{ title: 'Ask for the snapshot', at: ['request'] },
	{ title: 'Snapshot, by our two machines', at: ['snapshot'] },
	{ title: 'Create the token contract', at: ['deploy_token'] },
	{ title: 'Sign the holder list', at: ['start'] },
	{ title: 'Create the staking contract', at: ['deploy_stake'], staking: true },
	{ title: 'Sign the staking list', at: ['attach_stake'], staking: true },
	{ title: 'Copy the balances', at: ['token_batches'] },
	{ title: 'Copy the stakes', at: ['stake_batches'], staking: true },
	{ title: 'Go live', at: ['finalize'] },
	{ title: 'List the token on OsaSwap', at: ['list_token', 'approval', 'declined'] },
	{ title: 'Create the pool', at: ['pool', 'init_pool'] },
	{ title: 'List the pool', at: ['list_pool'] }
];

export const button = (step: Step): string | undefined => {
	const hbd = getHbdAssetName();
	return (
		{
			request: 'Start the migration',
			deploy_token: `Create the token contract (${DEPLOY_FEE} ${hbd})`,
			start: 'Sign the holder list',
			deploy_stake: `Create the staking contract (${DEPLOY_FEE} ${hbd})`,
			attach_stake: 'Sign the staking list',
			token_batches: 'Copy the balances',
			stake_batches: 'Copy the stakes',
			finalize: 'Go live',
			list_token: 'List the token',
			declined: 'Ask again',
			init_pool: 'Set up the pool',
			list_pool: 'List the pool'
		} as Partial<Record<Step, string>>
	)[step];
};

const batches =
	'One click sends them one after the other. They need the posting key only. Tick "Do not prompt again" in your wallet and it runs by itself. You can stop at any point, it goes on where it stopped. Any other Hive account can do this too, with the link of this page.';

const TEXT: Partial<Record<Step, string>> = {
	closed: 'Moving tokens over is not open yet.',
	taken:
		'Magi already has a token with this name, so this one cannot move over under it. Nothing happens to your token on Hive Engine. If the token here is yours as well, or you think this is wrong, write to us.',
	unknown:
		'This token is newer than our list of Hive Engine tokens. magi.dao looks at new ones before they can move, and has been told. That takes a day or two. Look again then, or write to us.',
	stays:
		'This token stays on Hive Engine. It carries the name of a large coin or is a wrapped coin, and only the real one can have that name here. If it is something else, write to us.',
	stopped: 'New migrations are stopped for now. Nothing is lost, look again later.',
	request:
		'Your signature sets the moment: everybody gets what they hold on Hive Engine then. If the token is being moved right then, its first quiet minute after that counts. Tell your holders first. What they buy or sell there afterwards does not count here. This click costs no fee, and you can take it back.',
	snapshot:
		"Two machines read every balance as of your click, or as of the token's first quiet minute after it, and must agree to the last digit. This usually takes up to twenty minutes. You can close the page and come back.",
	deploy_token:
		'Check the list above first. If something is wrong, cancel now: until here it cost nothing. The contract will be yours. Nobody can move the token before you go live.',
	start:
		'With this signature the contract takes exactly the holder list above, and no other. From here on a cancel means a new contract and a new fee.',
	deploy_stake: 'This token has staked balances. They go into a contract of their own.',
	attach_stake: 'With this signature the contract takes exactly the staking list, and no other.',
	token_batches: batches,
	stake_batches: batches,
	finalize: 'Every balance is in and adds up. After this everybody can move their tokens.',
	list_token: 'This puts the token on OsaSwap.',
	approval:
		'magi.dao has to approve this name before it can be traded. Nothing to do for you: the token is live, people can hold, send and stake it. Come back in a day or two. If there is no answer by then, write to us.',
	pool: 'We create the pool with HBD for you and pay for it. This takes some minutes, on a busy day until tomorrow. Nothing to do for you, you can close the page. If the pool is not there tomorrow, write to us.',
	init_pool: 'This ties the pool to your token.',
	list_pool: 'The pool starts empty. The first person who adds liquidity sets the price.',
	done: 'The token is on Magi and on OsaSwap.'
};

/** `heIssuer`: who the issuer is on Hive Engine now. */
export function text(m: Migration, me: string, heIssuer?: string): string {
	if (m.step === 'declined')
		return `magi.dao said no to trading it on OsaSwap: "${m.why}" The token itself is live. People can hold, send and stake it. When the reason is out of the way, ask again.`;
	if (m.step === 'not_issuer') {
		if (heIssuer === me)
			return `Our list still names @${m.issuer} as the issuer, Hive Engine names you. magi.dao has been told and corrects it, that takes a day or two. Look again then, or write to us.`;
		if (m.allIn)
			return `Every balance is in. @${m.issuer}, who issued the token, makes it live with the next step. Nothing more to do for you.`;
		return m.block || m.token
			? `This is a step for @${m.issuer}, who issued the token. Nothing to do for you now.`
			: `Only @${m.issuer}, who issued this token on Hive Engine, can move it.`;
	}
	if (m.helper) return `You are helping @${m.issuer}. ${TEXT[m.step]}`;
	return TEXT[m.step] ?? '';
}

/** A snapshot is ready within this many Hive blocks, 20 minutes, when nothing is wrong. */
const USUAL = 400;

/** Why the snapshot takes long, '' when it does not. */
export function delay(s: NameStatus | null, m: Migration, head: number): string {
	const late = !!m.block && head > m.block + USUAL;
	switch (s && Number(s.request) === m.block ? s.code : undefined) {
		case 'often':
			return `You have asked three times in five days, and this click gets no answer. The next one counts from ${when(s!.next)}. Ask again then.`;
		case 'issuer':
			return 'Hive Engine names another issuer than our list does. We have been told and correct it. Then it goes on by itself.';
		case 'staking':
			return 'Tokens with staking are not open yet. We have been told that you are waiting.';
		case 'trouble':
			return `Something stopped our machine, and one of us has been called. Nothing to do for you: it goes on by itself, and you can close the page. Nothing was paid and nothing is lost. Should it not be there ${when(Date.now() / 1000 + (m.block! + REQUEST_LIFE - head) * 3)}, you can ask again.`;
		case 'old':
			return 'The token had no quiet minute in the half hour after your click, or our machine was away. Ask for a new snapshot, best when few people trade. That costs no fee, and what people hold then counts.';
		case 'other':
			return late
				? 'The first machine is done, the second one takes longer than usual. Nothing to do for you: we are told when it stays away. If it is not there tomorrow, ask again. That costs no fee.'
				: 'The first machine is done, the second one is still at it. You can close the page and come back.';
	}
	return late
		? 'It takes longer than usual. Nothing to do for you. If it is not there tomorrow, ask again: that costs no fee.'
		: '';
}

export const when = (seconds?: number) =>
	seconds
		? new Date(seconds * 1000).toLocaleString(undefined, {
				dateStyle: 'medium',
				timeStyle: 'short'
			})
		: 'tomorrow';
