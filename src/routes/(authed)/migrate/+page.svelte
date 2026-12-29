<script lang="ts">
	import MigratePage from '$lib/migrate/MigratePage.svelte';

	/** Back and Forward between the list and a token: the page starts again at its address. */
	let turns = $state(0);
</script>

<svelte:head>
	<title>Migrate from Hive Engine to Magi</title>
</svelte:head>

<svelte:window onpopstate={() => location.pathname === '/migrate' && turns++} />

{#key turns}
	<MigratePage />
{/key}
