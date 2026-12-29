/** A swap takes about this many RC, some a little more. */
const LITTLE = 3_000;
/** RC of the withdrawal itself (go-vsc-node transactionpool.RcCostWithdraw). */
const OWN = 200;

/** RC left once this much HBD is off Magi, when that is too little to do much with. */
export function rcAfterWithdrawal(rc: number, hbd: number): number | undefined {
	const left = Math.max(0, Math.floor(rc - hbd * 1000 - OWN));
	return left < LITTLE ? left : undefined;
}
