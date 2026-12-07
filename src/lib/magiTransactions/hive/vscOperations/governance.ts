import type { CustomJsonOperation } from '@hiveio/dhive';

/**
 * Build a `vsc.reserve_vote` custom_json op — a witness's approval vote on an
 * open RESERVE-PAYOUT proposal. (Slash restorations use a different op — see
 * `getSlashRestoreVoteOp`.)
 *
 * The payload's `id` is the proposal's deterministic `proposalId` (e.g.
 * `reserve_payout:<sha256hex>`), which is the unit witnesses reference when
 * voting. Signed with the voter's Active authority, like the other VSC
 * consensus ops.
 *
 * @param voter the voting witness's Hive account (the signed-in user)
 * @param proposalId the GovernanceProposal.proposalId being approved
 */
export function getReserveVoteOp(voter: string, proposalId: string): CustomJsonOperation {
	return [
		'custom_json',
		{
			required_auths: [voter],
			required_posting_auths: [],
			id: 'vsc.reserve_vote',
			json: JSON.stringify({ id: proposalId })
		}
	];
}

/**
 * Build a `vsc.slash_restore` custom_json op — a witness's vote to restore a
 * wrongfully-slashed bond while the slash is still pending.
 *
 * Unlike reserve spends (`vsc.reserve_vote`, keyed by proposalId), restorations
 * use THIS op for BOTH proposing and voting, keyed by the slash's Hive tx id +
 * the slashed account — the first such op creates the proposal and records the
 * proposer's vote. Mirrors the node's `vsc.slash_restore` handler payload
 * (`{ id: <slash tx id>, account: <slashed account> }`, see go-vsc-node
 * modules/state-processing/governance_slash_restore.go). Signed with the
 * voter's Active authority.
 *
 * @param voter the voting witness's Hive account (the signed-in user)
 * @param slashTxId the Hive tx id of the safety slash (GovernanceProposal.slashTxId)
 * @param slashedAccount the slashed account to restore (GovernanceProposal.slashedAccount)
 */
export function getSlashRestoreVoteOp(
	voter: string,
	slashTxId: string,
	slashedAccount: string
): CustomJsonOperation {
	return [
		'custom_json',
		{
			required_auths: [voter],
			required_posting_auths: [],
			id: 'vsc.slash_restore',
			json: JSON.stringify({ id: slashTxId, account: slashedAccount })
		}
	];
}

/**
 * Build a `vsc.admit_vote` custom_json op — a SEATED operator's vote to admit a
 * vetted candidate into the POA seat registry.
 *
 * There is no separate "create" op: every vote for the same
 * (candidate, ubo_id) pair derives the same proposal id, so the FIRST such op
 * opens the round (and starts its ~3-day window) while later ones add votes.
 * Approval needs ceil(2/3) of the seats.
 *
 * `ubo_id` is the off-chain vetting reference for the candidate's ultimate
 * beneficial owner. The chain enforces that it is present and UNIQUE across
 * seats — one operator, one seat — but it cannot and does not verify that the
 * string is true; that is what the vetting before the vote is for. It is also
 * part of the proposal id, so two voters passing different strings vote on two
 * DIFFERENT proposals: pass the exact value the round was opened with (see
 * $lib/witness/admitSeat, which recomputes the id to prove the match).
 *
 * Mirrors go-vsc-node modules/state-processing/poa_admission.go
 * (handleAdmitVote). Signed with the voter's Active authority.
 *
 * @param voter the voting operator's Hive account (must hold a POA seat)
 * @param candidate the account being admitted
 * @param uboId the vetted beneficial-owner reference for the candidate
 * @param netId the VSC network id (`vsc-mainnet` / `vsc-testnet`)
 */
export function getAdmitSeatVoteOp(
	voter: string,
	candidate: string,
	uboId: string,
	netId: string
): CustomJsonOperation {
	return [
		'custom_json',
		{
			required_auths: [voter],
			required_posting_auths: [],
			id: 'vsc.admit_vote',
			json: JSON.stringify({ candidate, ubo_id: uboId, net_id: netId })
		}
	];
}
