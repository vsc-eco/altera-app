<!--
	The wallet's Receive tab: how somebody else pays you.

	The mirror of Transfer, and deliberately not a deposit screen. What it
	hands out is the Magi account itself — the thing another OsaSwap user types
	into their recipient field — while Deposit issues a one-off address on
	Bitcoin or Hive L1 for bringing outside funds in. Saying which is which is
	most of this page's job, because "Receive" reads like "deposit address" and
	BTC sent to a Hive username is gone.

	The QR holds an `https://` link to this app's own transfer page rather than
	the address on its own: OsaSwap has no camera, so a code only it could read
	would be a code nothing can read. A phone camera opens the link, the
	transfer flow fills the recipient in from `?to=`, and the payer confirms
	the amount themselves — see `receiveLink.ts`.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { getAuth } from '$lib/auth/store';
	import { Card, Notice, PageHeader } from '$lib/ui';
	import Clipboard from '$lib/zag/Clipboard.svelte';
	import Qr from '$lib/zag/QR.svelte';
	import { RECEIVE_KIND_LABEL, receiveLink, receiveTarget } from '$lib/sendswap/utils/receiveLink';

	const auth = $derived(getAuth()());
	const target = $derived(receiveTarget(auth));
	/** Absolute, from the origin actually being browsed, so the dev site's QR
	 *  opens the dev site and a self-hosted one opens itself. */
	const link = $derived(target ? receiveLink(page.url.origin, target.address) : undefined);
</script>

<svelte:head>
	<title>Wallet · Receive</title>
</svelte:head>

<div class="receive">
	<PageHeader
		titleAs="h2"
		spacing="page"
		title="Receive"
		subtitle="Your address on Magi, for someone else to pay."
		hint="Anything another Magi account sends you arrives here in the next block. This is not a deposit address: to bring funds in from Bitcoin or from Hive itself, use the Deposit tab, which issues an address for that chain."
	/>

	{#if target && link}
		<Card>
			<div class="qr-area">
				<div class="qr">
					<Qr data={link} />
				</div>
				<p class="qr-hint">
					Scan with a phone camera. It opens OsaSwap with you already filled in as the recipient -
					the payer chooses the asset and the amount.
				</p>
			</div>

			<div class="fields">
				<Clipboard
					value={target.address}
					label={RECEIVE_KIND_LABEL[target.kind]}
					disabled={false}
				/>
				<Clipboard value={link} label="Payment link" disabled={false} />
			</div>

			<!-- The one thing that can go badly wrong here, so it is on the
			     screen rather than behind the header's (?). -->
			<Notice
				tone="info"
				title="Magi only"
				hint="A transfer between Magi accounts is what this page is for, and it settles in the next block. Bringing funds in from another chain is a deposit: the Deposit tab issues a Bitcoin address, or shows the Hive transfer to make, for whichever asset you are moving in. Sending BTC straight to a Hive username loses it."
			>
				Sending from an exchange or another chain? Use Deposit instead.
			</Notice>
		</Card>
	{:else if auth.status === 'authenticated'}
		<!-- Authenticated with a login shape `receiveTarget` does not know. An
		     address under "pay me here" has to be right or not be there. -->
		<p class="muted">OsaSwap cannot show a receive address for this account yet.</p>
	{:else}
		<p class="muted">Connecting…</p>
	{/if}
</div>

<style lang="scss">
	/* A task, not a list: it centres at its own width inside the wallet's
	   wide chrome, like the Transfer form beside it. */
	.receive {
		box-sizing: border-box;
		width: 100%;
		max-width: 34rem;
		margin: 0 auto;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.qr-area {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
	}
	/* The code's own frame is `width: var(--qrcode-width)`, which is however
	   many modules the payload needs — so the cap lives here, where the page
	   knows how much room it wants to give it. */
	.qr {
		width: 100%;
		max-width: 220px;
	}
	.qr-hint {
		/* Narrower than the card: a centred line that runs the full width
		   reads as a paragraph rather than as a caption for the code. */
		margin: 0 auto;
		max-width: 40ch;
		text-align: center;
		font-size: 0.85rem;
		line-height: 1.45;
		color: var(--dash-text-secondary);
	}
	.fields {
		display: flex;
		flex-direction: column;
		gap: 12px;
		margin: 16px 0;
	}
	.muted {
		color: var(--dash-text-secondary);
	}
</style>
