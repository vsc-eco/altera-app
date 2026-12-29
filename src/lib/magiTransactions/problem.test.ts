import { describe, expect, it, vi } from 'vitest';
import { explain, Problem, refusedAfter, refusedBefore } from './problem';

/** Texts as they come from Keychain, hived, the Magi node and our contracts. */
const WALLET: Array<[string, RegExp]> = [
	['Request was canceled by the user.', /closed the wallet/],
	[
		'The current website is trying to send a request to the Hive Keychain browser extension for account @bob using the Active key, which has not been added to the wallet.',
		/no key for this/
	],
	['No account with active authority.', /no key for this/],
	['missing required active authority:Missing Active Authority leofinance', /accept the signature/],
	[
		"You don't have enough RC to broadcast this operation. Please wait for your RC to refill or power up.",
		/no room/
	],
	['Account: bob has 12 RC, needs 7500 RC. Please wait to transact, or power up HIVE.', /no room/],
	['Insufficient HBD balance on account @bob.', /not have that much/],
	[
		'This transaction has expired. This might be due to an invalid time on your device. Please make sure that your device time is synchronized online.',
		/too late/
	]
];
const MAGI: Array<[string, RegExp]> = [
	[
		"this slot's contract calls have used their 15000 RC; send the call again in a later slot",
		/full in that moment/
	],
	['cost limit exceeded', /more RC than were set aside/],
	['minimum RC requirement is not met. RCs available: 40', /ran out of RC/],
	['new migrations are stopped', /stopped for now/],
	['the request has lapsed: the issuer must ask again', /more than a day old/],
	["only the token's issuer on Hive Engine", /issued the token/],
	['Must be owner to mint', /Only the owner/],
	["only the token's owner can list its pool", /Only the owner/],
	['not the next batch: hash mismatch at batch 3', /done already/],
	['the name is claimed: cancel that migration first', /done already/],
	['the entry has another root', /not the one on the chain/],
	['pool contract vsc1x has code that is not approved, running, past or queued', /not approved/],
	['LEO is suspended: withdrawals only', /stopped swaps/],
	['listing is not open', /closed for now/],
	['the name btc is on the big-coin list', /large coin/],
	['leo is reserved for its Hive Engine token', /Hive Engine has this name/],
	['nothing is due yet', /Nothing is due/],
	['nothing to collect', /nothing to collect/i],
	['the token has nothing left to pay with', /maximum/],
	['Exceeded max supply', /maximum/],
	['more than the stake that is free', /changed since/],
	['cannot delegate to yourself', /own account/],
	['Insufficient balance', /not have that much/]
];

describe('words for what goes wrong', () => {
	it('knows what the wallet and Hive say, and that nothing was sent', () => {
		for (const [text, title] of WALLET) {
			const p = explain(new Error(text));
			expect(p.title, text).toMatch(title);
			expect(p.message, text).toMatch(/^Nothing was/);
			expect(p.fix, text).toBeTruthy();
			expect(p.unsure, text).toBe(false);
		}
	});

	it('knows what the chain says, and what it cost', () => {
		for (const [text, title] of MAGI) {
			expect(refusedBefore(text).title, text).toMatch(title);
			expect(refusedBefore(text).message, text).toMatch(
				/^Nothing was sent and nothing was paid\. ./
			);
			expect(refusedAfter(text).title, text).toMatch(title);
			expect(refusedAfter(text).message, text).toMatch(/RC it used come back within 5 days\. ./);
		}
	});

	it('never says "nothing was sent" when it cannot know that', () => {
		const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
		for (const text of [
			'There was an error broadcasting this transaction, please try again.',
			'Failed to fetch',
			'Network error : timeout',
			'Could not read builds.json (502).',
			'something new'
		]) {
			const p = explain(new Error(text));
			expect(p.unsure, text).toBe(true);
			expect(p.message, text).not.toMatch(/nothing was (sent|paid)/i);
			expect(p.fix, text).toEqual({ kind: 'again' });
		}
		expect(explain('something new').message).toContain('something new');
		quiet.mockRestore();
	});

	it('leaves a problem as it is', () => {
		const p = new Problem('x');
		expect(explain(p)).toBe(p);
	});
});

describe('what we have to look into', () => {
	it('goes along as it came, and only then', () => {
		expect(explain(new Error('something odd')).report).toBe('something odd');
		expect(refusedBefore('wasm trap').report).toBe('wasm trap');
		expect(refusedAfter('the entry is for another root').report).toBe(
			'the entry is for another root'
		);
		expect(explain(new Error('user_cancel')).report).toBe('');
		expect(refusedBefore('nothing is due yet').report).toBe('');
	});
	it('says who did not answer', () => {
		for (const [text, who] of [
			['Hive Engine did not answer (502).', 'Hive Engine'],
			['The Magi node did not answer. Trying again.', 'The Magi node'],
			['The indexer did not answer.', 'The indexer'],
			['Could not read builds.json (502).', 'Our own server'],
			['Hive did not answer.', 'Hive']
		])
			expect(explain(new Error(text)).title).toBe(`${who} did not answer.`);
		expect(explain(new Error('Failed to fetch')).title).toBe('There was no answer.');
	});
	it('knows a wallet without the active key', () => {
		for (const t of ['User does not have the active key', 'no active key', 'no active authority'])
			expect(explain(new Error(t)).title).toBe('The wallet has no key for this.');
	});
});

it('has words for what a click can run into in our contracts', () => {
	const said = (text: string) => refusedAfter(text).title;
	for (const [text, title] of [
		['Contract is paused', 'The owner of this token has paused it.'],
		['the last batch is not in', 'It is not that far yet.'],
		['the staking contract is not complete', 'It is not that far yet.'],
		['unknown name', 'Our list does not have this token yet.'],
		['insufficient LP minted: slippage', 'The price moved while this was on its way.'],
		["amount1 is too small for the pool's price", 'The price moved while this was on its way.'],
		['pool has zero reserves', 'There is nothing in this pool yet.'],
		['swap too large', 'That is more than this pool can take at once.'],
		['active authority required: a posting-authority call', 'This needs the active key.']
	])
		expect(said(text)).toBe(title);
});
