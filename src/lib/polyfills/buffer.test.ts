import { describe, it, expect, afterEach } from 'vitest';
import { installBufferPolyfill } from './buffer';

type Scope = typeof globalThis & { Buffer?: unknown };
const scope = globalThis as Scope;
const real = scope.Buffer;

afterEach(() => {
	scope.Buffer = real;
});

describe('installBufferPolyfill', () => {
	it('defines a working global Buffer where there is none (the browser)', () => {
		// @ts-expect-error - emulating a browser, which has no Buffer at all
		delete scope.Buffer;
		expect(scope.Buffer).toBeUndefined();

		installBufferPolyfill();

		// The exact call Reown's Bitcoin connectors make on a wallet signature.
		const signature = new Uint8Array([31, 2, 3, 255]);
		const B = scope.Buffer as typeof import('buffer').Buffer;
		expect(B.from(signature).toString('base64')).toBe('HwID/w==');
	});

	it('leaves an existing Buffer alone (SSR, tests, Node)', () => {
		installBufferPolyfill();
		expect(scope.Buffer).toBe(real);
	});
});
