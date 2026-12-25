/**
 * A page whose steps are read from the chain: look, sign, and wait until the chain shows
 * what was signed.
 *
 * Magi carries a call out some blocks after Hive took it, and a step that is not done yet
 * looks as if nothing had been signed. So what was signed is kept in this browser until
 * the chain shows it or says no, and no button is offered in between: not after a reload,
 * and not when it takes longer than usual.
 */
import { inTime } from '$lib/magiTransactions/inTime';
import { awaitL2Result } from '$lib/magiTransactions/l2Result';
import { neverTaken } from '$lib/magiTransactions/needs';
import { explain, Problem, refusedAfter } from '$lib/magiTransactions/problem';
import { vscNetworkId } from '../../client';

type Sent = { tx: string; at: number; mark: string; what: string };

/** Confirmed, and the step is still the same: then it was not the step's own call. */
const SHOWN = 60_000;

/** From a wallet's signature to the chain showing it. */
const UNSURE = 15_000;

const keyOf = (scope: string) => `sent:${vscNetworkId}:${scope}`;

export class Flow<T> {
	/** The last look at the chain. */
	now = $state.raw<T | null>(null);
	/** Of what was signed. Stays until the next try. */
	problem = $state.raw<Problem | null>(null);
	/** Of the last look. The next one mends it. */
	trouble = $state.raw<Problem | null>(null);
	/** What is being signed, or waited for with the wallet's answer in hand. */
	busy = $state('');
	sent = $state.raw<Sent | null>(null);

	constructor(
		private of: {
			/** Answers undefined when the question is out of date, another token was picked. */
			read: () => Promise<T | undefined>;
			/** Two looks with the same mark show the same thing to sign. */
			mark: (t: T) => string;
			/** Whose page this is: account and token. */
			scope: () => string;
			poll?: number;
		}
	) {}

	/** `scope`: where it was signed. The person can have moved on while the wallet was open. */
	private keep(sent: Sent | null, scope = this.of.scope()) {
		if (scope === this.of.scope()) this.sent = sent;
		try {
			if (sent) localStorage.setItem(keyOf(scope), JSON.stringify(sent));
			else localStorage.removeItem(keyOf(scope));
		} catch {
			// a full or closed storage: this page still knows
		}
	}

	/** Another token or account. */
	reset() {
		[this.now, this.problem, this.trouble, this.busy] = [null, null, null, ''];
		this.sent = null;
		try {
			const kept = localStorage.getItem(keyOf(this.of.scope()));
			this.sent = JSON.parse(kept ?? 'null') as Sent | null;
		} catch {
			// nothing kept
		}
	}

	async look(): Promise<T | undefined> {
		const scope = this.of.scope();
		try {
			const now = await inTime(this.of.read(), 'The Magi node', 60_000);
			if (now === undefined || scope !== this.of.scope()) return;
			this.now = now;
			if (this.sent) await this.settle(now);
			this.trouble = null;
			return now;
		} catch (err) {
			if (scope === this.of.scope()) this.trouble = explain(err);
		}
	}

	/** What became of the last signature. The chain's state says it before the result does. */
	private async settle(now: T) {
		const sent = this.sent!;
		// Before the refusal: a batch somebody else has sent as well fails the second time
		// although the step is done.
		if (this.of.mark(now) !== sent.mark) return this.keep(null);
		const res = await awaitL2Result(sent.tx, { timeoutMs: 0 });
		if (this.sent !== sent) return;
		if (res.state === 'failed') {
			this.keep(null);
			this.problem = refusedAfter(res.error);
		} else if (res.state === 'confirmed') {
			if (Date.now() - sent.at > SHOWN) this.keep(null);
		} else if (await neverTaken(sent.at, res)) {
			if (this.sent !== sent) return;
			this.keep(null);
			this.problem = new Problem(
				'Hive did not take the last signature.',
				'Nothing was carried out and nothing was paid. Sign again.',
				{ kind: 'again' }
			);
		}
	}

	/**
	 * Signs one step and answers whether the chain has carried it out. `shown` is what the
	 * person saw when they clicked: the chain can be ahead of the screen, by another tab or
	 * device, and then nothing is signed.
	 */
	async act(what: string, shown: T, run: () => Promise<string | void>): Promise<boolean> {
		if (this.busy || this.sent) return false;
		const scope = this.of.scope();
		[this.busy, this.problem] = [what, null];
		try {
			const now = await this.look();
			if (!now || this.of.mark(now) !== this.of.mark(shown)) return false;
			const tx = await run();
			if (tx) this.keep({ tx, at: Date.now(), mark: this.of.mark(shown), what }, scope);
			if (scope !== this.of.scope()) return false;
			if (tx) {
				for (const end = Date.now() + 120_000; Date.now() < end; ) {
					await new Promise((r) => setTimeout(r, this.of.poll ?? 3000));
					if (scope !== this.of.scope()) return false;
					await this.look();
					if (!this.sent) return !this.problem;
				}
				return false; // `sent` stays, and so do the page's own looks
			}
			// A deploy: it is found by its own transaction (state.ts).
			await this.look();
			return true;
		} catch (err) {
			if (scope !== this.of.scope()) return false;
			this.problem = explain(err);
			// The wallet did not say no, so it may have gone through. No second signature
			// before the chain has had the time to show it.
			if (this.problem.unsure) await new Promise((r) => setTimeout(r, UNSURE));
			if (scope === this.of.scope()) await this.look();
			return false;
		} finally {
			if (scope === this.of.scope()) this.busy = '';
		}
	}
}
