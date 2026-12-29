import { expect, it } from 'vitest';
import { logoOp, place } from './logo';

const signed = (token: string, image: string) =>
	logoOp('alice', token, `data:image/png;base64,${image}`) as unknown as [
		string,
		{ id: string; json: string }
	];

it('puts any shape into the square', () => {
	// Whole: the long side fits. Filled: the short one does, and the middle stays.
	expect(place(300, 100, true)).toEqual({ x: 0, y: 32, w: 96, h: 32 });
	expect(place(300, 100, false)).toEqual({ x: -96, y: 0, w: 288, h: 96 });
	expect(place(10, 40, true)).toEqual({ x: 36, y: 0, w: 24, h: 96 });
	for (const whole of [true, false])
		expect(place(2000, 2000, whole)).toEqual({ x: 0, y: 0, w: 96, h: 96 });
});

it('signs with the key that owns the token, and names the token', () => {
	const [kind, op] = signed('vscT', 'QUJD');
	expect(kind).toBe('custom_json');
	expect(op).toMatchObject({
		required_auths: ['alice'],
		required_posting_auths: [],
		id: 'magi.token_logo'
	});
	expect(JSON.parse(op.json)).toEqual({
		net_id: expect.stringMatching(/^vsc-/),
		token: 'vscT',
		image: 'QUJD'
	});
	// Hive takes 8,192.
	const longest = signed('v'.repeat(38), 'A'.repeat(7900));
	expect(longest[1].json.length).toBeLessThan(8192);
});
