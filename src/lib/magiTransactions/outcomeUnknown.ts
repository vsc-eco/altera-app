/** Told when a payment was handed over and no answer came back. "Failed" makes
 *  people pay twice. */
export const OUTCOME_UNKNOWN =
	'No answer came back, so it is not known whether this was sent. Look in your history before you send it again.';

/** The same for an Ethereum transaction that went out: it has a number to look up. */
export const sentNotSeen = (hash: string, err: unknown) =>
	new Error(
		`Your transaction ${hash} was sent, but it could not be seen as done (${(err as { shortMessage?: string; message?: string })?.shortMessage ?? (err as Error)?.message ?? String(err)}). Look it up on Etherscan before you try again; an approval alone moves no money.`
	);
