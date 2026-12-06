<script lang="ts">
	import { useAccount } from '../../../../src/lib/workspace/state/viewer-session.svelte';
	import { useAccountContext } from '../../../../src/lib/auth/state/account-context.svelte';
	import { useReadQuery } from '../../../../src/lib/data/state/read-query.svelte';
	import { api } from '../../../../src/convex/_generated/api';
	const account = useAccount();
	const auth = useAccountContext()!;
	const region = useReadQuery(api.accounts.accounts.setupHints, () =>
		auth.authenticated ? {} : 'skip'
	);
</script>

<main data-private-content>
	<p>{account()?.profile.email}</p>
	<input aria-label="Private draft" />
	{#if region.error}<p role="alert">
			Read failed <button onclick={() => region.retry()}>Retry region</button>
		</p>
	{:else if region.isLoading}<p role="status">Loading suggestions</p>
	{:else}<p>Suggestions ready</p>{/if}
</main>
