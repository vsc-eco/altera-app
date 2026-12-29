<!--
	What went wrong and the one button that gets on with it.

	`onretry` runs the step again. It is also called when a fix has arrived, so that one
	click is enough: put HBD on Magi, wait, go on. With `inline` the step's own button is
	right below, and a problem that needs nothing but another try shows no second one.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { openConnect } from '$lib/auth/connectModal';
	import { getAuth } from '$lib/auth/store';
	import { switchUserPanelOpen } from '$lib/auth/switchUserStore';
	import Button from '$lib/ui/Button.svelte';
	import Notice from '$lib/ui/Notice.svelte';
	import Spinner from '$lib/ui/Spinner.svelte';
	import { getHbdAssetName, getHiveAssetName } from '../../client';
	import { canMend, mend, onItsWay, underWay } from './mend';
	import { explain, HELP, type Problem } from './problem';

	let {
		problem,
		onretry,
		inline = false,
		tone = 'error',
		busy = $bindable(false)
	}: {
		problem: Problem;
		onretry?: () => unknown;
		inline?: boolean;
		tone?: 'error' | 'warn';
		/** True while a fix is signed or on its way: nothing else should be signed then. */
		busy?: boolean;
	} = $props();

	const auth = $derived(getAuth()());
	const me = $derived(auth.value?.aioha ? auth.value.username : undefined);

	/** Of the fix itself, which can fail as well. */
	let next = $state.raw<Problem | null>(null);
	let waiting = $state('');
	let running = $state(false);
	/** The last click. An older one that ends late leaves the newer one's words alone. */
	let turn = 0;
	const shown = $derived(next ?? problem);
	const fix = $derived(shown.fix);
	const hbd = getHbdAssetName();

	/** Nothing goes on, and no wallet opens, once the person has left. */
	const gone = new AbortController();
	onDestroy(() => {
		gone.abort();
		if (running) busy = false;
	});

	let last: Problem | undefined;
	$effect(() => {
		if (problem === last) return;
		[last, next] = [problem, null];
		// Signed before the page was loaded again: go on waiting, not asking.
		const f = problem.fix;
		if (canMend(f) && me && !busy && underWay(`hive:${me}`, f)) void click();
	});

	const label = $derived.by(() => {
		if (!fix) return '';
		switch (fix.kind) {
			case 'again':
				return onretry && (next || !inline) ? 'Try again' : '';
			case 'topUp':
				return `Put ${fix.hbd} ${hbd} on Magi and go on`;
			case 'toHive':
				return `Bring ${fix.hbd.toFixed(3)} ${hbd} to Hive and go on`;
			case 'powerUp':
				return `Power up ${fix.hive} ${getHiveAssetName()} and go on`;
			case 'reload':
				return 'Load the page again';
			case 'connect':
				return auth.value ? 'Switch account' : 'Connect';
			case 'open':
				return fix.label;
		}
	});

	async function click() {
		if (!fix || busy) return;
		if (fix.kind === 'connect') return connect();
		if (fix.kind === 'reload') return location.reload();
		const who = me;
		const mine = ++turn;
		busy = running = true;
		try {
			if (canMend(fix) && auth.value?.aioha && me) {
				const text = onItsWay[fix.kind];
				await mend(auth.value.aioha, me, fix, () => (waiting = text), { signal: gone.signal });
			}
			if (gone.signal.aborted || who !== me) return;
			next = null;
			// The page still has to look. Until then the old shortage is not shown again.
			[busy, running, waiting] = [false, false, waiting && 'It has arrived. Going on.'];
			await onretry?.();
		} catch (err) {
			if (mine === turn) next = explain(err);
		} finally {
			if (mine === turn) {
				if (running) busy = false;
				[running, waiting] = [false, ''];
			}
		}
	}

	/** What we need to look into it, ready to paste. */
	const copyReport = () =>
		void navigator.clipboard
			?.writeText(`${shown.title} ${shown.report}\n${location.href}\n@${me ?? auth.value?.did}`)
			.catch(() => {});

	async function connect() {
		if (auth.value?.provider === 'aioha') return switchUserPanelOpen.set(true);
		const here = location.pathname + location.search;
		await auth.value?.logout();
		// Signing out goes to the front page. The person is not done here.
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the page they are on
		await goto(here);
		openConnect();
	}
</script>

{#snippet button()}
	{#if waiting}
		<Spinner />
	{:else if fix?.kind === 'open'}
		<Button variant="soft" href={fix.href} target="_blank" rel="noopener">{label}</Button>
	{:else if label}
		<Button
			variant={canMend(fix) ? 'primary' : 'soft'}
			loading={running}
			disabled={busy}
			onclick={click}>{label}</Button
		>
	{/if}
	{#if shown.report && !waiting}
		<Button variant="ghost" href={HELP.href} target="_blank" rel="noopener" onclick={copyReport}
			>Copy this and write to us</Button
		>
	{/if}
{/snippet}

<Notice
	tone={waiting ? 'info' : shown.why || canMend(fix) || fix?.kind === 'open' ? 'warn' : tone}
	title={waiting || shown.title}
	hint={waiting ? undefined : shown.why || undefined}
	stack
	actions={waiting || label || shown.report ? button : undefined}
>
	{#if waiting}
		Leave this page open and it goes on by itself. If you close it, nothing is lost.
	{:else}
		{shown.message}
	{/if}
</Notice>
