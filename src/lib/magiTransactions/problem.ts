/**
 * What went wrong, for the person in front of the screen: what happened, what it cost,
 * and the one click that gets them on.
 */
export type Fix =
	/** Nothing is in the way any more, or it was chance: the same step again. */
	| { kind: 'again' }
	/** HBD from the Hive wallet to the same account's Magi balance, which is what RC come from. */
	| { kind: 'topUp'; hbd: number; needRc: number }
	/** HBD from Magi to the Hive wallet, where fees are paid from. */
	| { kind: 'toHive'; hbd: number; needHbd: number }
	/** HIVE into Hive Power, for Hive's own credits. */
	| { kind: 'powerUp'; hive: number }
	/** What the page holds is out of date. */
	| { kind: 'reload' }
	/** Another wallet or account. */
	| { kind: 'connect' }
	| { kind: 'open'; href: string; label: string };

/** Where people reach us. */
export const HELP = {
	kind: 'open',
	href: 'https://discord.gg/F5Eqh2XYuY',
	label: 'Write to us'
} as const;

export class Problem extends Error {
	readonly title: string;
	readonly fix?: Fix;
	/** It may have gone through all the same. */
	readonly unsure: boolean;
	/** For us: what no rule here knows, or what only we can put right. */
	report = '';
	/** What stands behind it, for whoever wants to know: behind the (?). */
	readonly why: string;
	constructor(title: string, text = '', fix?: Fix, unsure = false, why = '') {
		super(text);
		this.name = 'Problem';
		this.title = title;
		this.fix = fix;
		this.unsure = unsure;
		this.why = why;
	}
}

const again: Fix = { kind: 'again' };
const nothing = 'Nothing was sent and nothing was paid.';

/** All contract calls of a slot share one budget, and this one found it used. */
export const MAGI_FULL = 'Magi was full in that moment.';

type Rule = [RegExp, (text: string) => Problem];

/** Texts of the wallet and of Hive. Nothing has reached a chain when one of these comes. */
const WALLET: Rule[] = [
	[
		/user.?cancel|request was cancel|cancell?ed by|rejected by|user rejected|denied by|\b4001\b/i,
		() => new Problem('You closed the wallet window.', nothing, again)
	],
	[
		/has not been added to the wallet|account with active authority|(no|not have (the|an)) active (key|authority)/i,
		() =>
			new Problem(
				'The wallet has no key for this.',
				`${nothing} Add the active key of this account in your wallet, then try again. The posting key alone cannot sign fees and contracts.`,
				again
			)
	],
	[
		/missing (required )?(active|posting|owner) auth|wrong chain|chain.?id/i,
		() =>
			new Problem(
				'Hive did not accept the signature.',
				`${nothing} The wallet signed with another account or for another network. Look at which account and which node your wallet uses.`,
				again
			)
	],
	[
		/enough RC to broadcast|not_enough_rc|has \d+ RC, needs|rc_plugin/i,
		() =>
			new Problem(
				'Hive has no room for this from your account now.',
				`${nothing} Every account can write only so much on Hive, by its Hive Power, and it fills up again within 5 days. This is not about RC on Magi.`,
				again
			)
	],
	[
		/insufficient (hive|hbd|tests|tbd) balance|insufficient (funds|balance)|does not have sufficient funds|insufficient_balance/i,
		() =>
			new Problem(
				'The account does not have that much.',
				'Nothing was moved. Look at your balance and try a smaller amount.',
				again
			)
	],
	[
		/transaction (has )?expired|transaction expiration/i,
		() =>
			new Problem(
				'The signature came too late.',
				`${nothing} Sign within a minute. If you did, the clock of your device is wrong.`,
				again
			)
	]
];

