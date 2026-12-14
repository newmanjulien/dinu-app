import { getContext, setContext, untrack } from 'svelte';
import type { ConvexClient } from 'convex/browser';
import type { AccountViewer } from '../../workspace/state/viewer-session.svelte';
import type { AccountLifecycle } from './account-lifecycle.svelte';
import type { StartupIdentity } from '../../data/startup/data';
import type { WorkspaceLive, WorkspaceLiveIdentity } from '../../workspace/state/live.svelte';
import type { SavedStartupRead } from '../../data/startup/saved';
import type { TemplateStartupRead, TemplateStructureReceipt } from '../../data/startup/template';

type SessionAuthority = Pick<
	AccountLifecycle,
	'preparedSessionId' | 'userId' | 'transportGeneration' | 'phase'
>;
type LiveIdentity = StartupIdentity & { generation: number };
type WorkspaceIdentity = {
	profileId: string;
	membershipId: string;
	companyId: string;
};
type StartupWithdrawal =
	| 'identity-changed'
	| 'transport-replaced'
	| 'route-replaced'
	| 'scope-replaced'
	| 'authentication-failed'
	| 'account-load-failed'
	| 'viewer-rejected'
	| 'membership-lost'
	| 'deletion-hold'
	| 'signed-out';

function workspaceIdentity(viewer: AccountViewer | null): WorkspaceIdentity | null {
	return viewer && !viewer.needsInitialization && viewer.membership && viewer.company
		? {
				profileId: viewer.profile.id,
				membershipId: viewer.membership.id,
				companyId: viewer.company.id
			}
		: null;
}

function sameWorkspace(left: WorkspaceIdentity | null, right: WorkspaceIdentity | null) {
	return (
		left === right ||
		Boolean(
			left &&
			right &&
			left.profileId === right.profileId &&
			left.membershipId === right.membershipId &&
			left.companyId === right.companyId
		)
	);
}

/** Application state survives the lazy authenticated driver's startup and transport retries. */
export class AccountContext {
	account = $state.raw<AccountViewer | null>();
	client = $state.raw<ConvexClient>();
	authenticated = $state(false);
	loading = $state(true);
	rejected = $state(false);
	identity = $state<string>();
	initialAttempt = $state.raw<
		| (StartupIdentity & {
				generation: number;
				attached: boolean;
				scope?: WorkspaceIdentity | null;
		  })
		| null
	>(null);
	startupWithdrawal = $state<StartupWithdrawal | null>(null);
	acceptedLive = $state.raw<(LiveIdentity & { scope: WorkspaceIdentity | null }) | null>(null);
	private savedRead = $state.raw<SavedStartupRead & { identity: LiveIdentity }>();
	private preferencesRead = $state.raw<LiveIdentity>();
	private templateRead = $state.raw<TemplateStartupRead & { identity: LiveIdentity }>();
	templateStartupRetired = $state(false);

	retireTemplateStartup() {
		untrack(() => {
			this.templateStartupRetired = true;
		});
	}
	recordTemplateStructureRead(identity: LiveIdentity, structure: TemplateStructureReceipt | null) {
		untrack(() => {
			if (!this.current(identity)) return;
			const previous = this.templateStartupRead();
			const before = previous?.structure;
			if (
				!structure?.ready ||
				(before &&
					(before.templateSourceId !== structure.templateSourceId ||
						before.templateSourceFingerprint !== structure.templateSourceFingerprint ||
						before.authoringGeneration !== structure.authoringGeneration ||
						before.structuralGeneration !== structure.structuralGeneration))
			)
				this.retireTemplateStartup();
			this.templateRead = {
				...previous,
				identity,
				structure: structure
					? {
							ready: structure.ready,
							templateSourceId: structure.templateSourceId,
							templateSourceFingerprint: structure.templateSourceFingerprint,
							authoringGeneration: structure.authoringGeneration,
							structuralGeneration: structure.structuralGeneration
						}
					: null
			};
		});
	}
	recordTemplateSourceRead(identity: LiveIdentity, source: TemplateStartupRead['source']) {
		untrack(() => {
			if (!this.current(identity)) return;
			const previous = this.templateStartupRead();
			if (
				!source ||
				(previous?.source &&
					(previous.source.templateSourceId !== source.templateSourceId ||
						previous.source.templateSourceFingerprint !== source.templateSourceFingerprint))
			)
				this.retireTemplateStartup();
			this.templateRead = {
				...previous,
				identity,
				source: source
					? {
							templateSourceId: source.templateSourceId,
							templateSourceFingerprint: source.templateSourceFingerprint
						}
					: null
			};
		});
	}
	templateStartupRead() {
		const read = this.templateRead;
		return read && this.current(read.identity) ? read : undefined;
	}

