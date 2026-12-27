import type { CustomJsonOperation } from '@hiveio/dhive';
import { Coin } from '$lib/sendswap/utils/sendOptions';
import { CoinAmount } from '$lib/currency/CoinAmount';
import { vscNetworkId } from '../../../../client';

/**
 *
 * @param from Ex. "vaultec"
 * @param toDid a DID; Ex. "hive:vaultec"
 * @param hiveAmount
 * @returns
 */
type withdrawOp = {
	from: string;
	to: string;
	amount: string;
	asset: string;
	net_id: string;
	memo?: string;
};
export function getHiveWithdrawalOp(
	from: string,
	toDid: string,
	amount: CoinAmount<typeof Coin.hive | typeof Coin.hbd>,
	memo?: URLSearchParams
): CustomJsonOperation {
	const jsonOutput: withdrawOp = {
		from: `hive:${from}`,
		to: toDid,
		asset: amount.coin.unit.toLowerCase(),
		net_id: vscNetworkId,
		amount: amount.toPrettyAmountString()
	};
	if (memo) {
		// As typed: it lands on Hive, where an exchange finds its customer by it.
		jsonOutput.memo = memo.get('msg') ?? memo.toString();
	}

	return [
		'custom_json',
		{
			required_auths: [from],
			required_posting_auths: [],
			id: 'vsc.withdraw',
			json: JSON.stringify(jsonOutput)
		}
	];
}
