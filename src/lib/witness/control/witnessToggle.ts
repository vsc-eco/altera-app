/**
 * Enabling / disabling a witness.
 *
 * **This is NOT a custom_json.** It is a plain Hive L1 `account_update` whose
 * `json_metadata` carries the whole VSC announcement; the node's state engine
 * picks it up under `singleOp.Type == "account_update"` when
 * `services` contains `vsc.network`. Normally magid writes it from node
 * config — on mainnet there is no config toggle for `enabled` at all, so
 * flipping it by hand is the ONLY way to take a seat out of the running.
 *
 * It needs the ACTIVE key, and it does NOT need the node to be running: magid
 * plays no part in the broadcast.
 *
 * 🚨 **The metadata is read live and mutated in place.** Everything but
 * `vsc_node.witness.enabled` has to survive untouched: `did_keys` (with the
 * BLS `pop`), `peer_id`, `peer_id_pop`, `peer_addrs`, `gateway_key`,
 * `gateway_key_pop`, `delegation_mode`, and `services: ["vsc.network"]`.
 * Rebuilding the object from a local model DE-REGISTERS the node — ingest
 * requires the proofs-of-possession and the service tag. So this module never
 * constructs an announcement; it parses the one already on chain, changes one
 * boolean and re-serialises.
 */

import type { Operation } from '@hiveio/dhive';
import { getHiveAccounts } from '$lib/auth/hive/getHiveAccounts';

/** The service tag the node's ingest requires on a VSC announcement. */
export const VSC_SERVICE = 'vsc.network';

export type WitnessAccountMetadata = {
	/** The account's live `json_metadata`, parsed. */
	metadata: Record<string, unknown>;
	/** The account's current `memo_key` — a required field of the op, so it
	 *  has to be carried over or the update would blank it. */
	memoKey: string;
	/** `vsc_node.witness.enabled` as it stands on chain. */
	enabled: boolean;
};

export class WitnessToggleError extends Error {}

/**
 * Read the account's live announcement.
 *
 * Throws rather than returning a default for every shape it does not
 * recognise: writing a guessed announcement over a real one is the failure
 * this whole module is built to avoid, so an unparseable or non-VSC metadata
 * blob must stop the flow, not be replaced.
 */
export async function fetchWitnessAccountMetadata(
	account: string
): Promise<WitnessAccountMetadata> {
	const res = await getHiveAccounts([account]);
	const info = res?.result?.[0];
	if (!info) throw new WitnessToggleError(`No Hive account @${account}.`);
	const memoKey = info.memo_key;
	if (!memoKey) {
		throw new WitnessToggleError(
			`@${account} has no memo key — refusing to send a partial update.`
		);
	}

	let metadata: Record<string, unknown>;
	try {
		metadata = JSON.parse(info.json_metadata || '{}');
	} catch {
		throw new WitnessToggleError(
			`@${account}'s account metadata is not valid JSON. Rewriting it would wipe the node's registration, so this has to be fixed on the node first.`
		);
	}
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
		throw new WitnessToggleError(`@${account}'s account metadata is not an object.`);
	}

	const services = metadata['services'];
	if (!Array.isArray(services) || !services.includes(VSC_SERVICE)) {
		throw new WitnessToggleError(
			`@${account} has no VSC node announcement on chain (no "${VSC_SERVICE}" service). Only an announced witness can be enabled or disabled here.`
		);
	}
	const vscNode = metadata['vsc_node'];
	if (!vscNode || typeof vscNode !== 'object' || Array.isArray(vscNode)) {
		throw new WitnessToggleError(`@${account}'s announcement has no \`vsc_node\` block.`);
	}
	const witness = (vscNode as Record<string, unknown>)['witness'];
	const enabled =
		witness && typeof witness === 'object' && !Array.isArray(witness)
			? (witness as Record<string, unknown>)['enabled'] === true
			: false;

	return { metadata, memoKey, enabled };
}

/**
 * The same announcement with `vsc_node.witness.enabled` set to `enabled`.
 *
 * Every other key is carried through by reference from the parsed original —
 * the clone is shallow precisely along the path being changed and shares
 * everything else, so no field can be dropped by a serialisation round trip
 * this function controls.
 */
export function withWitnessEnabled(
	metadata: Record<string, unknown>,
	enabled: boolean
): Record<string, unknown> {
	const vscNode = (metadata['vsc_node'] ?? {}) as Record<string, unknown>;
	const witness = (vscNode['witness'] ?? {}) as Record<string, unknown>;
	return {
		...metadata,
		vsc_node: {
			...vscNode,
			witness: { ...witness, enabled }
		}
	};
}

/**
 * The `account_update` that flips the witness flag.
 *
 * Exactly three fields, matching a real announce (magi-node-001, Hive block
 * 112258611): `account`, `json_metadata`, `memo_key`. No `extensions`, no
 * authority fields — sending an authority field here would REPLACE that
 * authority, and omitting them is what leaves the account's keys alone.
 */
export function getWitnessToggleOp(
	account: string,
	metadata: Record<string, unknown>,
	memoKey: string,
	enabled: boolean
): Operation {
	return [
		'account_update',
		{
			account,
			json_metadata: JSON.stringify(withWitnessEnabled(metadata, enabled)),
			memo_key: memoKey
		}
	] as unknown as Operation;
}
