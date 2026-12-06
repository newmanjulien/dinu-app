<script lang="ts">
	import { setUiPreferences } from '../../../../src/lib/workspace/state/ui-preferences.svelte';
	import { onDestroy, untrack } from 'svelte';
	import { useConvexClient } from 'convex-svelte';
	import WorkspacePresentation from '../../../../src/lib/workspace/components/WorkspacePresentation.svelte';
	import { setAccountContext } from '../../../../src/lib/auth/state/account-context.svelte';
	import { setWorkspaceLiveServices } from '../../../../src/lib/workspace/state/live.svelte';
	import { setCompanySetup } from '../../../../src/lib/workspace/state/company-setup/company-setup.svelte';
	import WorkspaceShell from '../../../../src/lib/workspace/components/WorkspaceShell.svelte';
	import WorkspacePresentationReporter from '../../../../src/lib/workspace/components/WorkspacePresentationReporter.svelte';
	import TemplateSetup from '../../../../src/lib/templates/components/TemplateSetup.svelte';
	import {
		setViewer,
		setViewerSession
	} from '../../../../src/lib/workspace/state/viewer-session.svelte';
	import { TemplateSource } from '../../../../src/lib/playbook/state/template-source.svelte';
	import {
		TemplateAuthoringSession,
		setTemplateAuthoringSession
	} from '../../../../src/lib/playbook/state/template-authoring-session.svelte';
	import type { CsmState } from './csm-state.svelte';
	let { state }: { state: CsmState } = $props();
	const owner = untrack(() => setAccountContext(state.session));
	$effect(() => {
		owner.account = state.viewer;
	});
	setWorkspaceLiveServices();
	setViewer(() => state.viewer);
	setUiPreferences({
		get data() {
			return state.preferences;
		},
		retain() {
			let released = false;
			return () => {
				if (!released) released = true;
			};
		}
	} as Parameters<typeof setUiPreferences>[0]);
	untrack(() => setViewerSession(state.session));
	setCompanySetup();
	const client = useConvexClient();
	const ids = untrack(() => ({
		membershipId: state.viewer.membership.id,
		companyId: state.viewer.company.id
	}));
	const templateSource = new TemplateSource(client, ids.membershipId);
	const sessions = (['rep', 'buyer'] as const).map((audience) => {
		const session = new TemplateAuthoringSession({
			client,
			membershipId: ids.membershipId,
			companyId: ids.companyId,
			audience,
			templateSource,
			registerEditor: () => () => {}
		});
		setTemplateAuthoringSession(session, audience);
		return session;
	});
	onDestroy(() => {
		for (const session of sessions) session.destroy();
		templateSource.destroy();
	});
</script>

<WorkspacePresentation>
	<WorkspaceShell>
		<WorkspacePresentationReporter outcome={state.outcome} revision={state.revision} />
		{#if state.form}<TemplateSetup getNavigationIntent={() => 0} />{/if}
	</WorkspaceShell>
</WorkspacePresentation>
