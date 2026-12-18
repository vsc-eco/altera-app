/**
 * Owner 17.12: every recipient or address field opens empty for the user to
 * type, never filled from the login. The Ethereum and Bitcoin withdraw pages
 * used to fill in the wallet's own address, so a withdrawal went back to the
 * same wallet by default and the field hid where the funds were going.
 */
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { WithdrawTxState } from '$lib/sendswap/utils/txState.svelte';
import { Coin, Network } from '$lib/sendswap/utils/sendOptions';

const login = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('$lib/auth/store', () => ({ getAuth: () => () => login.value }));
vi.mock('$lib/sendswap/utils/btcAddressGuard', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/sendswap/utils/btcAddressGuard')>()),
	fetchUserBtcDepositAddress: async () => null
}));
vi.mock('$lib/currency/convert', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/currency/convert')>()),
	getExchangeRates: async () => null
}));

const { default: Harness } = await import('$lib/sendswap/testing/WithdrawStageHarness.svelte');
const { default: EthereumWithdraw } = await import('./EthereumWithdraw.svelte');
const { default: BitcoinMainnetWithdraw } = await import('./BitcoinMainnetWithdraw.svelte');

function state(coin: typeof Coin.eth, to: typeof Network.ethMainnet) {
	const s = new WithdrawTxState();
	s.from = { coin, network: Network.magi };
	s.to = { coin, network: to };
	return s;
}

describe('withdraw address fields open empty', () => {
	it('Ethereum: an EVM login does not fill in its own address', async () => {
		const addr = '0x9804b6E1958A8e325471D81125E232AEB1Da5b90';
		login.value = {
			status: 'authenticated',
			value: { provider: 'reown', did: `did:pkh:eip155:1:${addr}`, address: addr }
		};
		render(Harness, {
			props: {
				txState: state(Coin.eth, Network.ethMainnet),
				stage: EthereumWithdraw,
				onEditStage: () => {}
			}
		});
		await tick();
		await new Promise((r) => setTimeout(r, 50));
		expect((document.getElementById('eth-address') as HTMLInputElement).value).toBe('');
	});

	it('Bitcoin: a Bitcoin login does not fill in its own address', async () => {
		const addr = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
		login.value = {
			status: 'authenticated',
			value: {
				provider: 'reown',
				did: `did:pkh:bip122:000000000019d6689c085ae165831e93:${addr}`,
				address: addr
			}
		};
		render(Harness, {
			props: {
				txState: state(Coin.btc, Network.btcMainnet),
				stage: BitcoinMainnetWithdraw,
				onEditStage: () => {}
			}
		});
		await tick();
		await new Promise((r) => setTimeout(r, 50));
		expect((document.getElementById('btc-address') as HTMLInputElement).value).toBe('');
	});
});
