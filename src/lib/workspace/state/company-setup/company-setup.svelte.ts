import { getContext, onDestroy, onMount, setContext, untrack } from 'svelte';
import { api } from '../../../../convex/_generated/api.js';
import { useReadQuery } from '$lib/data/state/read-query.svelte';
import { useViewer, useViewerSession } from '$lib/workspace/state/viewer-session.svelte';
import { useStartupData } from '$lib/data/startup/data';
import { useAccountContext } from '$lib/auth/state/account-context.svelte';
import type { WorkspaceLive } from '$lib/workspace/state/live.svelte';
import { companySetupProgress } from '../../company-setup/setup-progress';

const key = Symbol('company-setup');

/** Workspace-owned progress is shared by support and the setup prompt on every section. */
export function setCompanySetup(canStart: () => boolean = () => true) {
	const viewer = useViewer();
	const session = useViewerSession();
	const startup = useStartupData();
	const owner = useAccountContext()!;
	let alive = true;
	let retry = $state(0);
	let settled = $state(0);
	let completed = $state.raw<{ current(): boolean }>();
	let attempted: { handle: WorkspaceLive; key: string } | undefined;
	let inFlight: { current(): boolean } | undefined;
	const canRead = () =>
		alive &&
		canStart() &&
		session.workspaceAdmitted &&
		!session.blocked &&
		!session.closing &&
		!session.error &&
		!viewer().company.deletion;
	const hints = useReadQuery(
		api.accounts.accounts.setupHints,
		() => (canRead() ? {} : 'skip'),
		() => session.transportGeneration
	);
	const progress = () => {
		return alive ? companySetupProgress(owner.workspace, startup(), owner) : undefined;
	};
	const available = (handle: WorkspaceLive) =>
		canRead() &&
		owner.workspace === handle &&
		handle.setup.live === hints &&
		handle.identity.generation === session.transportGeneration &&
		handle.capabilities.navigate;
	onMount(() => {
		const refresh = () => {
			const handle = owner.workspace;
			if (!handle || !available(handle)) return;
			retry++;
			if (hints.error) hints.retry();
		};
		window.addEventListener('focus', refresh);
		return () => window.removeEventListener('focus', refresh);
	});
	$effect(() => {
		void settled;
		const handle = owner.workspace;
		const current = hints.currentData;
		const membership = viewer().membership;
		// Observe retirement even when the current read is absent or rejected.
		const finishing = inFlight?.current();
		const complete = completed?.current();
		if (
			!handle ||
			!available(handle) ||
			!current ||
			current.complete ||
			current.nextStep !== null ||
			complete
		) {
			if (!handle || !current || current.nextStep !== null || !available(handle))
				attempted = undefined;
			return;
		}
		const membershipId = membership.id;
		const capturedGeneration = handle.identity.generation;
		const contractId = current.contractId;
		const role = membership.role;
		const attemptKey = JSON.stringify([
			capturedGeneration,
			retry,
			membership.role,
			current.contractId
		]);
		if (finishing || (attempted?.handle === handle && attempted.key === attemptKey)) return;
		let retired = false;
		const attempt = {
			current: () => {
				if (retired) return false;
				const next = hints.currentData;
				const eligible =
					available(handle) &&
					session.transportGeneration === capturedGeneration &&
					viewer().membership.id === membershipId &&
					viewer().membership.role === role &&
					Boolean(
						next && (next.complete || (next.nextStep === null && next.contractId === contractId))
					);
				if (!eligible) retired = true;
				return eligible;
			}
		};
		attempted = { handle, key: attemptKey };
		inFlight = attempt;
		// The mutation rechecks the checklist; its successful result stops duplicate detection.
		untrack(() => {
			void (async () => {
				try {
					if (!attempt.current()) return;
					const work = handle.withActions(({ client }) =>
						client.mutation(api.accounts.accounts.completeSetup, { membershipId })
					);
					if (!work) return;
					const complete = await work;
					if (complete && attempt.current()) completed = attempt;
				} catch {
					// A reconnect or focus retries detection without interrupting the current task.
				} finally {
					if (inFlight === attempt) inFlight = undefined;
					if (alive) settled++;
				}
			})();
		});
	});
	onDestroy(() => {
		alive = false;
	});
	return setContext(key, {
		// Actual live receipt is distinct from startup-assisted progress.
		live: hints,
		get progress() {
			return progress();
		},
		get resolved() {
			return progress() !== undefined || hints.error !== undefined;
		},
		get error() {
			return hints.error !== undefined;
		},
		get retrying() {
			return hints.retrying;
		},
		retry: () => {
			const handle = owner.workspace;
			if (handle && available(handle)) hints.retry();
		},
		get loading() {
			return hints.isLoading && progress() === undefined;
		},
		get complete() {
			return completed?.current() === true || progress()?.complete === true;
		}
	});
}

export const useCompanySetup = () => getContext<ReturnType<typeof setCompanySetup>>(key);
