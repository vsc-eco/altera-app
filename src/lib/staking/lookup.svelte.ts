/** Which of the tokens on a page have staking. `found` stays null until that is known. */
import { fetchStaking, type Staking } from './staking';

const AGAIN = 15_000;

/** Call while a component is set up. `ids`: contract ids, joined with commas. */
export function stakingOf(ids: () => string) {
	let found = $state.raw<Record<string, Staking> | null>(null);
	let failed = $state(false);

	async function look() {
		const list = ids();
		try {
			const next = await fetchStaking(list ? list.split(',') : []);
			if (list === ids()) [found, failed] = [next, false];
		} catch (err) {
			console.error('Failed to look for staking', err);
			if (list === ids()) failed = true;
		}
	}
	$effect(() => {
		ids();
		found = null;
		void look();
		const timer = setInterval(() => failed && look(), AGAIN);
		return () => clearInterval(timer);
	});

	return {
		get found() {
			return found;
		},
		/** The indexer did not answer. It is asked again by itself. */
		get failed() {
			return failed;
		},
		look
	};
}
