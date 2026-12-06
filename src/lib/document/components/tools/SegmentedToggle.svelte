<script module lang="ts">
	export type SegmentedToggleOption<Value extends string = string> = {
		value: Value;
		label: string;
		dot?: {
			tone: 'emerald' | 'danger';
			srLabel: string;
		};
		onPreload?: () => void;
	};
</script>

<script lang="ts" generics="T extends string">
	let {
		label,
		value,
		options,
		onChange
	}: {
		label: string;
		value: T;
		options: readonly SegmentedToggleOption<T>[];
		onChange?: (next: T) => void;
	} = $props();
</script>

<div
	role="group"
	aria-label={label}
	class="inline-flex items-center rounded-button-lg border-hairline border-edge bg-canvas p-0.5"
>
	{#each options as option (option.value)}
		{@const active = value === option.value}
		<button
			type="button"
			aria-pressed={active}
			onpointerenter={option.onPreload}
			onfocus={option.onPreload}
			onclick={() => {
				if (!active) onChange?.(option.value);
			}}
			class={[
				'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
				active ? 'bg-surface text-ink shadow-control' : 'text-ink-muted hover:text-ink'
			]}
		>
			<span>{option.label}</span>
			{#if option.dot}
				<span
					class={[
						'size-1.5 shrink-0 rounded-full',
						option.dot.tone === 'emerald' ? 'bg-emerald-400' : 'bg-danger'
					]}
					aria-hidden="true"
				></span>
				<span class="sr-only">{option.dot.srLabel}</span>
			{/if}
		</button>
	{/each}
</div>
