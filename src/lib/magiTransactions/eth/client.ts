import { encodePayload } from 'dag-jose-utils';
import { headerRcLimit } from './evmSwap';
import { encode as encodeCborg } from './cborg_utils/encode';
import { decode as decodeCborg } from './cborg_utils/decode';
import { ensureWalletConnection } from '$lib/auth/reown/reconnect';
import { GetAccountNonceStore, SubmitTransactionV1Store } from '$houdini';
import { queryOnce } from '$lib/queryOnce';
import { OUTCOME_UNKNOWN } from '../outcomeUnknown';
import { currentGqlUrl, vscNetworkId } from '../../../client';

export type Client = {
	api: string;
	userId: string;
	nonce: number | null;
	netId: string;
};

export type TransferTransaction = {
	op: 'transfer';
	payload: {
		from: string;
		to: string;
		amount: string;
		asset: string;
		memo?: string;
	};
};

export type DepositTransaction = {
	op: 'deposit';
	payload: {
		from: string;
		to: string;
		amount: string;
		asset: string;
		memo?: string;
	};
};

export type WithdrawTransaction = {
	op: 'withdraw';
	payload: {
		from: string;
		to: string;
		amount: string;
		asset: string;
		memo?: string;
	};
};

export type CallContractTransaction = {
	op: 'call';
	payload: {
		contract_id: string;
		action: string;
		payload: string;
		rc_limit: number;
		intents: Array<{ type: string; args: Record<string, string> }>;
		caller: string;
	};
};

export type StakeTransaction = {
	op: 'stake_hbd' | 'unstake_hbd';
	payload: {
		from: string;
		to: string;
		amount: string;
		asset: string;
		type: string;
	};
};

export type ConsensusStakeTransaction = {
	op: 'consensus_stake' | 'consensus_unstake';
	payload: {
		from: string;
		to: string;
		amount: string;
		asset: string;
		type: string;
	};
};

export type Transaction =
	| TransferTransaction
	| WithdrawTransaction
	| StakeTransaction
	| ConsensusStakeTransaction
	| DepositTransaction
	| CallContractTransaction;

export type VSCTransactionOp = {
	type: string;
	payload: Uint8Array; // CBOR-encoded payload
};

export interface VSCTransactionContainer {
	__t: 'vsc-tx';
	__v: '0.2';
	headers: {
		nonce: number;
		required_auths: string[];
		rc_limit: number;
		net_id: string;
	};
	tx: {
		type: string;
		payload: Uint8Array;
	}[];
}

// Signing shell with decoded payloads for display
export interface VSCTransactionSigningShell {
	__t: 'vsc-tx';
	__v: '0.2';
	headers: {
		nonce: number;
		required_auths: string[];
		rc_limit: number;
		net_id: string;
	};
	tx: {
		type: string;
		payload: string; // JSON string for display
	}[];
}

export type Signer<ExtraArgs extends any[] = []> = (
	signingShell: VSCTransactionSigningShell,
	client: Client,
	...signerArgs: ExtraArgs
) => SignedTransaction | Promise<SignedTransaction>;

export type Signature = {
	alg: string;
	kid: string;
	sig: string;
};

export type SignedTransaction = {
	sigs: Signature[];
	rawTx: Uint8Array;
};

export type TransactionResult = {
	id: string;
};

export enum TransactionDbType {
	null,
	input,
	output,
	virtual,
	core,
	anchor_ref
}

export interface SignatureContainer {
	__t: 'vsc-sig';
	sigs: Signature[];
}

// The node counts a transaction once it is in a block. Until then this page knows
// more: the next free number after one the node took, and the number of one whose
// answer was lost. Signing that number again is safe, only one of the two can run.
const nextNonce = new Map<string, number>();
const unanswered = new Map<string, number>();

export function createClient(userId: string, api?: string): Client {
	return {
		api: api ?? currentGqlUrl,
		userId,
		nonce: null,
		netId: vscNetworkId
	};
}

