<script lang="ts">
	import { getBuyerSession } from '../state/buyer-session.svelte';
	const contract = getBuyerSession().document;
	const download = contract.download;
</script>

{#if download.error}<p
		role="alert"
		class="mx-auto mb-4 max-w-lg px-5 text-center text-sm text-ink-muted"
	>
		{download.error}
		<button
			class="underline"
			disabled={Boolean(download.reason)}
			onclick={() => {
				void download.start();
			}}>Retry</button
		>
	</p>{/if}
