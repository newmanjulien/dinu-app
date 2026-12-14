import {
	getFunctionName,
	type FunctionArgs,
	type FunctionReference,
	type FunctionReturnType
} from 'convex/server';
import { vi } from 'vitest';
import type { SnapshotClient } from '../../src/lib/data/query-once';
import type { TemplateContentSnapshot } from '../../src/lib/playbook/structure';

export function deferred<T>() {
	let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

type Observation = {
	name: string;
	args: {
		id?: string;
		ids?: string[];
		contractId?: string;
		contractIds?: string[];
		bookingId?: string;
		mode?: string;
	};
	update: (value: unknown) => void;
	error: (error: Error) => void;
	released: boolean;
};
export function controlledClient(onSubscribe?: (observation: Observation) => void) {
	const observations: Observation[] = [];
	const cachedValues = new Map<string, unknown>();
	const mutation = vi.fn(() => new Promise<never>(() => {}));
	const subscribe: SnapshotClient['onUpdate'] = <Query extends FunctionReference<'query'>>(
		reference: Query,
		args: FunctionArgs<Query>,
		update: (value: FunctionReturnType<Query>) => void,
		error?: (error: Error) => unknown
	) => {
		const name = getFunctionName(reference);
		const cacheKey = `${name}:${JSON.stringify(args)}`;
		const observation: Observation = {
			name,
			args,
			update: (value) => {
				cachedValues.set(cacheKey, value);
				update(value as FunctionReturnType<Query>);
			},
			error: (failure) => {
				cachedValues.delete(cacheKey);
				error?.(failure);
			},
			released: false
		};
		observations.push(observation);
		onSubscribe?.(observation);
		const release: ReturnType<SnapshotClient['onUpdate']> = () => {
			observation.released = true;
			// Mirror real ConvexClient: synchronous unsubscribe+resubscribe in the same flush still
			// sees the cached value, while detached queries evict asynchronously (like QueryRemoved).
			queueMicrotask(() => {
				if (
					!observations.some(
						(o) => !o.released && `${o.name}:${JSON.stringify(o.args)}` === cacheKey
					)
				)
					cachedValues.delete(cacheKey);
			});
		};
		release.getCurrentValue = () => cachedValues.get(cacheKey) as FunctionReturnType<Query>;
		return release;
	};
	const onUpdate = vi.fn(subscribe);
	const live = (name: string) => observations.filter((o) => o.name === name && !o.released);
	const details = () => live('playbook/items:batchContent');
	const publish = (name: string, value: unknown) => live(name).forEach((o) => o.update(value));
	const answers = new Map<string, TemplateContentSnapshot>();
	const publishDetail = (id: string, value: TemplateContentSnapshot) => {
		if (!details().some((o) => o.args.ids?.includes(id))) return;
		answers.set(id, value);
		for (const observation of details()) {
			const ids = observation.args.ids ?? [];
			if (ids.every((key) => answers.has(key))) {
				observation.update(ids.map((key) => ({ id: key, content: answers.get(key)! })));
				for (const key of ids) answers.delete(key);
			}
		}
	};
	const publishDetails = (values: TemplateContentSnapshot[]) => {
		for (const value of values) {
			if (value.status !== 'present') throw new Error('Specify an item for a batch fixture.');
			publishDetail(value.item.id, value);
		}
	};
	return {
		client: { onUpdate, mutation },
		observations,
		mutation,
		onUpdate,
		live,
		details,
		publish,
		publishDetail,
		publishDetails
	};
}
