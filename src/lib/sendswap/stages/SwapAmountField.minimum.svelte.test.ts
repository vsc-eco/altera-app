/**
 * The swap card's amount field and the bridge floor it shows.
 *
 * The figure has to survive alongside the inline errors rather than replace
 * them: paying from Ethereum can be under the floor AND over the balance at
 * once, and a reader who is told only one of those fixes one and presses on.
 * That is why the minimum has its own line instead of a slot in the USD row,
 * and this pins it.
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import SwapAmountField from './SwapAmountField.svelte';
import { createRawSnippet } from 'svelte';

const snippet = (html: string) => createRawSnippet(() => ({ render: () => html }));

const base = {
	label: 'You pay',
	onPickToken: () => {},
	amount: snippet('<span>amount field</span>')
};

describe('SwapAmountField: the minimum line', () => {
	it('shows the floor when one applies', () => {
		render(SwapAmountField, { props: { ...base, minimum: 'Minimum 0.001 ETH' } });
		expect(screen.getByText('Minimum 0.001 ETH')).toBeTruthy();
	});

	it('shows nothing when no floor applies', () => {
		render(SwapAmountField, { props: { ...base, minimum: null } });
		expect(screen.queryByText(/Minimum/)).toBeNull();
	});

	it('omitting it entirely is the same as none', () => {
		render(SwapAmountField, { props: base });
		expect(screen.queryByText(/Minimum/)).toBeNull();
	});

	/** Both at once: the floor is not an error and does not displace one. */
	it('sits beside an inline error rather than replacing it', () => {
		render(SwapAmountField, {
			props: {
				...base,
				minimum: 'Minimum 0.001 ETH',
				errors: snippet('<span>Insufficient balance</span>')
			}
		});
		expect(screen.getByText('Minimum 0.001 ETH')).toBeTruthy();
		expect(screen.getByText('Insufficient balance')).toBeTruthy();
	});

	it('the balance line is left alone', () => {
		render(SwapAmountField, {
			props: { ...base, balance: 'Balance: 0.5 ETH', minimum: 'Minimum 0.001 ETH' }
		});
		expect(screen.getByText('Balance: 0.5 ETH')).toBeTruthy();
		expect(screen.getByText('Minimum 0.001 ETH')).toBeTruthy();
	});
});
