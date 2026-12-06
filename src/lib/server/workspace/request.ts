import { env } from '$env/dynamic/public';
import type { StartupIdentity } from '$lib/data/startup/data';
import type { RequestEvent } from '@sveltejs/kit';
import type { ConvexHttpClient } from 'convex/browser';
import { ServerReadOwner } from '../data/request-reads';

/** Request locals retain one verified identity and one token acquisition, never credentials in data. */
export class WorkspaceRequest {
	private token?: Promise<string | null>;

	constructor(
		readonly identity: Readonly<StartupIdentity>,
		private readonly reads: ServerReadOwner,
		private readonly acquireToken: () => Promise<string | null>
	) {}

	private credential = () => {
		if (!this.token) {
			try {
				this.token = this.acquireToken();
			} catch (error) {
				this.token = Promise.reject(error);
			}
		}
		return this.token;
	};

	query<T>(read: (client: ConvexHttpClient) => Promise<T>, extraSignal?: AbortSignal) {
		return this.reads.query(read, this.credential, extraSignal);
	}

	stream<T extends object>(
		read: (client: ConvexHttpClient) => Promise<T>,
		extraSignal?: AbortSignal
	) {
		return this.query(read, extraSignal)
			.then((data) => ({ ...data, ...this.identity }))
			.catch(() => null);
	}

	optional<T>(read: (client: ConvexHttpClient) => Promise<T>, extraSignal?: AbortSignal) {
		return this.query(read, extraSignal).catch(() => null);
	}
}

export function workspaceRequest({ locals, request }: Pick<RequestEvent, 'locals' | 'request'>) {
	if (locals.workspaceRequest !== undefined) return locals.workspaceRequest;
	const auth = locals.auth?.();
	if (!auth || !('userId' in auth) || !auth.userId || !('sessionId' in auth) || !auth.sessionId)
		return (locals.workspaceRequest = null);
	return (locals.workspaceRequest = new WorkspaceRequest(
		Object.freeze({ userId: auth.userId, sessionId: auth.sessionId }),
		new ServerReadOwner(env.PUBLIC_CONVEX_URL, request.signal),
		() => auth.getToken()
	));
}
