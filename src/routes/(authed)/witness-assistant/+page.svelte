<script lang="ts">
	import { getAuth } from '$lib/auth/store';
	import StakeUnstakeTabsModal from './StakeUnstakeTabsModal.svelte';
	import WitnessControl from './WitnessControl.svelte';
	import ContractUpdatesSection from '$lib/witness/contractUpdates/ContractUpdatesSection.svelte';
	import GovernanceProposals from './GovernanceProposals.svelte';
	import CurrentValidators from './CurrentValidators.svelte';
	import { Notice, PageHeader } from '$lib/ui';

	let auth = $derived(getAuth()());
	// True for Hive logins (and the not-yet-signed-in state); false only for EVM
	// wallets, which can't stake consensus or sign governance votes.
	let canStake = $derived(auth.value == undefined || auth.value.username != undefined);
</script>

<svelte:head>
	<title>Witness</title>
</svelte:head>

<PageHeader
	title="Witness"
	spacing="page"
	subtitle="Review pending contract updates, manage your consensus stake, and vote."
	hint="A witness runs a VSC node and takes part in consensus. Staking HIVE puts you in
	      the running for a committee seat; the committee produces blocks and approves
	      changes to the contracts the network runs on."
/>

<div class="page">
	<!-- 1. Contract updates lead. They are the only item on this page with a
	     deadline on it (a 48h timelock runs out whether or not anyone looked),
	     and auditing one is the job a witness is actually here to do. Visible
	     regardless of auth provider, so it sits outside the Hive gate. -->
	<ContractUpdatesSection />

	<!-- 2. Governance full width, directly under the updates: both are votes
	     with a clock on them, so the two things a witness owes the network
	     sit together at the top. The card carries wide content — a proposal
	     row is a type, a vote count, an account, a block and an id on one
	     line, and an admission also takes a beneficial-owner reference — so
	     half a row forced it to wrap. Opening a new proposal lives in the
	     dialog on its header, since on chain the first vote IS the proposal.
	     Hive-only for the same reason as the stake column. -->
	{#if canStake}
		<GovernanceProposals />
	{/if}

	<!-- 3. Your own consensus position, side by side: the stake form on the
	     left and the witness on/off switch beside it. They belong together —
	     the chain refuses to unstake a consensus bond while the witness is
	     still electable, so disabling the witness is step one of the job the
	     stake form is for, and keeping the two in one eyeline makes that
	     order visible. Below ~820px they stack. -->
	<div class="cols">
		<div class="col">
			{#if canStake}
				<StakeUnstakeTabsModal />
			{:else}
				<Notice
					tone="warn"
					title="Consensus staking needs a Hive account"
					hint="Consensus stake is a Hive-chain operation signed by the staking account
					      itself, so an EVM wallet has no key that can authorise it. Block production
					      below is read-only and works on any wallet."
				>
					<a href="/logout">Log out</a> and sign in with a Hive account to stake.
				</Notice>
			{/if}
		</div>
		<!-- Hive-only like staking, so the whole column goes rather than its
		     contents: an empty grid track would leave half the row blank
		     beside the notice on the left. -->
		{#if canStake}
			<div class="col">
				<WitnessControl />
			</div>
		{/if}
	</div>

	<!-- 4. Block production last: the one view here nobody has to act on —
	     read-only, works on any wallet, and the full width suits its two
	     rows of validators better than half of one. -->
	<CurrentValidators />
</div>

<style lang="scss">
	.page {
		display: grid;
		gap: 1rem;
		min-width: 0;
	}
	/* `auto-fit` + a `min()` floor rather than a media query: the floor is what
	   stops a 390px phone getting two 190px columns, and `min(…, 100%)` is what
	   stops the 380px floor itself overflowing a narrower viewport. */
	.cols {
		display: grid;
		gap: 1rem;
		grid-template-columns: repeat(auto-fit, minmax(min(380px, 100%), 1fr));
		align-items: start;
		min-width: 0;
	}
	/* Grid items default to `min-width: auto`, so one long unbreakable string
	   (a block number, an @account) would otherwise widen the whole column. */
	/* One card per column today, but the gap stays: it is what keeps a column
	   consistent with the page grid's own row rhythm if a second card lands in
	   one of them again. */
	.col {
		display: grid;
		gap: 1rem;
		align-content: start;
		min-width: 0;
	}
</style>