// Create VSC transaction operation from high-level transaction
function createVSCTransactionOp(tx: Transaction, userId: string): VSCTransactionOp {
	if (tx.op === 'consensus_stake' || tx.op === 'consensus_unstake') {
		throw new Error(`Unsupported operation ${tx.op} on VSC Network.`);
	}

	const encodedPayload = encodeCborg(tx.payload);

	return {
		type: tx.op,
		payload: encodedPayload
	};
}

export function createVSCTransactionContainer(
	transactions: Transaction[],
	client: Client
): VSCTransactionContainer {
	const ops = transactions.map((tx) => createVSCTransactionOp(tx, client.userId));

	// Collect all required auths from operations
	const requiredAuthsSet = new Set<string>();
	transactions.forEach((tx) => {
		if (tx.op === 'call') {
			requiredAuthsSet.add(tx.payload.caller);
		} else {
			requiredAuthsSet.add(tx.payload.from);
		}
	});

	return {
		__t: 'vsc-tx',
		__v: '0.2',
		headers: {
			nonce: client.nonce!,
			required_auths: Array.from(requiredAuthsSet),
			rc_limit: headerRcLimit(transactions),
			net_id: client.netId
		},
		tx: ops.map((op) => ({
			type: op.type,
			payload: op.payload
		}))
	};
}

// Recursively sort object keys alphabetically to match Go's json.Marshal output.
// This is critical: the backend reconstructs the signing struct by decoding CBOR
// payloads to Go maps and re-serializing via json.Marshal (which sorts keys
// alphabetically). The BTC signer signs the CID of the signing shell, so the
// JSON strings must be byte-identical to what the backend produces.
function sortKeys(obj: unknown): unknown {
	if (Array.isArray(obj)) return obj.map(sortKeys);
	if (typeof obj !== 'object' || obj === null) return obj;
	const sorted: Record<string, unknown> = {};
	for (const key of Object.keys(obj as Record<string, unknown>).sort()) {
		sorted[key] = sortKeys((obj as Record<string, unknown>)[key]);
	}
	return sorted;
}

