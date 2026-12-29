/**
 * One card's signatures for magi.dao. With one key it is a step like any other (`Flow`).
 * With two, Keychain hands it to the other members and there is no transaction to follow:
 * then it is remembered that it was passed on, until the chain shows it or a day is over.
 */
import type { Aioha } from '@aioha/aioha';
import type { Call } from '$lib/magiTransactions/contractCalls';
import { Flow } from '$lib/migrate/flow.svelte';
import { vscNetworkId } from '../../client';
import { answer, type Desk } from './approvals';

type Passed = { what: string; at: number; mark: string };
/** Keychain's own limit for the other signatures. */
const DAY = 24 * 3600_000;

export class Signing<T> {
	flow: Flow<T>;
	private passed = $state.raw<Passed | null>(null);
	/** The last click once more, after a fix. None after a reload. */
	again = $state.raw<(() => unknown) | undefined>();

	constructor(
		private of: {
			/** The card. */
			key: () => string;
			/** What the card shows now, from the chain. */
			read: () => Promise<T | undefined>;
			mark: (t: T) => string;
			desk: () => Desk;
			who: () => { aioha?: Aioha; me?: string };
			/** The chain has it. */
			done: () => Promise<void>;
		}
	) {
		this.flow = new Flow<T>({
			read: of.read,
			mark: of.mark,
			scope: () => `approval:${of.key()}:${of.who().me}`
		});
	}

	private get slot() {
		return `passed:${vscNetworkId}:${this.of.key()}`;
	}

	/** Call on mount, and what it answers on the way out. */
	start(): () => void {
		try {
			this.passed = JSON.parse(localStorage.getItem(this.slot) ?? 'null');
		} catch {
			// nothing kept
		}
		this.flow.reset();
		const timer = setInterval(async () => {
			if (!this.flow.sent || this.flow.busy) return;
			await this.flow.look();
			if (!this.flow.sent) await this.refresh();
		}, 6000);
		return () => clearInterval(timer);
	}

	/** The answer is in and the card still shows what was before it: nothing to sign yet. */
	refreshing = $state(false);
	private async refresh() {
		this.refreshing = true;
		try {
			await this.of.done();
		} finally {
			this.refreshing = false;
		}
	}

	/** What is with the other members, for what the card shows now. */
	waits(shown: T): string {
		const p = this.passed;
		return p && p.mark === this.of.mark(shown) && Date.now() - p.at < DAY ? p.what : '';
	}

	anew() {
		this.passed = null;
	}

	async sign(what: string, shown: T, call: Call) {
		const { aioha, me } = this.of.who();
		if (!aioha || !me) return;
		this.again = () => this.sign(what, shown, call);
		await this.flow.act(what, shown, async () => {
			const tx = await answer(aioha, me, this.of.desk(), call);
			if (tx) return tx;
			this.passed = { what, at: Date.now(), mark: this.of.mark(shown) };
			try {
				localStorage.setItem(this.slot, JSON.stringify(this.passed));
			} catch {
				// this page still knows
			}
		});
		await this.refresh();
	}
}
