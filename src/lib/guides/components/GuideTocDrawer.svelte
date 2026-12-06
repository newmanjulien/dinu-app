<script lang="ts">
	import type { GuideTocItem } from '$lib/guides';
	import type { GuideTocController } from '$lib/guides/toc.svelte';
	import { createModalBehavior } from '$lib/ui/modal-behavior.svelte';
	import ListIcon from 'phosphor-svelte/lib/ListIcon';
	import XIcon from 'phosphor-svelte/lib/XIcon';

	let {
		items,
		controller,
		interactive = true
	}: {
		items: readonly GuideTocItem[];
		controller: GuideTocController;
		interactive?: boolean;
	} = $props();

	let open = $state(false);
	let pendingScrollId: string | null = null;
	let pointerStartedOnBackdrop = false;

	const titleId = $props.id();
	const modalBehavior = createModalBehavior({
		isOpen: () => interactive && open
	});

	// Close cleanly if the viewport widens to desktop while the drawer is open so body scroll never stays locked.
	$effect(() => {
		if (!interactive || !open) return;
		const media = window.matchMedia('(min-width: 1280px)');
		if (media.matches) {
			open = false;
			return;
		}
		const onChange = (event: MediaQueryListEvent) => {
			if (event.matches) open = false;
		};
		media.addEventListener('change', onChange);
		return () => media.removeEventListener('change', onChange);
	});

	$effect(() => {
		if (!open && pendingScrollId) {
			const id = pendingScrollId;
			pendingScrollId = null;
			controller.activate(id, { scroll: true, delayMs: 50 });
		}
	});

	function handleCancel(event: Event) {
		event.preventDefault();
		open = false;
	}

	function handleBackdropClick(event: MouseEvent) {
		if (pointerStartedOnBackdrop && event.target === event.currentTarget) {
			open = false;
		}
		pointerStartedOnBackdrop = false;
	}

	function selectHeading(id: string) {
		pendingScrollId = id;
		open = false;
	}
</script>

{#if items.length > 0}
	<div class="print:hidden xl:hidden">
		<button
			type="button"
			disabled={!interactive}
			aria-haspopup="dialog"
			aria-expanded={open}
			onclick={() => (open = true)}
			class="flex w-full cursor-pointer items-center justify-between px-6 py-3 text-left text-[13px] font-medium text-ink transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
		>
			<span>Table of Contents</span>
			<ListIcon class="size-4 text-ink-muted" aria-hidden="true" />
		</button>
		<div class="h-px bg-line" role="separator"></div>
	</div>

	<dialog
		bind:this={modalBehavior.dialogElement}
		aria-labelledby={titleId}
		oncancel={handleCancel}
		onpointerdown={(event) => (pointerStartedOnBackdrop = event.target === event.currentTarget)}
		onclick={handleBackdropClick}
		class="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-transparent p-0 text-ink outline-none backdrop:bg-ink/25 open:flex open:flex-col open:justify-end xl:hidden"
	>
		<div
			class="flex max-h-[80dvh] w-full flex-col rounded-t-2xl border-t-[length:var(--surface-border-width)] border-line bg-surface shadow-dialog"
		>
			<div
				class="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-control-border"
				aria-hidden="true"
			></div>
			<div
				class="flex shrink-0 items-center justify-between border-b-[length:var(--surface-border-width)] border-line px-5 py-3"
			>
				<h2 id={titleId} class="text-[13px] font-medium text-ink">Table of Contents</h2>
				<button
					type="button"
					aria-label="Close table of contents"
					onclick={() => (open = false)}
					class="inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-control-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
				>
					<XIcon class="size-4" aria-hidden="true" />
				</button>
			</div>
			<nav
				class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3"
				aria-label="Guide sections"
			>
				<ul class="space-y-0.5">
					{#each items as item (item.id)}
						{@const isActive = controller.activeId === item.id}
						{@const isInView = controller.visibleIds.includes(item.id)}
						<li>
							<button
								type="button"
								aria-current={isActive ? 'location' : undefined}
								onclick={() => selectHeading(item.id)}
								class="flex w-full cursor-pointer items-center rounded-lg py-2 pr-3 text-left text-[13.5px] leading-5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent {item.depth ===
								3
									? 'pl-7'
									: 'pl-3'} {isActive
									? 'bg-canvas text-ink'
									: isInView
										? 'text-ink hover:bg-surface-hover'
										: 'text-ink-muted hover:bg-surface-hover hover:text-ink'}"
							>
								<span>{item.title}</span>
							</button>
						</li>
					{/each}
				</ul>
			</nav>
		</div>
	</dialog>
{/if}
