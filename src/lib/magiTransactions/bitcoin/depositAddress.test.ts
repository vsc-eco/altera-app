/**
 * ALTERA-BTC-BOT-SINGLE-SOURCE-1: a BTC deposit address is shown only when it
 * is the BTC contract's own address for the instruction, under a generation
 * the contract credits, from vault keys two node operators agree on.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex, hexToBytes } from 'viem';

// [network, primary, backup, instruction, address] from the contract's own Go
// derivation (btc-mapping-contract f22d2fa mapping.DepositAddress), 12-08.
const GO_VECTORS: [string, string, string, string, string][] = [
	[
		'mainnet',
		'027d904166730f0846ee1a5ccb223d96629ad3979696a0a0a21067ba78535ef56a',
		'03aa1f2fcdb6a3903db82bbfaa3397417bc866ba607e9c84df63b893133e131314',
		'deposit_to=hive:milo-hpr',
		'bc1qsl6vfdx2sxmaxll826q2z8jpntun9ulh49yayfr38nlwrd7l0kzqquf0mt'
	],
	[
		'mainnet',
		'027d904166730f0846ee1a5ccb223d96629ad3979696a0a0a21067ba78535ef56a',
		'03aa1f2fcdb6a3903db82bbfaa3397417bc866ba607e9c84df63b893133e131314',
		'deposit_to=did:pkh:eip155:1:0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC',
		'bc1ql238gd9egvl3t3cckrmvv8tlup44ekn2nmmhdfua3m54n84ydxlqesum89'
	],
	[
		'mainnet',
		'027d904166730f0846ee1a5ccb223d96629ad3979696a0a0a21067ba78535ef56a',
		'03aa1f2fcdb6a3903db82bbfaa3397417bc866ba607e9c84df63b893133e131314',
		'swap_to=hive%3Aalice&asset_out=hbd&destination_chain=HIVE&refund_to=bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5&min_amount_out=1234',
		'bc1qd73gpgdlz5za50yp4e5uplwkxasx00wtau7tsxy782fx25pvh5lsghxftf'
	],
	[
		'mainnet',
		'033249a854a8049903e5e36e828cfc7f8641e8fb6b04115d167046230fcf903390',
		'03aa1f2fcdb6a3903db82bbfaa3397417bc866ba607e9c84df63b893133e131314',
		'deposit_to=hive:milo-hpr',
		'bc1q4myf2c7mp2cjp7xv3y3kr52vek60yr5tdpewagxrylqe9wrzqq8svatwdj'
	],
	[
		'mainnet',
		'033249a854a8049903e5e36e828cfc7f8641e8fb6b04115d167046230fcf903390',
		'03aa1f2fcdb6a3903db82bbfaa3397417bc866ba607e9c84df63b893133e131314',
		'deposit_to=did:pkh:eip155:1:0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC',
		'bc1qzr2hq4srna6yvmh2jhcm8xfjhdlgu9sswjf5fekrsptvd06dj5qs2g7g54'
	],
	[
		'mainnet',
		'033249a854a8049903e5e36e828cfc7f8641e8fb6b04115d167046230fcf903390',
		'03aa1f2fcdb6a3903db82bbfaa3397417bc866ba607e9c84df63b893133e131314',
		'swap_to=hive%3Aalice&asset_out=hbd&destination_chain=HIVE&refund_to=bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5&min_amount_out=1234',
		'bc1qxz9arq70k3gzeajx8545kpdzh67zvezwvf2n86lqhj9l4xyflszsvh8mj4'
	],
	[
		'testnet',
		'02a1df7d65f767bc261aabd76903945309857c5483ab77c6d01d4f05fcc57da3ac',
		'0242f9da15eae56fe6aca65136738905c0afdb2c4edf379e107b3b00b98c7fc9f0',
		'deposit_to=hive:milo-hpr',
		'tb1qm3t8sa338hvynus0k7mvjg6elf5mhejv9kwp408ukyefww5v0ersa7zsqk'
	],
	[
		'testnet',
		'02a1df7d65f767bc261aabd76903945309857c5483ab77c6d01d4f05fcc57da3ac',
		'0242f9da15eae56fe6aca65136738905c0afdb2c4edf379e107b3b00b98c7fc9f0',
		'deposit_to=did:pkh:eip155:1:0x6266b79f55A3F0873e6d92FE76D33233ffCcbAeC',
		'tb1qszak5jqkr4kduemj506ddtzsgjquahn2c6pjj22wmpsc3sz5hmdscykvuw'
	],
	[
		'testnet',
		'02a1df7d65f767bc261aabd76903945309857c5483ab77c6d01d4f05fcc57da3ac',
		'0242f9da15eae56fe6aca65136738905c0afdb2c4edf379e107b3b00b98c7fc9f0',
		'swap_to=hive%3Aalice&asset_out=hbd&destination_chain=HIVE&refund_to=bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5&min_amount_out=1234',
		'tb1qu0cs20raumj4wt79etghccu73sgt5n2nszkwhnqt3sgg2dua97xqpsnm9e'
	]
];

// The mainnet BTC contract's vault list on 12-08 (okinoko and milohpr alike):
// generation 0 Inactive (still credited), generation 1 Active.
const MAINNET_V =
	'00000000027d904166730f0846ee1a5ccb223d96629ad3979696a0a0a21067ba78535ef56a03aa1f2fcdb6a3903db82bbfaa3397417bc866ba607e9c84df63b893133e13131404000000000000000000000000000ee370000ee38c00000001033249a854a8049903e5e36e828cfc7f8641e8fb6b04115d167046230fcf90339003aa1f2fcdb6a3903db82bbfaa3397417bc866ba607e9c84df63b893133e1313140100000000000ee357000ee3700000000000000000';
const MAINNET_STATE = {
	v: MAINNET_V,
	va: '00000001',
	pubkey: '027d904166730f0846ee1a5ccb223d96629ad3979696a0a0a21067ba78535ef56a',
	backupkey: '03aa1f2fcdb6a3903db82bbfaa3397417bc866ba607e9c84df63b893133e131314'
};
const MILO = 'deposit_to=hive:milo-hpr';
// The bot's live reply for MILO on 12-08 (generation 1).
const MILO_GEN1 = 'bc1q4myf2c7mp2cjp7xv3y3kr52vek60yr5tdpewagxrylqe9wrzqq8svatwdj';
const MILO_GEN0 = 'bc1qsl6vfdx2sxmaxll826q2z8jpntun9ulh49yayfr38nlwrd7l0kzqquf0mt';
const STUB = 'bc1qf87mytrp3dj9sm2y2yensj3g454n3p6k2t6sr5'; // any other address
const HEAD = 112_350_950;

type Reply = { block: number; state: Record<string, string | null> } | 'down';
const replies = new Map<string, Reply>();
beforeEach(() => {
	replies.clear();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
			if (url !== '/api/gql?service=vsc') {
				// The Hive head the node heights are measured against.
				expect(JSON.parse(init.body).method).toBe('condenser_api.get_dynamic_global_properties');
				return new Response(JSON.stringify({ result: { head_block_number: HEAD } }));
			}
			const body = JSON.parse(init.body);
			expect(body.variables).toEqual({
				c: 'vsc1BdrQ6EtbQ64rq2PkPd21x4MaLnVRcJj85d',
				k: ['v', 'va', 'pubkey', 'backupkey']
			});
			const r = replies.get(init.headers['x-gql-upstream']) ?? 'down';
			if (r === 'down') throw new TypeError('fetch failed');
			return new Response(
				JSON.stringify({
					data: { localNodeInfo: { last_processed_block: r.block }, getStateByKeys: r.state }
				})
			);
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

const { btcDepositAddressFor, activeVaultKeys, verifiedBtcDepositAddress } =
	await import('./depositAddress');
const { agreedReadTiming } = await import('$lib/nodeSelection/agreedRead');
agreedReadTiming.gapMs = 1;

const OKI = 'https://api.okinoko.io';
const TCX = 'https://vsc.techcoderx.com';
const MILO_NODE = 'https://magi.milohpr.com';

/** One 91-byte vault entry (types.go layout). */
function entry(gen: number, status: number, primary: string, backup: string): string {
	const b = new Uint8Array(91);
	new DataView(b.buffer).setUint32(0, gen);
	b.set(hexToBytes(`0x${primary}`), 4);
	b.set(hexToBytes(`0x${backup}`), 37);
	b[70] = status;
	return bytesToHex(b).slice(2);
}

