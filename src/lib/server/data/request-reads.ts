import { ReadAttempt, waitForRead } from '$lib/data/attempt';
import { ConvexHttpClient } from 'convex/browser';

type Credential = () => Promise<string | null | undefined>;

/** One absolute request deadline; each dependent operation owns its cancellation and cleanup. */
export class ServerReadOwner {
	private readonly deadline: number;

	constructor(
		private readonly convexUrl: string | undefined,
		private readonly requestSignal?: AbortSignal,
		timeoutMs = 5_000
	) {
		this.deadline = Date.now() + timeoutMs;
	}

	private assertCurrent(signal: AbortSignal) {
		if (signal.aborted) throw signal.reason;
		if (Date.now() >= this.deadline) throw new Error('The request timed out.');
	}

	/** Required work retains its error so the caller can distinguish denial from failure. */
	async read<T>(work: (signal: AbortSignal) => Promise<T>, extraSignal?: AbortSignal): Promise<T> {
		const attempt = new ReadAttempt(
			Math.max(0, this.deadline - Date.now()),
			this.requestSignal,
			extraSignal
		);
		try {
			this.assertCurrent(attempt.signal);
			const result = await waitForRead(work(attempt.signal), attempt.signal);
			this.assertCurrent(attempt.signal);
			return result;
		} finally {
			attempt.complete();
		}
	}

	private async withClient<T>(
		signal: AbortSignal,
		read: (client: ConvexHttpClient) => Promise<T>,
		credential?: Credential
	): Promise<T> {
		if (!this.convexUrl) throw new Error('Convex is unavailable.');
		const token = credential ? await credential() : undefined;
		this.assertCurrent(signal);
		if (token === null || token === '') throw new Error('Account token is unavailable.');
		const client = new ConvexHttpClient(this.convexUrl, {
			logger: false,
			fetch: (input, init) => {
				this.assertCurrent(signal);
				return globalThis.fetch(input, { ...init, signal, cache: 'no-store' });
			}
		});
		if (token) client.setAuth(token);
		return read(client);
	}

	query<T>(
		read: (client: ConvexHttpClient) => Promise<T>,
		credential?: Credential,
		extraSignal?: AbortSignal
	): Promise<T> {
		return this.read((signal) => this.withClient(signal, read, credential), extraSignal);
	}

	mutation<T>(
		write: (client: ConvexHttpClient) => Promise<T>,
		credential?: Credential,
		extraSignal?: AbortSignal
	): Promise<T> {
		return this.read((signal) => this.withClient(signal, write, credential), extraSignal);
	}

	action<T>(
		run: (client: ConvexHttpClient) => Promise<T>,
		credential?: Credential,
		extraSignal?: AbortSignal
	): Promise<T> {
		return this.read((signal) => this.withClient(signal, run, credential), extraSignal);
	}

	/** Optional assistance is handled immediately, including dependencies that ignore abort. */
	stream<T>(
		read: (client: ConvexHttpClient) => Promise<T>,
		credential?: Credential,
		extraSignal?: AbortSignal
	) {
		return this.query(read, credential, extraSignal).catch(() => null);
	}
}