	recordSavedStartupRead(
		identity: LiveIdentity,
		contractId: string,
		state: SavedStartupRead['state']
	) {
		untrack(() => {
			if (!this.current(identity)) return;
			const previous = this.savedStartupRead(contractId);
			this.savedRead = {
				identity,
				contractId,
				state:
					state && previous?.state && state.metadataRevision < previous.state.metadataRevision
						? previous.state
						: state
							? {
									templateVersionId: state.templateVersionId,
									stateRevision: state.stateRevision,
									metadataRevision: state.metadataRevision
								}
							: null,
				withdrawn: Boolean(previous?.withdrawn || !state)
			};
		});
	}
	savedStartupRead(contractId: string) {
		const read = this.savedRead;
		return read && read.contractId === contractId && this.current(read.identity) ? read : undefined;
	}
	recordStartupPreferencesRead(identity: LiveIdentity) {
		untrack(() => {
			if (this.current(identity)) this.preferencesRead = identity;
		});
	}
	hasStartupPreferencesRead() {
		return Boolean(this.preferencesRead && this.current(this.preferencesRead));
	}
	private liveWorkspace = $state.raw<WorkspaceLive>();
	private workspaceReads = $state.raw<
		Partial<
			Record<
				'home' | 'setup',
				{
					identity: WorkspaceLiveIdentity;
					outcome: 'accepted' | 'rejected';
				}
			>
		>
	>({});

	constructor(
		private session?: SessionAuthority,
		serverIdentity?: StartupIdentity | null
	) {
		if (serverIdentity && session)
			this.initialAttempt = {
				...serverIdentity,
				generation: session.transportGeneration,
				attached: false
			};
	}

	get transportGeneration() {
		return this.session?.transportGeneration;
	}

	get sessionIdentity(): StartupIdentity | null {
		const session = this.session;
		return session?.preparedSessionId && session.userId
			? { sessionId: session.preparedSessionId, userId: session.userId }
			: null;
	}

	/** The lifecycle has just accepted browser identity; only its first matching attachment survives. */
	attachIdentity(sessionId: string | null, userId: string | null) {
		untrack(() => {
			const initial = this.initialAttempt;
			if (!initial || this.startupWithdrawal || !this.session) return;
			if (initial.sessionId !== sessionId || initial.userId !== userId) {
				this.withdrawStartup('identity-changed');
				return;
			}
			if (!initial.attached && this.session.transportGeneration === initial.generation + 1)
				this.initialAttempt = {
					...initial,
					generation: this.session.transportGeneration,
					attached: true
				};
			else if (this.session.transportGeneration !== initial.generation)
				this.withdrawStartup('transport-replaced');
		});
	}

	withdrawStartup(reason: StartupWithdrawal) {
		untrack(() => {
			// Live-service cleanup and successful recovery cannot revive the original server attempt.
			this.startupWithdrawal ??= reason;
		});
	}

	acceptStartup(identity: StartupIdentity, viewer: AccountViewer | null) {
		return untrack(() => {
			const initial = this.initialAttempt;
			if (
				!initial ||
				this.startupWithdrawal ||
				initial.sessionId !== identity.sessionId ||
				initial.userId !== identity.userId
			)
				return false;
			const scope = workspaceIdentity(viewer);
			this.initialAttempt = { ...initial, scope };
			if (this.acceptedLive && !sameWorkspace(scope, this.acceptedLive.scope))
				this.withdrawStartup('scope-replaced');
			return !this.startupWithdrawal;
		});
	}

	canUseStartup(
		identity: StartupIdentity,
		browserIdentity: { loaded: boolean; sessionId?: string; userId?: string; failed: boolean },
		preview: boolean
	) {
		const initial = this.initialAttempt;
		const session = this.session;
		if (
			!initial ||
			!session ||
			this.startupWithdrawal ||
			browserIdentity.failed ||
			initial.sessionId !== identity.sessionId ||
			initial.userId !== identity.userId ||
			['authentication-error', 'signing-out', 'completing-deletion', 'signed-out'].includes(
				session.phase
			)
		)
			return false;
		const matchingBrowser =
			browserIdentity.sessionId === initial.sessionId && browserIdentity.userId === initial.userId;
		if (browserIdentity.loaded ? !matchingBrowser : !preview) return false;
		if (
			(browserIdentity.sessionId && browserIdentity.sessionId !== initial.sessionId) ||
			(browserIdentity.userId && browserIdentity.userId !== initial.userId)
		)
			return false;
		// Read eligibility synchronously as well as publishing the attachment: effect ordering must
		// not introduce a 0 -> 1 gap while the lifecycle accepts the initial matching session.
		return (
			session.transportGeneration === initial.generation ||
			(!initial.attached &&
				matchingBrowser &&
				session.preparedSessionId === initial.sessionId &&
				session.userId === initial.userId &&
				session.transportGeneration === initial.generation + 1)
		);
	}

