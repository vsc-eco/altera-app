/**
 * POA seat admission (`vsc.admit_vote`) — the pure helpers.
 *
 * Admission is how a vetted operator gets ADDED to the POA seat registry, which
 * is the allowlist of accounts that may be elected to the committee at all
 * (go-vsc-node modules/db/vsc/poaseats). Three properties of the on-chain op
 * shape everything here:
 *
 *  1. THERE IS NO "CREATE" OP. Every vote for the same (candidate, ubo_id) pair
 *     derives the SAME proposal id, so the first vote opens the round and
 *     records its own approval. "Opening a proposal" is therefore just being
 *     the first to vote.
 *  2. THE ELECTORATE IS SEATS, one vote each, and approval needs
 *     ceil(2/3) of them (`requiredVotes`). Stake buys nothing here.
 *  3. THE ID IS A HASH OF THE PAIR, and the node's GraphQL does NOT expose the
 *     `ubo_id` of an open proposal (only `beneficiary`, the candidate). A
 *     follow-on voter must therefore be told the ubo_id out of band and send it
 *     in their own payload — so we recompute the id locally and refuse to
 *     broadcast unless it matches the proposal being voted on. Without that
 *     check a typo in the ubo_id silently opens a SECOND round for the same
 *     candidate instead of adding a vote to the first.
 *
 * Mirrors go-vsc-node modules/state-processing/poa_admission.go and
 * modules/governance/governance.go (AdmitSeatProposalID) at mainnet release
 * 982798a8. Keep the two in step: a divergence here produces a payload the node
 * drops silently, or a vote counted against the wrong proposal.
 */

/** The proposal `type` the node stores for a seat admission. */
export const ADMIT_SEAT_TYPE = 'admit_seat';

/**
 * governance.NormalizeAccount: trim, lowercase, strip a leading `hive:`.
 * Election member records are inconsistent about the prefix, so every
 * comparison goes through this.
 */
export function normalizeAccount(account: string): string {
	return account
		.trim()
		.toLowerCase()
		.replace(/^hive:/, '');
}

/** canonicalUboId: trim + lowercase. The id is hashed over THIS form. */
export function canonicalUboId(raw: string): string {
	return raw.trim().toLowerCase();
}

/**
 * isPlausibleHiveAccount: 3–16 chars of [a-z0-9.-], with `-`/`.` never leading
 * or trailing. Applied to the NORMALIZED account, as the node does.
 */
export function isPlausibleHiveAccount(account: string): boolean {
	if (account.length < 3 || account.length > 16) return false;
	for (let i = 0; i < account.length; i++) {
		const c = account[i];
		if (c >= 'a' && c <= 'z') continue;
		if (c >= '0' && c <= '9') continue;
		if (c === '-' || c === '.') {
			// Never leading or trailing, so an id cannot be padded into a
			// different-looking-but-equal form.
			if (i === 0 || i === account.length - 1) return false;
			continue;
		}
		return false;
	}
	return true;
}

/**
 * isPlausibleUboId: 1–128 bytes of printable non-space ASCII (0x20 < c < 0x7f),
 * checked on the CANONICAL form. The node bounds it rather than giving it a
 * format: it is an opaque reference to off-chain vetting.
 *
 * The charset is security, not hygiene: the proposal id is
 * hash(candidate ‖ 0x00 ‖ ubo), and that NUL delimiter is only unambiguous
 * while neither field can contain a NUL.
 */
export function isPlausibleUboId(ubo: string): boolean {
	const u = canonicalUboId(ubo);
	if (u.length === 0 || u.length > 128) return false;
	for (let i = 0; i < u.length; i++) {
		const c = u.charCodeAt(i);
		// Non-ASCII is excluded too: its UTF-8 bytes are all >= 0x80, which the
		// node's byte-wise check rejects.
		if (c <= 0x20 || c >= 0x7f) return false;
	}
	return true;
}

/**
 * governance.AdmitSeatProposalID: `admit_seat:` + hex(sha256(
 * normalized candidate ‖ 0x00 ‖ canonical ubo_id )).
 */
export async function admitSeatProposalId(candidate: string, uboId: string): Promise<string> {
	const account = normalizeAccount(candidate);
	const ubo = canonicalUboId(uboId);
	const bytes = new Uint8Array([
		...new TextEncoder().encode(account),
		0,
		...new TextEncoder().encode(ubo)
	]);
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	const hex = Array.from(new Uint8Array(digest))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
	return `${ADMIT_SEAT_TYPE}:${hex}`;
}

/**
 * RequiredWeight for a one-vote-per-seat electorate: ceil(2W/3), computed as
 * the node does — (2W+2)/3 in integer arithmetic — so the two never disagree by
 * a rounding step. W is the seat count at the moment the round OPENED: seats
 * admitted mid-round do not raise the bar for a round already open.
 */
export function requiredVotes(seatCount: number): number {
	if (!Number.isFinite(seatCount) || seatCount <= 0) return 0;
	return Math.floor((2 * seatCount + 2) / 3);
}

/**
 * PoaAdmitVoteWindowBlocks: how long a round stays open, in L1 blocks.
 * Mainnet 86,400 (~3 days at 3s), testnet 7,200 (~6 h) — system-config.go.
 * A round that expires is not fatal: a later vote starts a fresh one.
 */
export function admitVoteWindowBlocks(netId: string): number {
	return netId === 'vsc-testnet' ? 7_200 : 86_400;
}

/** The L1 block at which an open round expires. */
export function admitVoteExpiryBlock(creationBlock: number, netId: string): number {
	return creationBlock + admitVoteWindowBlocks(netId);
}
