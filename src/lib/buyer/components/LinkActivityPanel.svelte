<script lang="ts">
	import type { FunctionReturnType } from 'convex/server';
	import { createReadQuery } from '$lib/data/state/read-query.svelte';
	import type { ConvexClient } from 'convex/browser';
	import type { SnapshotClient } from '$lib/data/query-once';
	import { untrack } from 'svelte';
	import FloatingSurface from '$lib/ui/FloatingSurface.svelte';
	import { api } from '../../../convex/_generated/api';
	import type { BuyerActivityPanelProps } from '../card-actions';
	let {
		id,
		client,
		withClient,
		generation,
		trigger,
		panelId,
		authority,
		onClose
	}: BuyerActivityPanelProps & {
		client: ConvexClient;
		withClient: <T>(operation: (client: ConvexClient) => T) => T | undefined;
		generation: () => number;
	} = $props();
	const subscribe: SnapshotClient['onUpdate'] = (query, args, accept, fail) => {
		if (!authority.current()) return () => {};
		let active = true;
		const subscription = withClient((client) =>
			client.onUpdate(
				query,
				args,
				(value) => {
					if (active && authority.current()) accept(value);
				},
				(error) => {
					if (active && authority.current()) fail?.(error);
				}
			)
		);
		if (!subscription) return () => {};
		const release: ReturnType<SnapshotClient['onUpdate']> = () => {
			active = false;
			subscription();
		};
		release.getCurrentValue = () =>
			active && authority.current() ? subscription.getCurrentValue() : undefined;
		return release;
	};
	// Preserve the underlying retry/eviction client while fencing delivery before effect cleanup.
	const scopedClient = new Proxy(
		untrack(() => client),
		{
			get(target, property) {
				if (property === 'onUpdate') return subscribe;
				const value = Reflect.get(target, property, target);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		}
	);
	const activity = createReadQuery(
		scopedClient,
		api.buyer.activity.recent,
		() => (authority.current() ? { id } : 'skip'),
		() => generation()
	);
	const rows = $derived(activity.data?.filter((row) => row.expiresAt > now));
	const error = $derived(activity.error);
	let now = $state(Date.now());
	let list = $state<HTMLUListElement>();
	let listHeight = $state<number>();

	$effect(() => {
		rows;
		if (!authority.current() || !list) {
			listHeight = undefined;
			return;
		}
		const element = list;
		const visibleRows = Array.from(element.children).slice(0, 5);
		const measure = () => {
			listHeight = visibleRows.reduce(
				(height, row) => height + row.getBoundingClientRect().height,
				0
			);
		};
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		for (const row of visibleRows) observer.observe(row);
		measure();
		return () => observer.disconnect();
	});

	$effect(() => {
		if (!authority.current()) return;
		now = Date.now();
		const clock = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(clock);
	});

	function relativeTime(at: number) {
		const seconds = Math.max(0, Math.floor((now - at) / 1000));
		if (seconds < 60) return 'Just now';
		if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
		if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
		return `${Math.floor(seconds / 86_400)}d ago`;
	}
	function description(row: FunctionReturnType<typeof api.buyer.activity.recent>[number]) {
		const person = `Visitor ${row.visitorNumber}${row.city ? ` in ${row.city}` : ''}`;
		const action =
			row.type === 'clause_opened'
				? row.clauseCount === 1
					? 'clicked on a clause'
					: `clicked on ${row.clauseCount} clauses`
				: row.returning
					? 'returned to the link'
					: 'opened the link';
		return `${person} ${action}`;
	}
</script>

<FloatingSurface
	open={authority.current()}
	{trigger}
	{onClose}
	placement="bottom-end"
	gap={4}
	id={panelId}
	role="group"
	label="Recent activity"
	dismissOnFocus
	referenceClipping="close"
	class="w-[390px] rounded-xl border-hairline border-edge bg-surface py-[3px] text-ink shadow-card"
>
	<h3 class="px-3 py-[7px] text-xs font-light text-ink-muted/70">Recent activity</h3>
	{#if error || activity.retrying}
		<p role="alert" class="px-3 py-[7px] text-xs text-ink-muted">
			Couldn’t load activity.
			<button
				type="button"
				class="cursor-pointer rounded-sm text-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-default disabled:no-underline disabled:opacity-60"
				disabled={activity.retrying}
				onclick={() => {
					if (authority.current()) activity.retry();
				}}>{activity.retrying ? 'Trying again…' : 'Try again'}</button
			>
		</p>
	{/if}
	{#if rows?.length === 0 && !error}
		<p class="px-3 py-[7px] text-xs text-ink-muted">No recorded activity.</p>
	{:else if rows?.length}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to reach the scrollable history.) -->
		<ul
			bind:this={list}
			tabindex={rows.length > 5 ? 0 : undefined}
			aria-label="Recent activity entries"
			class="overflow-y-auto overscroll-contain"
			style:max-height={listHeight === undefined ? undefined : `${listHeight}px`}
		>
			{#each rows as row (row.id)}
				<li class="flex items-center justify-between gap-3 px-3 py-[7px]">
					<div class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
						<span class="min-w-0 break-words">{description(row)}</span>
						{#if row.actor}
							<span
								class="shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-[10px] leading-3 text-ink-muted"
							>
								{row.actor}
							</span>
						{/if}
					</div>
					<time
						datetime={new Date(row.at).toISOString()}
						title={`Recorded ${new Date(row.at).toLocaleString()}`}
						class="shrink-0 text-[10px] text-ink-muted/70">{relativeTime(row.at)}</time
					>
				</li>
			{/each}
		</ul>
	{/if}
</FloatingSurface>