	private current(identity: LiveIdentity) {
		const session = this.session;
		return (
			session?.preparedSessionId === identity.sessionId &&
			session.userId === identity.userId &&
			session.transportGeneration === identity.generation
		);
	}

	/** Service presence is separate from permission to act during a retained recovery/hold. */
	get workspace(): WorkspaceLive | undefined {
		const live = this.liveWorkspace;
		if (!live || !this.current(live.identity) || this.rejected) return;
		return sameWorkspace(workspaceIdentity(this.account ?? null), live.identity) ? live : undefined;
	}

	publishWorkspace(live: WorkspaceLive) {
		untrack(() => {
			if (!this.current(live.identity)) return;
			this.liveWorkspace = live;
		});
	}

	releaseWorkspace(live: WorkspaceLive, reason?: StartupWithdrawal) {
		untrack(() => {
			// A late outgoing scope must never remove a replacement scope's services.
			if (this.liveWorkspace !== live) return;
			if (reason) this.withdrawStartup(reason);
			this.liveWorkspace = undefined;
		});
	}

	publishWorkspaceRead(
		live: WorkspaceLive,
		read: 'home' | 'setup',
		outcome: 'accepted' | 'rejected'
	) {
		untrack(() => {
			if (this.workspace !== live) return;
			const previous = this.workspaceReads[read];
			if (
				previous &&
				this.sameWorkspaceRead(previous.identity, live.identity) &&
				previous.outcome === outcome
			)
				return;
			this.workspaceReads = {
				...this.workspaceReads,
				[read]: { identity: live.identity, outcome }
			};
		});
	}

	private sameWorkspaceRead(left: WorkspaceLiveIdentity, right: WorkspaceLiveIdentity) {
		return (
			left.sessionId === right.sessionId &&
			left.userId === right.userId &&
			left.generation === right.generation &&
			sameWorkspace(left, right)
		);
	}

	hasWorkspaceRead(read: 'home' | 'setup', identity: WorkspaceLiveIdentity) {
		const receipt = this.workspaceReads[read];
		return Boolean(receipt && this.sameWorkspaceRead(receipt.identity, identity));
	}

	acceptViewer(identity: LiveIdentity, viewer: AccountViewer | null) {
		untrack(() => {
			if (!this.current(identity)) return;
			const previous = this.account;
			if (
				this.hasLiveViewer(identity.generation) &&
				previous &&
				viewer &&
				(previous.membership?.role !== viewer.membership?.role ||
					previous.membership?.isOwner !== viewer.membership?.isOwner ||
					previous.permissions.manageTemplate !== viewer.permissions.manageTemplate ||
					previous.templateReady !== viewer.templateReady ||
					previous.company?.templateSource?.id !== viewer.company?.templateSource?.id ||
					previous.company?.templateSource?.fingerprint !==
						viewer.company?.templateSource?.fingerprint)
			)
				this.retireTemplateStartup();
			const scope = workspaceIdentity(viewer);
			const accepted = this.acceptedLive;
			if (
				!accepted ||
				accepted.sessionId !== identity.sessionId ||
				accepted.userId !== identity.userId ||
				accepted.generation !== identity.generation ||
				!sameWorkspace(accepted.scope, scope)
			)
				this.acceptedLive = { ...identity, scope };
			if (!scope) this.withdrawStartup('membership-lost');
			else if (viewer?.company?.deletion) this.withdrawStartup('deletion-hold');
			else if (
				this.initialAttempt?.scope !== undefined &&
				!sameWorkspace(this.initialAttempt.scope, scope)
			)
				this.withdrawStartup('scope-replaced');
		});
	}

	rejectViewer(identity: LiveIdentity) {
		untrack(() => {
			if (this.current(identity)) this.withdrawStartup('viewer-rejected');
		});
	}

	hasLiveViewer(generation: number) {
		const accepted = this.acceptedLive;
		return Boolean(accepted && accepted.generation === generation && this.current(accepted));
	}

	startupScopeMatches(viewer: AccountViewer | null) {
		const accepted = this.acceptedLive;
		if (!accepted) return true;
		const scope = workspaceIdentity(viewer);
		return Boolean(scope && accepted.scope && sameWorkspace(scope, accepted.scope));
	}

	/** Clear disposable live services; retain the initial attempt's receipt and terminal outcome. */
	clear() {
		untrack(() => {
			this.liveWorkspace = undefined;
			this.account = undefined;
			this.client = undefined;
			this.authenticated = false;
			this.loading = true;
			this.rejected = false;
			this.identity = undefined;
		});
	}
}
export const ACCOUNT_CONTEXT_KEY = Symbol('account-context');
export const setAccountContext = (session?: SessionAuthority, identity?: StartupIdentity | null) =>
	setContext(ACCOUNT_CONTEXT_KEY, new AccountContext(session, identity));
export const useAccountContext = () => getContext<AccountContext | undefined>(ACCOUNT_CONTEXT_KEY);
