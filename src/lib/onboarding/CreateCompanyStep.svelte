<script lang="ts">
	import OnboardingStepFrame from './OnboardingStepFrame.svelte';
	import FormTextInput from '../ui/FormTextInput.svelte';
	import FormButton from '../ui/FormButton.svelte';

	let {
		name = $bindable(''),
		pending,
		blocked,
		error,
		onsubmit
	}: {
		name: string;
		pending: boolean;
		blocked: boolean;
		error: string;
		onsubmit: (name: string) => void;
	} = $props();
</script>

<OnboardingStepFrame title="Your company’s name">
	<form
		class="mx-auto grid max-w-85 gap-3.5 text-left"
		onsubmit={(event) => {
			event.preventDefault();
			if (name.trim() && !pending && !blocked) onsubmit(name.trim());
		}}
	>
		<FormTextInput
			label="Type your company’s name"
			bind:value={name}
			autocomplete="organization"
			maxlength={120}
			required
			autofocus
			disabled={pending || blocked}
		/>
		<FormButton type="submit" disabled={pending || blocked || !name.trim()}
			>{pending ? 'Creating…' : 'Create company'}</FormButton
		>
		<p class="text-center text-xs leading-5 text-ink-muted">
			Your new company can sign 5 contracts for free each month.
		</p>
		{#if error}<p role="alert" class="text-center text-sm leading-5 text-danger">{error}</p>{/if}
	</form>
</OnboardingStepFrame>