export function createSigningShell(txContainer: VSCTransactionContainer): VSCTransactionSigningShell {
	const decodedOps = txContainer.tx.map((op) => ({
		type: op.type,
		// The node signs Go's JSON, which writes these as \u0026 and so on.
		payload: JSON.stringify(sortKeys(decodeCborg(op.payload))).replace(
			/[<>&\u2028\u2029]/g,
			(c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
		)
	}));

	return {
		__t: txContainer.__t,
		__v: txContainer.__v,
		headers: {
			nonce: txContainer.headers.nonce,
			required_auths: txContainer.headers.required_auths,
			rc_limit: txContainer.headers.rc_limit,
			net_id: txContainer.headers.net_id
		},
		tx: decodedOps
	};
}

function uint8ArrayToBase64(uint8Array: Uint8Array): string {
	let binaryString = '';
	uint8Array.forEach((byte) => {
		binaryString += String.fromCharCode(byte);
	});

	return btoa(binaryString);
}

type TupleRemoveFirstTwoValues<T extends any[]> = T extends [any, any, ...infer Rest]
	? [...Rest]
	: [];

export async function signAndBrodcastTransaction<
	SigningFunc extends Signer<ExtraSignerArgs>,
	ExtraSignerArgs extends any[]
>(
	txs: Transaction[],
	signer: SigningFunc,
	client: Client,
	signal: AbortSignal | undefined,
	...signerArgs: TupleRemoveFirstTwoValues<Parameters<SigningFunc>>
): Promise<TransactionResult> {
	// console.log('start of signAndBroadcastTransaction() function');
	const walletConnected = await ensureWalletConnection();
	if (!walletConnected) {
		throw new Error(`wallet connection failed`);
	}

	// console.log('wallet connected', walletConnected);

	if (client.nonce === null) {
		const res = await queryOnce(new GetAccountNonceStore(), {
			variables: { account: client.userId },
			policy: 'NetworkOnly'
		});
		client.nonce = res.data?.getAccountNonce?.nonce ?? null;
	}

	if (client.nonce === null) {
		throw new Error('The Magi node did not answer, so nothing was sent. Try again in a moment.');
	}
	// Something ran since the payment whose answer was lost, most likely that one.
	if (client.nonce > (unanswered.get(client.userId) ?? Infinity)) {
		unanswered.delete(client.userId);
		throw new Error(
			'A payment of this account went through since the one without an answer. Look in your history before you send it again.'
		);
	}
	client.nonce = Math.max(client.nonce, nextNonce.get(client.userId) ?? 0);

	// Create the transaction container with CBOR-encoded payloads
	const txContainer = createVSCTransactionContainer(txs, client);

	// console.log('TX (txContainer) before encoding', txContainer);

	// Create signing shell with decoded payloads for display
	const signingShell = createSigningShell(txContainer);

	// console.log('signing shell:', signingShell);

	const signedTx = await signer(
		signingShell,
		client,
		// @ts-ignore
		...signerArgs
	);

	const sigEncoded = uint8ArrayToBase64(
		(
			await encodePayload({
				__t: 'vsc-sig',
				sigs: signedTx.sigs
			})
		).linkedBlock
	);
	const txEncoded = uint8ArrayToBase64((await encodePayload(txContainer)).linkedBlock);

	// console.log('sigEncoded', sigEncoded);
	// console.log('txEncoded', txEncoded);

	if (signal?.aborted) {
		throw new Error(`Transaction canceled by the user.`);
	}

	const response = await new SubmitTransactionV1Store()
		.fetch({
			variables: {
				tx: txEncoded,
				sig: sigEncoded
			},
			policy: 'NetworkOnly' // the store would answer a repeat from its memory
		})
		.catch(() => null);

	const id = response?.data?.submitTransactionV1?.id;
	const refused = response?.errors?.[0]?.message;
	if (!id && !refused) {
		unanswered.set(client.userId, client.nonce);
		throw new Error(OUTCOME_UNKNOWN);
	}
	if (!id) {
		// The node lost the one before: start from its own number again.
		if (/missing previous nonce/i.test(refused!)) {
			nextNonce.delete(client.userId);
			throw new Error(
				'The node did not take an earlier payment of this account, so this one was not sent either. Look in your history, then try again.'
			);
		}
		throw new Error(`vsc transaction failed: ${refused}`);
	}
	unanswered.delete(client.userId);
	nextNonce.set(client.userId, ++client.nonce);
	return { id };
}

export type OnchainTransaction = Transaction;

export function getDepositTransaction(
	from: string,
	to: string,
	amount: string,
	asset: string,
	memo?: string
): DepositTransaction {
	return {
		op: 'deposit',
		payload: {
			from,
			to,
			amount,
			asset,
			memo
		}
	};
}

export type SubmittedTransaction = {
	id: string;
};

export type HiveSigner<
	ExtraJsonArgs extends any[] = [],
	ExtraTransferArgs extends any[] = ExtraJsonArgs
> = {
	json(
		auth: 'active' | 'posting',
		id: 'vsc.tx',
		tx: any,
		...signerArgs: ExtraJsonArgs
	): SubmittedTransaction | Promise<SubmittedTransaction>;
	transfer(
		tx: DepositTransaction,
		...signerArgs: ExtraTransferArgs
	): SubmittedTransaction | Promise<SubmittedTransaction>;
};

export async function signAndBrodcastTransactionToHive<
	HiveSignerInstance extends HiveSigner<ExtraJsonSignerArgs, ExtraTransferSignerArgs>,
	ExtraJsonSignerArgs extends any[],
	ExtraTransferSignerArgs extends any[],
	Tx extends OnchainTransaction
>(
	tx: Tx,
	signer: HiveSignerInstance,
	auth: 'active' | 'posting',
	client: Client,
	...signerArgs: TupleRemoveFirstTwoValues<
		Parameters<HiveSignerInstance[Tx['op'] extends 'deposit' ? 'transfer' : 'json']>
	>
): Promise<TransactionResult> {
	if (tx.op === 'deposit') {
		const res = await signer.transfer(
			tx,
			// @ts-ignore
			...signerArgs
		);
		return res;
	}

	const txContainer = createVSCTransactionContainer([tx], client);

	const res = await signer.json(
		auth,
		'vsc.tx',
		txContainer,
		// @ts-ignore
		...signerArgs
	);
	return res;
}
