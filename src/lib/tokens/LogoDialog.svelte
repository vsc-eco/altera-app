<!-- A new logo for a token this account owns. Opens when `token` is set. -->
<script lang="ts" module>
	export type LogoToken = { contractId: string; label: string };
</script>

<script lang="ts">
	import { X } from '@lucide/svelte';
	import { getAuth } from '$lib/auth/store';
	import { signHive } from '$lib/magiTransactions/contractCalls';
	import { enoughHiveRoom } from '$lib/magiTransactions/needs';
	import { explain, type Problem } from '$lib/magiTransactions/problem';
	import ProblemNotice from '$lib/magiTransactions/ProblemNotice.svelte';
	import Button from '$lib/ui/Button.svelte';
	import { knownTokenIcon } from './customTokens';
	import { logoOp } from './logo';
	import LogoField from './LogoField.svelte';
	import { showLogo } from './migratedIcons';

	let { token = $bindable(null), onchange }: { token?: LogoToken | null; onchange?: () => void } =
		$props();

	const auth = $derived(getAuth()());
	let dialog = $state<HTMLDialogElement>();
	let logo = $state('');
	let busy = $state(false);
	let done = $state(false);
	let problem = $state.raw<Problem | null>(null);

	$effect(() => {
		if (!token) return;
		[logo, done, problem] = ['', false, null];
		dialog?.showModal();
	});

	async function save() {
		const [wallet, me, of, picture] = [auth.value?.aioha, auth.value?.username, token, logo];
		if (!wallet || !me || !of || !picture || busy) return;
		[busy, problem] = [true, null];
		try {
			const ops = [logoOp(me, of.contractId, picture)];
			await enoughHiveRoom(me, ops);
			await signHive(wallet, ops, true);
			showLogo(of.contractId, of.label, picture);
			done = true;
			onchange?.();
		} catch (err) {
			problem = explain(err);
		} finally {
			busy = false;
		}
	}
</script>

<dialog
	bind:this={dialog}
	onclick={(e) => e.target === dialog && dialog.close()}
	onclose={() => (token = null)}
>
	{#if token}
		<div class="panel">
			<header>
				<h2>Logo of {token.label}</h2>
				<button type="button" class="close" onclick={() => dialog?.close()} aria-label="Close">
					<X size={18} />
				</button>
			</header>
			<LogoField
				bind:logo
				symbol={token.label}
				now={knownTokenIcon(token.label, token.contractId)}
				disabled={busy || done}
			/>
			{#if problem}<ProblemNotice {problem} onretry={save} inline />{/if}
			{#if done}
				<p>Everybody sees it within a few minutes.</p>
				<Button variant="soft" full onclick={() => dialog?.close()}>Close</Button>
			{:else}
				<Button variant="primary" full loading={busy} disabled={!logo || busy} onclick={save}
					>Save</Button
				>
			{/if}
		</div>
	{/if}
</dialog>

<style>
	dialog {
		width: min(420px, 94vw);
		padding: 0;
		border: 1px solid var(--alt-card-border);
		border-radius: 24px;
		background: var(--alt-bg);
		color: var(--alt-tx);
	}
	dialog::backdrop {
		background: rgba(0, 0, 0, 0.55);
	}
	.panel {
		display: flex;
		flex-direction: column;
		gap: 14px;
		padding: 20px;
		background: var(--alt-card);
		line-height: 1.45;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	h2 {
		margin: 0;
		font-size: 20px;
	}
	p {
		margin: 0;
	}
	.close {
		display: inline-flex;
		padding: 6px;
		border: 0;
		background: none;
		color: var(--alt-mut);
		cursor: pointer;
	}
</style>
