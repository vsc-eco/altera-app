<script lang="ts">
	import SendSwap from '$lib/sendswap/SendSwap.svelte';
	import LandingSections from '$lib/landing/LandingSections.svelte';
	import { SITE_URL, STRUCTURED_DATA } from '$lib/seo';
	import { getAuth } from '$lib/auth/store';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';

	/**
	 * The redesign gives Pools its own page, so the swap screen is one task and
	 * one card. The old tabbed links (`/swap?tab=pools`, `?tab=custom-pools`)
	 * are still in the sidebar and in the wild, so they are forwarded rather
	 * than broken.
	 */
	/** The pitch below the card is for people who have not connected yet.
	 *  Once you have an account it is just a long scroll past your own app. */
	const connected = $derived(!!getAuth()().value);

	/**
	 * JSON-LD for search engines. It used to sit on `/login`, which rendered a
	 * second copy of the landing page purely so a crawler had something to
	 * read; that page is gone, and this is the URL its canonical tag named
	 * anyway. `<` is escaped so the payload can never close the script tag
	 * early, and the closing tag is split so it does not end this block.
	 */
	const structuredData =
		'<script type="application/ld+json">' +
		JSON.stringify(STRUCTURED_DATA).replace(/</g, '\\u003c') +
		'</' +
		'script>';

	$effect(() => {
		const tab = page.url.searchParams.get('tab');
		if (tab === 'pools') {
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- static route; resolve() not exported in this kit version
			goto('/pools', { replaceState: true });
		} else if (tab === 'custom-pools') {
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- static route; resolve() not exported in this kit version
			goto('/pools?kind=custom', { replaceState: true });
		}
	});
</script>

<svelte:head>
	<title>Swap</title>
	<!-- The same build answers on several hostnames; this consolidates them
	     onto one, and `/login` onto this page with them. -->
	<link rel="canonical" href="{SITE_URL}/" />
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- a constant built above, with `<` escaped -->
	{@html structuredData}
</svelte:head>

<div class="swap-screen">
	<a class="eyebrow" href="https://magiprotocol.com" target="_blank" rel="noopener noreferrer">
		<span class="dot" aria-hidden="true"></span>
		POWERED BY MAGI NETWORK
	</a>

	<h1>Swap native assets</h1>

	<SendSwap txType="swap" />

	<div class="tags">
		<span>No Fee Transfers</span>
		<span>Non-Custodial</span>
		<span>Any Wallet</span>
	</div>
</div>

{#if !connected}
	<!-- Full-bleed: the shell caps a task page's children at 760px, and these
	     sections were drawn for the whole width. The negative inline margin
	     walks back out of that column. -->
	<div class="landing-below" data-fullbleed>
		<LandingSections />
	</div>
{/if}

<style lang="scss">
	.landing-below {
		/* Width comes from the shell: `data-fullbleed` on the element above
		   opts it out of the task column and cancels `main`'s padding. */
		margin-top: 40px;
		/* The marquee inside is wider than the viewport by design; clip it here
		   so it cannot add a horizontal scrollbar to the whole page. */
		overflow-x: clip;
	}

	.swap-screen {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0;
	}

	/* The card is the task surface and stays at the spec's 470px, while the
	   heading above it uses the full column. */
	.swap-screen :global(.send-internal-wrapper) {
		width: 100%;
		max-width: 470px;
	}

	/* The Review button, as the owner's swap redesign (17.12) draws it: the
	   card's full width, tall, the accent gradient with a top highlight;
	   greyed while the card is incomplete. It stays the machine's own button
	   (NavButtons), so Review and its checks are untouched. */
	.swap-screen :global(#send-footer.bar-fixed) {
		padding: 12px 0 0;
	}
	.swap-screen :global(#send-footer .button-wrapper) {
		width: 100%;
		max-width: 100%;
	}
	.swap-screen :global(#send-footer .button-wrapper button) {
		height: 60px;
		width: 100%;
		border-radius: 24px;
		font-size: 19px;
		font-weight: 700;
		box-shadow:
			0 1px 0 rgba(255, 255, 255, 0.35) inset,
			0 8px 24px -8px rgba(111, 106, 248, 0.5);
	}
	.swap-screen :global(#send-footer .button-wrapper button:disabled) {
		/* PillButton shrinks a disabled button to 98%, which left the greyed
		   Review 5px short of the card's and the tags' edges on each side. */
		transform: none;
		box-shadow: none;
		background: var(--alt-dis-bg, rgba(255, 255, 255, 0.06));
		color: var(--alt-dis-tx, #9a9ab8);
	}

	.eyebrow {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 6px 14px;
		border-radius: 999px;
		border: 1px solid var(--alt-card-border);
		background: var(--alt-chip);
		color: var(--alt-tx-2);
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-decoration: none;
		white-space: nowrap;
	}
	.eyebrow:hover {
		color: var(--alt-tx);
	}
	.dot {
		width: 6px;
		height: 6px;
		border-radius: 999px;
		background: var(--alt-green);
		box-shadow: 0 0 8px var(--alt-green);
	}

	h1 {
		margin: 18px 0 28px;
		text-align: center;
		font-size: clamp(34px, 5.4vw, 56px);
		font-weight: 700;
		line-height: 1.06;
		letter-spacing: -0.025em;
		text-wrap: balance;
		color: var(--alt-tx);
	}

	/* The row runs the Review button's full width, so its outer edges line up
	   with the button's (owner 18.12); each tag stretches to share the room. */
	.tags {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		justify-content: center;
		margin-top: 18px;
		width: 100%;
		max-width: 470px;
	}
	.tags span {
		flex: 1 1 auto;
		text-align: center;
		white-space: nowrap;
		padding: 6px 14px;
		border-radius: 999px;
		border: 1px solid var(--alt-card-border);
		color: var(--alt-tx-2);
		font-size: 12px;
		font-weight: 600;
	}
</style>