describe('btcDepositAddressFor', () => {
	it('derives what the contract derives (Go vectors, mainnet and testnet)', () => {
		for (const [net, primary, backup, instruction, address] of GO_VECTORS) {
			const keys = { primary: hexToBytes(`0x${primary}`), backup: hexToBytes(`0x${backup}`) };
			expect(btcDepositAddressFor(instruction, keys, net as 'mainnet' | 'testnet')).toBe(address);
		}
	});
});

describe('activeVaultKeys', () => {
	it('the active generation only, as the bot derives (live mainnet state: gen 1)', () => {
		const keys = activeVaultKeys(MAINNET_STATE);
		expect(keys.generation).toBe(1);
		expect(btcDepositAddressFor(MILO, keys, 'mainnet')).toBe(MILO_GEN1);
	});

	it('va naming a generation that is not Active, absent from the list, or without keys: refused', () => {
		const p = MAINNET_STATE.pubkey;
		const b = MAINNET_STATE.backupkey;
		for (const status of [0, 2, 3, 4, 5])
			expect(() =>
				activeVaultKeys({ ...MAINNET_STATE, v: entry(1, status, p, b), va: '00000001' })
			).toThrow('not active');
		expect(() => activeVaultKeys({ ...MAINNET_STATE, va: '00000002' })).toThrow(
			'not in the vault list'
		);
		expect(() =>
			activeVaultKeys({ ...MAINNET_STATE, v: entry(1, 1, '00'.repeat(33), b), va: '00000001' })
		).toThrow('no keys');
	});

	it('a vault list with no readable va: refused', () => {
		for (const va of [null, '', '01', '0000000001'])
			expect(() => activeVaultKeys({ ...MAINNET_STATE, va })).toThrow('no active generation');
	});

	it('no vault list: the registered pair while gen 0 is active, refused once a later one is (C1)', () => {
		for (const va of [null, '00000000'])
			expect(
				btcDepositAddressFor(MILO, activeVaultKeys({ ...MAINNET_STATE, v: null, va }), 'mainnet')
			).toBe(MILO_GEN0);
		expect(() => activeVaultKeys({ ...MAINNET_STATE, v: null })).toThrow(
			'vault list missing while generation 1 is active'
		);
		expect(() => activeVaultKeys({ ...MAINNET_STATE, v: null, va: null, backupkey: null })).toThrow(
			'no vault keys'
		);
	});

	it('a vault list that is not whole entries is refused', () => {
		expect(() => activeVaultKeys({ ...MAINNET_STATE, v: MAINNET_V + '00' })).toThrow();
	});
});

