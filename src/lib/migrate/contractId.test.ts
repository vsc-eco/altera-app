import { expect, it } from 'vitest';
import { contractIdOf } from './contractId';
import expected from './fixture/expected.json';

it('gives the ids go-vsc-node gives', () => {
	for (const [tx, id] of Object.entries(expected.ids)) expect(contractIdOf(tx)).toBe(id);
});
