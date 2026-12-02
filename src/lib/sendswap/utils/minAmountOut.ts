/**
 * The slippage floor a deposit-swap instruction must carry.
 *
 * One owner, because two bridges enforce the same rule for the same reason and
 * both are routed from this app:
 *
 *  - the BTC mapping contract refuses an instruction without it (both refund
 *    branches), and
 *  - the EVM bridge runs a swap ONLY with it, crediting the deposit otherwise
 *    (evm-mapping-contract routeDeposit, RP-8: "a swap runs at the moment the
 *    map lands, which any mapper picks. Without the depositor's min_amount_out
 *    that timing could be used to trade against the swap").
 *
 * Deliberately NOT `hasQuoteMinimum` (vscOperations/swap.ts), which counts a
 * minimum of 0 as a quote on purpose ("a dust swap is still a quote"). Zero is
 * no protection at all downstream: the DEX pool skips its slippage check
 * entirely when the bound is absent, and passes trivially when it is 0. A UI
 * gate on a deposit route must therefore ask THIS, not that.
 */
export function hasPositiveMinAmountOut(min: string | undefined | null): boolean {
	const s = (min ?? '').trim();
	return /^[0-9]+$/.test(s) && !/^0+$/.test(s);
}