describe('verifiedBtcDepositAddress', () => {
	it("the bot's address for the active generation: shown", async () => {
		replies.set(OKI, { block: HEAD, state: MAINNET_STATE });
		replies.set(MILO_NODE, { block: HEAD, state: MAINNET_STATE });
		expect(await verifiedBtcDepositAddress(MILO, MILO_GEN1, 'mainnet')).toBe(MILO_GEN1);
	});

	it('R6-INACTIVE-GEN: an older generation still credited until its purge: refused', async () => {
		// Mainnet 12-08: gen 0 Inactive since BTC 975,756, purgeable from 980,076.
		replies.set(OKI, { block: HEAD, state: MAINNET_STATE });
		replies.set(MILO_NODE, { block: HEAD, state: MAINNET_STATE });
		await expect(verifiedBtcDepositAddress(MILO, MILO_GEN0, 'mainnet')).rejects.toThrow(
			"not the Bitcoin contract's address"
		);
	});

	it('agreed keys with no usable active generation: refused, nothing derived', async () => {
		const broken = { ...MAINNET_STATE, v: null };
		replies.set(OKI, { block: HEAD, state: broken });
		replies.set(MILO_NODE, { block: HEAD, state: broken });
		await expect(verifiedBtcDepositAddress(MILO, MILO_GEN0, 'mainnet')).rejects.toThrow(
			'no usable active keys'
		);
	});

	it("any other address, or another instruction's: refused", async () => {
		replies.set(OKI, { block: HEAD, state: MAINNET_STATE });
		replies.set(MILO_NODE, { block: HEAD, state: MAINNET_STATE });
		for (const bad of [STUB, 'not-a-bitcoin-address', ''])
			await expect(verifiedBtcDepositAddress(MILO, bad, 'mainnet')).rejects.toThrow(
				"not the Bitcoin contract's address"
			);
		await expect(
			verifiedBtcDepositAddress('deposit_to=hive:someoneelse', MILO_GEN1, 'mainnet')
		).rejects.toThrow("not the Bitcoin contract's address");
	});

	it('a node naming its own keys: refused, never its address', async () => {
		const liar = {
			...MAINNET_STATE,
			v: entry(0, 1, '02' + '22'.repeat(32), MAINNET_STATE.backupkey),
			va: '00000000'
		};
		replies.set(OKI, { block: HEAD, state: MAINNET_STATE });
		replies.set(MILO_NODE, { block: HEAD, state: MAINNET_STATE });
		replies.set(TCX, { block: HEAD, state: liar });
		const liarAddress = btcDepositAddressFor(MILO, activeVaultKeys(liar), 'mainnet');
		await expect(verifiedBtcDepositAddress(MILO, liarAddress, 'mainnet')).rejects.toThrow(
			'could not be confirmed by two Magi nodes'
		);
		await expect(verifiedBtcDepositAddress(MILO, MILO_GEN1, 'mainnet')).rejects.toThrow(
			'could not be confirmed by two Magi nodes'
		);
	});

	it('only one operator answers: refused', async () => {
		replies.set(OKI, { block: HEAD, state: MAINNET_STATE });
		await expect(verifiedBtcDepositAddress(MILO, MILO_GEN1, 'mainnet')).rejects.toThrow(
			'could not be confirmed by two Magi nodes'
		);
	});
});
