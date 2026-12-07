import { describe, expect, it } from 'vitest';
import {
	admitSeatProposalId,
	admitVoteExpiryBlock,
	admitVoteWindowBlocks,
	canonicalUboId,
	isPlausibleHiveAccount,
	isPlausibleUboId,
	normalizeAccount,
	requiredVotes
} from './admitSeat';

// Vectors computed from the node's own derivation (go-vsc-node
// modules/governance/governance.go AdmitSeatProposalID at mainnet release
// 982798a8): "admit_seat:" + hex(sha256(normalized candidate ‖ 0x00 ‖ canonical ubo)).
const JEF_UBO_ID = 'admit_seat:10930f1e00fe56285e52427567c9ab156e16c148c58da8fd71851806695a52ce';

describe('admitSeatProposalId', () => {
	it('matches the node derivation', async () => {
		await expect(admitSeatProposalId('jef-001.magi', 'ubo-jef-2026')).resolves.toBe(JEF_UBO_ID);
		await expect(admitSeatProposalId('jef-001.magi', 'test-ubo')).resolves.toBe(
			'admit_seat:7fbac41bd005b2014aec5ecc8545005d55d264ce90bb232ee1c50038b77407e5'
		);
		await expect(admitSeatProposalId('alice', 'x')).resolves.toBe(
			'admit_seat:93a510de2b2a5fe2e0bb767c65fac9b52d7a1ec04acdd8e8aa3c92e4bb56ec54'
		);
	});

	it('normalizes the pair exactly as the node does, so casing cannot split a round', async () => {
		// hive: prefix + upper case on the account, surrounding space + upper
		// case on the ubo — all folded away before hashing.
		await expect(admitSeatProposalId('hive:JEF-001.MAGI', '  UBO-Jef-2026 ')).resolves.toBe(
			JEF_UBO_ID
		);
	});

	it('keeps the NUL delimiter unambiguous: shifting the field boundary is a different id', async () => {
		// Without the delimiter, ("ab","c") and ("a","bc") would collide and
		// votes for one pairing would pool into the admission of another.
		const a = await admitSeatProposalId('abc', 'de');
		const b = await admitSeatProposalId('abcd', 'e');
		expect(a).not.toBe(b);
	});
});

describe('isPlausibleHiveAccount', () => {
	it('accepts real account shapes', () => {
		for (const a of ['jef-001.magi', 'tibfox.vsc', 'botlord', 'ph1102.witness', 'abc'])
			expect(isPlausibleHiveAccount(a)).toBe(true);
	});

	it('rejects what the node rejects', () => {
		expect(isPlausibleHiveAccount('ab')).toBe(false); // < 3
		expect(isPlausibleHiveAccount('a'.repeat(17))).toBe(false); // > 16
		expect(isPlausibleHiveAccount('-abc')).toBe(false); // leading dash
		expect(isPlausibleHiveAccount('abc-')).toBe(false); // trailing dash
		expect(isPlausibleHiveAccount('.abc')).toBe(false); // leading dot
		expect(isPlausibleHiveAccount('abc.')).toBe(false); // trailing dot
		expect(isPlausibleHiveAccount('ABC')).toBe(false); // caller normalizes first
		expect(isPlausibleHiveAccount('a b')).toBe(false);
		expect(isPlausibleHiveAccount('a_b')).toBe(false);
	});
});

describe('isPlausibleUboId', () => {
	it('accepts printable non-space ASCII up to 128 chars', () => {
		expect(isPlausibleUboId('ubo-2026-0007')).toBe(true);
		expect(isPlausibleUboId('a'.repeat(128))).toBe(true);
	});

	it('rejects what the node rejects', () => {
		expect(isPlausibleUboId('')).toBe(false);
		expect(isPlausibleUboId('   ')).toBe(false); // empty once trimmed
		expect(isPlausibleUboId('a'.repeat(129))).toBe(false);
		expect(isPlausibleUboId('has space')).toBe(false);
		expect(isPlausibleUboId('tab\there')).toBe(false);
		expect(isPlausibleUboId('nul\u0000inside')).toBe(false); // the delimiter attack
		expect(isPlausibleUboId('café')).toBe(false); // UTF-8 bytes >= 0x80
	});
});

describe('requiredVotes', () => {
	it('is ceil(2/3) of the seats, matching the node', () => {
		expect(requiredVotes(16)).toBe(11); // today's mainnet registry
		// The Go source states both of these explicitly: 20 seats -> 14, and
		// 20 -> 21 does not raise the bar.
		expect(requiredVotes(20)).toBe(14);
		expect(requiredVotes(21)).toBe(14);
		expect(requiredVotes(1)).toBe(1);
		expect(requiredVotes(3)).toBe(2);
	});

	it('never returns a bar of 0 for a nonsense size', () => {
		expect(requiredVotes(0)).toBe(0);
		expect(requiredVotes(-5)).toBe(0);
		expect(requiredVotes(Number.NaN)).toBe(0);
	});
});

describe('round window', () => {
	it('uses the per-network PoaAdmitVoteWindowBlocks', () => {
		expect(admitVoteWindowBlocks('vsc-mainnet')).toBe(86_400);
		expect(admitVoteWindowBlocks('vsc-testnet')).toBe(7_200);
		expect(admitVoteExpiryBlock(112_300_000, 'vsc-mainnet')).toBe(112_386_400);
	});
});

describe('normalizers', () => {
	it('strips the hive: prefix and folds case', () => {
		expect(normalizeAccount(' HIVE:TibFox.VSC ')).toBe('tibfox.vsc');
		expect(canonicalUboId('  UBO-X  ')).toBe('ubo-x');
	});
});
