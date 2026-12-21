<script>
	import { getAuth } from '$lib/auth/store';

	let auth = $derived(getAuth()());
	$effect(() => {
		if (auth.value) {
			auth.value.logout();
		}
	});
</script>

<svelte:head>
	<title>Logout</title>
</svelte:head>

<main>
	<h1>Logout</h1>

	<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- static route; resolve() not exported in this kit version -->
	<p>You have been logged out. <a href="/">Back to OsaSwap</a></p>
</main>

<style>
	main {
		padding: 0.25rem 0.5rem;
		margin: auto;
	}
	h1 {
		margin-top: 0;
	}
</style>
