<script lang="ts">
	import CaretDownIcon from 'phosphor-svelte/lib/CaretDownIcon';
	import CaretUpIcon from 'phosphor-svelte/lib/CaretUpIcon';
	import IconButton from '$lib/ui/IconButton.svelte';
	import SearchField from '$lib/ui/SearchField.svelte';
	import type { DocumentSearchSession } from '$lib/document/search/search-session.svelte';

	let {
		session,
		inputElement = $bindable()
	}: {
		session: DocumentSearchSession;
		inputElement?: HTMLInputElement | null;
	} = $props();

	function handleInput(event: Event) {
		session.scheduleQuery((event.currentTarget as HTMLInputElement).value);
	}

	function handleInputKeydown(event: KeyboardEvent) {
		if (event.key !== 'Enter') return;
		event.preventDefault();
		if (event.shiftKey) session.previous();
		else session.next();
	}
</script>

<SearchField
	bind:element={inputElement}
	label="Find in document"
	value={session.query}
	placeholder="Find in document"
	autocomplete="off"
	spellcheck="false"
	clearable={false}
	oninput={handleInput}
	onkeydown={handleInputKeydown}
/>

{#if session.query}
	<div class="mt-2 flex items-center justify-between gap-2">
		<p class="text-xs leading-tight text-ink-muted tabular-nums" role="status">
			{#if session.resultCount}
				Result {session.activeResultNumber} of {session.resultCount}
			{:else}
				No results
			{/if}
		</p>

		<div class="flex items-center gap-1">
			<IconButton
				aria-label="Previous result"
				class="size-7 text-ink-secondary"
				disabled={!session.resultCount}
				onclick={() => session.previous()}
			>
				<CaretUpIcon aria-hidden="true" class="size-3.5" />
			</IconButton>
			<IconButton
				aria-label="Next result"
				class="size-7 text-ink-secondary"
				disabled={!session.resultCount}
				onclick={() => session.next()}
			>
				<CaretDownIcon aria-hidden="true" class="size-3.5" />
			</IconButton>
		</div>
	</div>
{/if}
