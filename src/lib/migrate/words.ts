/** What the migration page says at each step. */
import type { NameStatus } from './files';
import type { Migration, Step } from './state';

/** What stands there while all goes on by itself. */
export const DOING: Partial<Record<Step, string>> = {
	snapshot: 'Reading every balance on Hive Engine',
	contracts: 'Creating the token on Magi',
	copying: 'Giving everybody their tokens',
	list_token: 'Putting it on OsaSwap',
	pool: 'Opening its pool'
};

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
		'Everybody gets on Magi what they own on Hive Engine at the moment you click. What is traded there later does not count. This cannot be undone.',
	approval:
		'Everybody has their tokens and can send them. Trading starts once magi.dao says yes, in a day or two.',
	done: 'Everybody has their tokens. Trading starts with the first liquidity, and whoever adds it sets the price.'
};

/** `heIssuer`: who the issuer is on Hive Engine now. */
export function text(step: Step, m: Migration, me: string, heIssuer?: string): string {
	if (step === 'declined')
		return `magi.dao said no to trading it on OsaSwap: "${m.why}" The token itself is live. People can hold, send and stake it. When the reason is out of the way, ask again.`;
	if (step === 'not_issuer') {
		if (heIssuer === me)
			return `Our list still names @${m.issuer} as the issuer, Hive Engine names you. magi.dao has been told and corrects it, that takes a day or two. Look again then, or write to us.`;
		// BEE, WAIV and others: their issuer is @null, an account without keys.
		if (m.issuer === 'null')
			return 'Nobody has the key to move this token, so it stays on Hive Engine for now.';
		return `Only @${m.issuer}, who issued this token on Hive Engine, can move it.`;
	}
	if (DOING[step])
		return 'Nothing more to do for you. It goes on by itself and takes about half an hour. You can close this page.';
	return TEXT[step] ?? '';
}

/** Why the last click got no list and another one is needed, '' when that is not so. */
export function unanswered(s: NameStatus | null, m: Migration): string {
	if (m.voided) return 'Our two machines did not get the same list. We are looking into it.';
	if (m.lapsed) return 'Your last click is more than a day old and nothing came of it.';
	if (m.step !== 'snapshot' || !s || Number(s.request) !== m.block) return '';
	if (s.code === 'often')
		return `You have asked three times in five days. The next click counts from ${when(s.next)}.`;
	if (s.code === 'old')
		return 'The token had no quiet minute in the half hour after your click, or our machine was away.';
	return '';
}

/** Why the list takes long, '' when it does not. */
export function delay(s: NameStatus | null, m: Migration): string {
	switch (s && Number(s.request) === m.block ? s.code : undefined) {
		case 'issuer':
			return 'Hive Engine names another issuer than our list does. We have been told and correct it. Then it goes on by itself.';
		case 'staking':
			return 'Tokens with staking are not open yet. We have been told that you are waiting.';
		case 'trouble':
			return 'Something stopped our machine, and one of us has been called. Nothing is lost: it goes on by itself, and you can close the page.';
	}
	return '';
}

export const when = (seconds?: number) =>
	seconds
		? new Date(seconds * 1000).toLocaleString(undefined, {
				dateStyle: 'medium',
				timeStyle: 'short'
			})
		: 'tomorrow';
