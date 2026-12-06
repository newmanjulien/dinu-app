/** Immediate tasks only. Callbacks are asynchronous, at most once and cancellable.
 * Each transport is exclusively owned and destroyed by one scheduler.
 */
export interface SchedulerTransport {
	post(callback: () => void): () => void;
	destroy(): void;
}

/** Explicit task delivery for controlled callers and browsers without MessageChannel. */
export function createTimerSchedulerTransport(): SchedulerTransport {
	type Task = { timer?: ReturnType<typeof setTimeout>; callback?: () => void };
	const pending = new Set<Task>();
	let destroyed = false;
	return {
		post(callback) {
			if (destroyed) throw new Error('Document scheduler transport released.');
			const task: Task = { callback };
			task.timer = setTimeout(() => {
				if (!pending.delete(task)) return;
				const work = task.callback;
				task.callback = undefined;
				work?.();
			}, 0);
			pending.add(task);
			return () => {
				if (pending.delete(task)) clearTimeout(task.timer);
				task.callback = undefined;
			};
		},
		destroy() {
			destroyed = true;
			for (const task of pending) {
				clearTimeout(task.timer);
				task.callback = undefined;
			}
			pending.clear();
		}
	};
}

/** One lazily opened browser channel; task IDs keep cancelled messages inert. */
export function createBrowserSchedulerTransport(): SchedulerTransport {
	const Channel = typeof window === 'undefined' ? undefined : window.MessageChannel;
	if (typeof Channel !== 'function') return createTimerSchedulerTransport();
	const pending = new Map<number, () => void>();
	let channel: MessageChannel | undefined;
	let nextId = 0;
	let destroyed = false;
	return {
		post(callback) {
			if (destroyed) throw new Error('Document scheduler transport released.');
			if (!channel) {
				channel = new Channel();
				channel.port1.onmessage = (event: MessageEvent<number>) => {
					const work = pending.get(event.data);
					pending.delete(event.data);
					work?.();
				};
			}
			const id = ++nextId;
			pending.set(id, callback);
			channel.port2.postMessage(id);
			return () => {
				pending.delete(id);
			};
		},
		destroy() {
			destroyed = true;
			pending.clear();
			if (channel) {
				channel.port1.onmessage = null;
				channel.port1.close();
				channel.port2.close();
				channel = undefined;
			}
		}
	};
}
