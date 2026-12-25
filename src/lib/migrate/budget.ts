/**
 * What the whole move takes, looked at before the first click. Every step still checks
 * its own needs: this is so that nobody learns of the second fee after paying the first.
 */
import type { Operation } from '@hiveio/dhive';
import { enoughHbd, enoughHiveRoom, fundsOf, hbdMore } from '$lib/magiTransactions/needs';
import { Problem } from '$lib/magiTransactions/problem';
import { getHbdAssetName } from '../../client';
import { DEPLOY_FEE } from './calls';
import type { Preview } from './hiveEngine';

export type Budget = {
	/** HBD for the contracts. */
	fees: number;
	hiveHbd: number;
	rc: number;
	haveRc: number;
	/** Whole days until used RC have come back often enough for all of it. */
	days: number;
	/** What is short, with the click that mends it. */
	short: Problem[];
};

/** Used RC come back within 5 days. */
const DAYS_BACK = 5;
/** Bytes of the largest batch with its envelope (he-migration migrate.Build: 7,000 of rows). */
const BATCH_BYTES = 7_400;

/** `contracts`: how many the issuer pays for. */
export async function budget(me: string, seen: Preview, contracts: number): Promise<Budget> {
	const hbd = getHbdAssetName();
	const did = `hive:${me}`;
	const fees = contracts * +DEPLOY_FEE;
	const batch: Operation = [
		'custom_json',
		{ json: 'x'.repeat(seen.batches ? BATCH_BYTES : 2_500) }
	];
	const caught = (p: Promise<void>) =>
		p.then(
			() => null,
			(err) => {
				if (!(err instanceof Problem)) throw err;
				err.message = err.message.replace(/^Nothing was sent\. /, ''); // no click yet
				return err;
			}
		);
	const [funds, fee, room] = await Promise.all([
		fundsOf(did),
		caught(enoughHbd(me, fees, contracts > 1 ? 'the two contracts' : 'the contract')),
		caught(enoughHiveRoom(me, [batch]))
	]);
	const short = [fee, room].filter((p): p is Problem => !!p);

	// A fee that comes over from Magi first takes its RC along, and the way costs 200.
	const gone = fee?.fix?.kind === 'toHive' ? Math.ceil(fee.fix.hbd * 1000) + 200 : 0;
	const have = Math.max(0, funds.rc - gone);
	const missing = seen.rc - have;
	// What comes back in a day once all is used.
	const aDay = (10_000 + Math.max(0, funds.magiHbd * 1000 - gone)) / DAYS_BACK;
	const days = missing > 0 ? Math.ceil(missing / aDay) : 0;
	if (missing > 0) {
		const [put] = await hbdMore(did, [seen.rc + gone], funds.rc);
		const spare = funds.hiveHbd - fees;
		short.push(
			new Problem(
				`All steps together need about ${seen.rc.toLocaleString('en-US')} RC, and you have ${have.toLocaleString('en-US')}${gone ? ' once the fee is in your Hive wallet' : ''}.`,
				`With ${put.toLocaleString('en-US')} ${hbd} more on Magi it all goes through in one go. The ${hbd} stay yours, and you can take them out afterwards. Without them it takes about ${days} ${days === 1 ? 'day' : 'days'}: the page goes on whenever enough RC are back. Friends can send batches from their accounts too.`,
				spare >= put ? { kind: 'topUp', hbd: put, needRc: seen.rc } : undefined,
				false,
				`RC are what calls on Magi use. They come from the ${hbd} you have there, 1,000 for each, and used ones come back within 5 days.`
			)
		);
	}
	return { fees, hiveHbd: funds.hiveHbd, rc: seen.rc, haveRc: funds.rc, days, short };
}
