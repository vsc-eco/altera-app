<script>
	import '@styles/reset.css';
	import '@styles/colors.scss';
	import '@styles/base.scss';
	import '@styles/redesign.scss';
	import '$lib/osa/osaswap-accents.css';
	import '@fontsource-variable/noto-sans-mono';
	import '@fontsource-variable/dm-sans';
	import AuthInjector from '$lib/auth/AuthInjector.svelte';
	import ConnectModal from '$lib/auth/ConnectModal.svelte';
	import { onMount } from 'svelte';
	/**
	 * Side-effect import: `$lib/theme` applies the stored appearance to the
	 * `html` element as soon as it loads. It is imported HERE, not only where
	 * a control reads it, because the pages still on the sidebar shell have no
	 * `AltShell` to pull it in and would otherwise ignore the setting.
	 */
	import '$lib/theme';
	import { cleanOldLocalStorage } from '$lib/cleanup';
	import { refreshAllNodes } from '$lib/nodeSelection/select';
	import { showConsoleSecurityWarning } from '$lib/consoleWarning';

	let { children } = $props();
	let allowFocusVisible = false;
	onMount(() => {
		showConsoleSecurityWarning();
		cleanOldLocalStorage();
		refreshAllNodes();
		// window.addEventListener(
		// 	'keydown',
		// 	(e) => {
		// 		if (e.key === 'Tab') {
		// 			allowFocusVisible = true;
		// 			document.body.classList.add('allow-focus-visible');
		// 		}
		// 		if (e.key === 'Escape') {
		// 			allowFocusVisible = false;
		// 			document.body.classList.remove('allow-focus-visible');
		// 			// @ts-ignore
		// 			document.activeElement?.blur?.();
		// 		}
		// 	},
		// 	true
		// );
		// window.addEventListener(
		// 	'pointerdown',
		// 	() => {
		// 		allowFocusVisible = false;
		// 		document.body.classList.remove('allow-focus-visible');
		// 	},
		// 	true
		// );
	});
</script>

<AuthInjector>
	{@render children()}
	<!-- One dialog for the whole app: the landing page, the shell's Connect
	     pill and the swap CTA all open this same one. -->
	<ConnectModal />
</AuthInjector>