/** Texts of the node and of our contracts. What it cost depends on when they come. */
const MAGI: Rule[] = [
	[/slot'?s contract calls/i, () => new Problem(MAGI_FULL, 'Try again now.', again)],
	[
		/cost limit exceeded|gas limit/i,
		() =>
			new Problem(
				'It needed more RC than were set aside for it.',
				'Something changed on Magi in that moment, or the account has too few. Try again: the page looks at it anew and says what is missing.',
				again
			)
	],
	[
		/minimum RC requirement/i,
		() =>
			new Problem(
				'The account ran out of RC.',
				'Try again: the page looks at what you have first and says what is missing.',
				again
			)
	],
	[
		/new migrations are stopped/i,
		() => new Problem('New migrations are stopped for now.', 'Nothing is lost. Look again later.')
	],
	[
		/the request has lapsed|no open request|the open request is of another block/i,
		() =>
			new Problem(
				'Your request is more than a day old.',
				'Ask for a new snapshot. A contract you have paid for already is used again.',
				again
			)
	],
	[
		/only the token's issuer on Hive Engine|the issuer's active key/i,
		() =>
			new Problem(
				'This has to be signed by the account that issued the token on Hive Engine.',
				'Connect that account.',
				{ kind: 'connect' }
			)
	],
	[
		/only the (contract |token's )?owner|Must be owner|Not owner|performed by the contract owner|does not belong to/i,
		() =>
			new Problem('Only the owner of the token can do this.', 'Connect the account that owns it.', {
				kind: 'connect'
			})
	],
	[
		/not the next batch|no migration is running|already initialized|the name is claimed|already finalized|a staking contract is already attached|the token is live|asset already registered|pool already registered|the entry is already complete|no migration under way|delegation is already enabled/i,
		() => new Problem('This step is done already.', 'The page shows the next one.', again)
	],
	[
		/another (staking )?root|unexpected answer from the HE list|entry is for another token|do not match the entry|not the ones the two services agreed on/i,
		() =>
			new Problem(
				'The list on this page is not the one on the chain.',
				'No balance was written. Load the page again. If it says so once more, write to us.',
				{ kind: 'reload' }
			)
	],
	[
		/has code that is not approved|contract has no code/i,
		() =>
			new Problem(
				'The code of this contract is not approved.',
				'Swaps and new stakes stay closed until its owner puts the approved code back. What people hold in it can be taken out.'
			)
	],
	[
		/is suspended/i,
		() =>
			new Problem(
				'magi.dao has stopped swaps of this token.',
				'You can still take your liquidity out and send your tokens.'
			)
	],
	[
		/listing is not open/i,
		() => new Problem('Listing is closed for now.', 'Nothing is lost. Look again later.')
	],
	[
		/on the big-coin list/i,
		() =>
			new Problem(
				'This is the name of a large coin.',
				'Only the real one can have it. Take another name.'
			)
	],
	[
		/no pending listing for/i,
		() => new Problem('This one is answered already.', 'The page shows what came of it.', again)
	],
	[
		/is reserved for its Hive Engine token/i,
		() =>
			new Problem(
				'A token on Hive Engine has this name.',
				'Only its issuer can bring it here. Take another name.'
			)
	],
	[
		/nothing is due yet/i,
		() => new Problem('Nothing is due yet.', 'The window shows when the next part comes.')
	],
	[
		/nothing to collect|the token paid nothing/i,
		() => new Problem('There is nothing to collect yet.', 'It grows by itself. Look again later.')
	],
	[
		/nothing left to pay with|exceed(s|ed) max supply/i,
		() =>
			new Problem(
				'The token has reached its maximum.',
				'No new ones can be made, so nothing more is paid. What people hold is not touched.'
			)
	],
	[
		/no such (unstake|row)|more than (is delegated|the stake that is free)/i,
		() =>
			new Problem(
				'This has changed since the page showed it.',
				'The page has read it again. Look at the numbers and try again.',
				again
			)
	],
	[
		/cannot delegate to yourself|transfer to (self|same address)/i,
		() => new Problem('That is your own account.', 'Enter another one.')
	],
	[
		/contract is paused/i,
		() =>
			new Problem(
				'The owner of this token has paused it.',
				'Nobody can move it until the owner lifts that. Ask them.'
			)
	],
	[
		/token is not live|staking contract is not complete|last batch is not in|two services have not agreed/i,
		() =>
			new Problem(
				'It is not that far yet.',
				'A step before this one is still missing. The page shows which.',
				again
			)
	],
	[
		/unknown name/i,
		() =>
			new Problem(
				'Our list does not have this token yet.',
				'magi.dao has to add it first. If a day or two have passed, write to us.'
			)
	],
	[
		/no answer from the HE list|names no HE list/i,
		() =>
			new Problem(
				'The list contract gave no answer.',
				'This is ours to put right. Try again later, and if it stays like this, write to us.'
			)
	],
	[
		/pays rewards already|can pay rewards/i,
		() =>
			new Problem(
				'This staking has its rewards already.',
				'At most three tokens can pay into one staking, each of them once.'
			)
	],
	[
		/delegation is not enabled/i,
		() => new Problem('This token has no delegation.', 'Stake it yourself instead.')
	],
	[
		/slippage|too small for the pool's price|curve floor/i,
		() =>
			new Problem(
				'The price moved while this was on its way.',
				'Look at the new price and try again.',
				again
			)
	],
	[
		/zero reserves|pool not initialized|no suitable pool|no pool found|pool not found/i,
		() =>
			new Problem(
				'There is nothing in this pool yet.',
				'Somebody has to put in the first liquidity. Then it can be traded.'
			)
	],
	[
		/swap too large|exceeds input asset liquidity/i,
		() =>
			new Problem('That is more than this pool can take at once.', 'Try a smaller amount.', again)
	],
	[
		/active auth(ority)? required/i,
		() =>
			new Problem(
				'This needs the active key.',
				'It was signed with the posting key. Add the active key in your wallet, then try again.',
				again
			)
	],
	[
		/insufficient balance/i,
		() =>
			new Problem(
				'The account does not have that much.',
				'Look at your balance and try a smaller amount.',
				again
			)
	]
];

const NO_ANSWER =
	/failed to fetch|networkerror|network error|load failed|timeout|timed out|aborted|fetch failed|ECONN|HTTP 5\d\d|did not answer|no answer|could not read|unexpected token|is not valid json|election lookup unavailable/i;

const match = (rules: Rule[], text: string) => rules.find(([test]) => test.test(text))?.[1](text);
/** With the raw text for us, where the words ask to write to us. */
const reported = (p: Problem, text: string) => {
	if (/write to us/.test(p.message)) p.report = text;
	return p;
};
/** Who was asked, as far as the text says. */
const asked = (text: string) =>
	/hive engine/i.test(text)
		? 'Hive Engine'
		: /magi node|election lookup/i.test(text)
			? 'The Magi node'
			: /indexer/i.test(text)
				? 'The indexer'
				: /could not read/i.test(text)
					? 'Our own server'
					: /^hive did/i.test(text)
						? 'Hive'
						: '';
const textOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Any error as something a person can act on. The raw text stays in it when no rule knows it. */
export function explain(err: unknown): Problem {
	if (err instanceof Problem) return err;
	const text = textOf(err);
	const known = match(WALLET, text) ?? match(MAGI, text);
	if (known) return reported(known, text);
	if (NO_ANSWER.test(text)) {
		const who = asked(text);
		const other = /node|indexer/.test(who)
			? ' If it stays like this, pick another one under Preferences.'
			: '';
		return new Problem(
			who ? `${who} did not answer.` : 'There was no answer.',
			`Your tokens are safe. The page looks at the chain itself and goes on where it stands, so nothing is done twice.${other}`,
			again,
			true
		);
	}
	console.error('no words for this error:', text);
	return reported(
		new Problem(
			'That did not work.',
			`The page looks at the chain and goes on where it stands, so nothing is done twice. If it stays like this, write to us: ${text}`,
			again,
			true
		),
		text
	);
}

function magi(text: string, after: string): Problem {
	const p =
		match(MAGI, text) ??
		new Problem('Magi says no to this.', `If it stays like this, write to us: ${text}`, again);
	return reported(new Problem(p.title, `${after} ${p.message}`, p.fix), text);
}
/** A dry run said no: nothing has been signed. */
export const refusedBefore = (text: string) => magi(text, nothing);
/** The chain said no: a call that fails changes nothing and keeps its RC for 5 days. */
export const refusedAfter = (text: string) =>
	magi(text, 'Nothing was carried out. The RC it used come back within 5 days.');
