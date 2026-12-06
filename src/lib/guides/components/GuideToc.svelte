<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { GuideTocItem } from '$lib/guides';
	import type { GuideTocController } from '$lib/guides/toc.svelte';
	import { createBoxSpring, type SpringBox } from '$lib/guides/spring';

	let {
		items,
		controller,
		interactive = true
	}: {
		items: readonly GuideTocItem[];
		controller: GuideTocController;
		interactive?: boolean;
	} = $props();

	let containerElement = $state<HTMLDivElement>();
	let listVisible = $state(true);
	let pillBox = $state<SpringBox | null>(null);
	let hasInitializedPill = false;

	const itemElements = new Map<string, HTMLLIElement>();

	const spring = createBoxSpring(
		{ stiffness: 800, damping: 80, mass: 2, precision: 0.05 },
		(next) => {
			pillBox = next;
		}
	);

	onDestroy(() => {
		spring.destroy();
		itemElements.clear();
	});

	function registerItem(node: HTMLLIElement, id: string) {
		itemElements.set(id, node);
		return {
			destroy() {
				if (itemElements.get(id) === node) {
					itemElements.delete(id);
				}
			}
		};
	}

	function measurePill(visibleIds: readonly string[]): SpringBox | null {
		const container = containerElement;
		if (!container || visibleIds.length === 0) return null;
		const firstId = visibleIds[0];
		const lastId = visibleIds.at(-1);
		if (!firstId || !lastId) return null;
		const firstLi = itemElements.get(firstId);
		const lastLi = itemElements.get(lastId);
		if (!firstLi || !lastLi) return null;
		const containerRect = container.getBoundingClientRect();
		const firstRect = firstLi.getBoundingClientRect();
		const lastRect = lastLi.getBoundingClientRect();
		if (containerRect.height === 0 || firstRect.height === 0) return null;
		return {
			top: firstRect.top - containerRect.top,
			height: lastRect.bottom - firstRect.top
		};
	}

	$effect(() => {
		const container = containerElement;
		if (!interactive || !container) return;
		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries[0];
				if (entry) listVisible = entry.isIntersecting;
			},
			{ threshold: 0 }
		);
		observer.observe(container);
		return () => observer.disconnect();
	});

	// Animate the spring pill smoothly whenever the visible heading span changes.
	$effect(() => {
		const visibleIds = controller.visibleIds;
		if (!interactive || !listVisible || !containerElement) return;
		const next = measurePill(visibleIds);
		if (!next) return;
		spring.setTarget(next, { immediate: !hasInitializedPill });
		hasInitializedPill = true;
	});

	// Keep one ResizeObserver independent of visibleIds so layout resizes snap cleanly
	// without interrupting scroll-driven spring transitions.
	$effect(() => {
		const container = containerElement;
		if (!interactive || !container) return;
		let lastWidth = container.getBoundingClientRect().width;
		let lastHeight = container.getBoundingClientRect().height;
		const resizeObserver = new ResizeObserver(() => {
			const rect = container.getBoundingClientRect();
			if (rect.width === lastWidth && rect.height === lastHeight) return;
			lastWidth = rect.width;
			lastHeight = rect.height;
			const next = measurePill(controller.visibleIds);
			if (!next) return;
			spring.setTarget(next, { immediate: true });
			hasInitializedPill = true;
		});
		resizeObserver.observe(container);
		return () => resizeObserver.disconnect();
	});
</script>

{#if items.length > 0}
	<aside
		aria-label="Table of contents"
		class="sticky top-[calc(var(--app-header-height)+2rem)] hidden h-fit space-y-3.5 print:hidden xl:block"
	>
		<div class="px-2">
			<p class="text-[12px] font-medium text-ink">Table of Contents</p>
		</div>
		<div bind:this={containerElement} class="relative isolate">
			{#if pillBox && listVisible}
				<div
					aria-hidden="true"
					class="pointer-events-none absolute inset-x-0 top-0 -z-10 rounded-md bg-canvas will-change-transform"
					style={`transform: translate3d(0, ${pillBox.top}px, 0); height: ${pillBox.height}px;`}
				></div>
			{/if}
			<ul class="relative">
				{#each items as item (item.id)}
					{@const isActive = controller.activeId === item.id}
					{@const isInView = controller.visibleIds.includes(item.id)}
					<li use:registerItem={item.id} class="relative">
						<button
							type="button"
							aria-current={isActive ? 'location' : undefined}
							onclick={() => controller.activate(item.id)}
							class="relative flex w-full cursor-pointer items-center rounded-md py-1.5 pr-2 text-left text-[12.5px] leading-[1.45] transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent {item.depth ===
							3
								? 'pl-4.5'
								: 'pl-2'} {isInView
								? 'text-ink'
								: 'text-ink-muted opacity-80 hover:text-ink hover:opacity-100'} {!pillBox &&
							isInView
								? 'bg-canvas'
								: ''}"
						>
							<span class="min-w-0 text-pretty">{item.title}</span>
						</button>
					</li>
				{/each}
			</ul>
		</div>
	</aside>
{/if}
