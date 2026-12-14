<script lang="ts">
	import { untrack } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import { DiscussionStore } from '$lib/discussions/state/discussion-store.svelte';
	import { getBuyerSession } from '../state/buyer-session.svelte';
	import type { BuyerDocumentContent } from '../state/document-store.svelte';

	let {
		content,
		token,
		active,
		prepare,
		onSession
	}: {
		content: BuyerDocumentContent;
		token: string;
		active: boolean;
		prepare: boolean;
		onSession: (session: DiscussionStore | undefined) => void;
	} = $props();
	const publicClient = useConvexClient();
	const buyerSession = getBuyerSession();
	const publicContract = buyerSession.document;
	const seller = buyerSession.seller;
	const contentRevision = $derived(content.contentRevision);
	let session = $state.raw<DiscussionStore>();
	$effect(() => {
		void content.templateVersionId;
		const current = untrack(
			() =>
				new DiscussionStore(publicClient, { kind: 'buyer', token }, () => contentRevision, {
					policy: () => seller?.discussionPolicy ?? { readOnly: false, generation: 0 },
					buyerName: () => publicContract.buyerName,
					sessionToken: (signal) => seller?.sessionToken(signal) ?? Promise.resolve(null)
				})
		);
		session = current;
		onSession(current);
		return () => {
			current.destroy();
			if (session === current) {
				session = undefined;
				onSession(undefined);
			}
		};
	});
	$effect(() => {
		const current = session;
		const enabled = active && prepare;
		untrack(() => current?.setActive(enabled));
	});
</script>
