/** What the one signature needs, looked at before the click. Signing checks it again. */
import type { Operation } from '@hiveio/dhive';
import { enoughHbd, enoughHiveRoom } from '$lib/magiTransactions/needs';
import { Problem } from '$lib/magiTransactions/problem';
import { DEPLOY_FEE } from './calls';

/** Bytes of the request with its payment, and the RC it takes: nothing else is signed. */
const REQUEST_BYTES = 700;
const REQUEST_RC = 1500;

/** What is short, with the click that mends it. `contracts`: how many are paid now. */
export async function shortOf(me: string, contracts: number): Promise<Problem[]> {
	const caught = (p: Promise<void>) =>
		p.then(
			() => null,
			(err) => {
				if (!(err instanceof Problem)) throw err;
				err.message = err.message.replace(/^Nothing was sent\. /, ''); // no click yet
				return err;
			}
		);
	const request: Operation = ['custom_json', { json: 'x'.repeat(REQUEST_BYTES) }];
	const what = contracts > 1 ? 'the two contracts' : 'the contract';
	const all = await Promise.all([
		contracts ? caught(enoughHbd(me, contracts * +DEPLOY_FEE, what, REQUEST_RC)) : null,
		caught(enoughHiveRoom(me, [request]))
	]);
	return all.filter((p): p is Problem => !!p);
}
