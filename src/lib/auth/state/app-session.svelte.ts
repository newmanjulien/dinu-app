import { getContext, setContext } from 'svelte';
import type { StartupIdentity } from '$lib/data/startup/data';
import { purgePersistentCaches, retirePersistentCaches } from '$lib/data/persistent-cache-registry';
import { DraftStore } from '$lib/contracts/state/draft-store.svelte';
import { clearLayoutHintCookie } from '$lib/workspace/layout-hint-cookie';
import type {
	MembershipRetirement,
	SessionResources,
	ViewerSession
} from '$lib/workspace/state/viewer-session.svelte';
import { AccountContext } from './account-context.svelte';
import { AccountLifecycle } from './account-lifecycle.svelte';

export type AppSessionOptions = {
	initialIdentity: StartupIdentity | null;
	signOut: () => Promise<void>;
	signOutDeleted: () => Promise<void>;
	login: (recover: boolean) => Promise<void>;
	isCurrentAccount: (sessionId: string, userId: string) => boolean;
};

/**
 * Single root application session owner for `(app)/+layout.svelte`:
 * coordinates Clerk identity, AccountLifecycle, AccountContext (initialSeed holder),
 * session resource retirement, draft cleanup, and layout hint cookie clearing.
 */
export class AppSession {
	readonly lifecycle: AccountLifecycle;
	readonly account: AccountContext;
	readonly viewerSession: ViewerSession;
	private readonly resources = new Set<SessionResources>();
	private alive = true;

	constructor(private readonly options: AppSessionOptions) {
		this.lifecycle = new AccountLifecycle({
			signOut: options.signOut,
			signOutDeleted: options.signOutDeleted,
			cancelReads: () => this.resources.forEach((resource) => resource.cancelReads()),
			clear: (departingUserId) => {
				this.account.withdrawStartup(
					this.lifecycle.phase === 'signed-out' ? 'signed-out' : 'identity-changed'
				);
				this.account.clear();
				if (departingUserId) DraftStore.clearUserDrafts(departingUserId);
				this.resources.forEach((resource) => {
					resource.endSession?.();
					resource.clear();
				});
				retirePersistentCaches();
			},
			login: options.login
		});
		this.account = new AccountContext(this.lifecycle, options.initialIdentity);
		const lifecycle = this.lifecycle;
		const account = this.account;
		this.viewerSession = {
			get closing() {
				return lifecycle.closing;
			},
			get preparedSessionId() {
				return lifecycle.preparedSessionId;
			},
			get userId() {
				return lifecycle.userId;
			},
			get phase() {
				return lifecycle.phase;
			},
			get error() {
				return lifecycle.error;
			},
			get authenticationError() {
				return lifecycle.authenticationError;
			},
			get delayed() {
				return lifecycle.delayed;
			},
			get blocked() {
				return lifecycle.blocked;
			},
			get workspaceAdmitted() {
				return lifecycle.workspaceAdmitted;
			},
			get transportGeneration() {
				return lifecycle.transportGeneration;
			},
			registerEditor: (editor) => lifecycle.registerEditor(editor),
			registerResources: (resource) => this.registerResources(resource),
			clearCaches: () => this.resources.forEach((resource) => resource.clearCaches?.()),
			reportAuth: (loading, authenticated) => {
				if (!loading && !authenticated) account.withdrawStartup('authentication-failed');
				lifecycle.reportAuth(loading, authenticated);
			},
			reportAccount: (ready, error) => {
				if (error) account.withdrawStartup('authentication-failed');
				lifecycle.reportAccount(ready, error);
			},
			retryAuth: () => {
				account.withdrawStartup('transport-replaced');
				lifecycle.retryAuth();
			},
			cancelSignOut: () => lifecycle.cancelSignOut(),
			discardAndSignOut: () => lifecycle.discardAndSignOut(),
			dismissError: () => lifecycle.dismissError(),
			returnToLogin: () => lifecycle.returnToLogin(),
			signOut: () => lifecycle.signOut(),
			captureMembershipRetirement: (owner) => this.captureMembershipRetirement(owner),
			exitCompany: (membershipId, action, discard) => {
				const userId = lifecycle.userId;
				const sessionId = lifecycle.preparedSessionId;
				const retire = userId
					? this.captureMembershipRetirement({
							userId,
							membershipId,
							sessionId: sessionId ?? undefined
						})
					: undefined;
				return lifecycle.exitCompany(async () => {
					await action();
					retire?.();
				}, discard);
			},
			completeAccountDeletion: ({ sessionId, userId }) => {
				DraftStore.clearUserDrafts(userId);
				clearLayoutHintCookie();
				this.resources.forEach((resource) => resource.forgetAccount?.(userId));
				purgePersistentCaches((entry) => entry.userId === userId);
				if (!this.alive || !this.options.isCurrentAccount(sessionId, userId))
					return Promise.resolve();
				account.withdrawStartup('deletion-hold');
				return lifecycle.completeAccountDeletion();
			}
		};
		this.registerResources({
			cancelReads: () => {},
			clear: () => this.account.clear()
		});
	}

	registerResources(resource: SessionResources) {
		this.resources.add(resource);
	}

	captureMembershipRetirement(owner: MembershipRetirement) {
		const clearDrafts = DraftStore.captureUserCleanup(owner.userId);
		const cleanups = [...this.resources].map((resource) =>
			resource.captureMembershipRetirement?.(owner)
		);
		return () => {
			if (
				this.account.initialAttempt &&
				this.account.initialAttempt.userId === owner.userId &&
				(!owner.sessionId || this.account.initialAttempt.sessionId === owner.sessionId)
			)
				this.account.withdrawStartup('membership-lost');
			clearDrafts();
			cleanups.forEach((cleanup) => cleanup?.());
			purgePersistentCaches(
				(entry) => entry.userId === owner.userId && entry.membershipId === owner.membershipId
			);
		};
	}

	start() {
		return this.lifecycle.start();
	}

	destroy() {
		this.alive = false;
		this.lifecycle.destroy();
		this.account.clear();
		this.resources.forEach((resource) => resource.clear());
	}
}

const key = Symbol('app-session');
export const setAppSession = (session: AppSession) => setContext(key, session);
export const useAppSession = () => getContext<AppSession | undefined>(key);
