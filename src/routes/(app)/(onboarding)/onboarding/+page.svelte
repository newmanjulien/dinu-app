<script lang="ts">
	import RequireAccount from '$lib/auth/components/RequireAccount.svelte';
	import OnboardingFlow from '$lib/onboarding/OnboardingFlow.svelte';
</script>

<RequireAccount inline>
	{#snippet loading()}{/snippet}
	<OnboardingFlow />
</RequireAccount>
