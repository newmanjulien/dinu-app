<script lang="ts">
	import CsmTimeListLayout from './CsmTimeListLayout.svelte';
	import { withinBookingWindow } from '$lib/csm/booking-window';
	import CsmBookingLayout from './CsmBookingLayout.svelte';
	import { onMount, tick, untrack } from 'svelte';
	import { ConvexError } from 'convex/values';
	import { apiErrorMessage } from '$lib/data/convex-error';
	import { useConvexClient } from 'convex-svelte';
	import type { FunctionArgs, FunctionReturnType } from 'convex/server';
	import type { Id } from '../../../convex/_generated/dataModel';
	import { api as backend } from '../../../convex/_generated/api';
	import { ReadAttempt, waitForRead } from '$lib/data/attempt';
	import { LiveQuery } from '$lib/data/state/live-query.svelte';
	import Button from '$lib/ui/Button.svelte';
	import SkeletonBlock from '$lib/ui/SkeletonBlock.svelte';
	import CaretDownIcon from 'phosphor-svelte/lib/CaretDownIcon';
	import ClockIcon from 'phosphor-svelte/lib/ClockIcon';
	import CircleNotchIcon from 'phosphor-svelte/lib/CircleNotchIcon';
	import type { CsmOwner } from '../state/owner.svelte';
	import type { CsmBookingMode } from '../booking';
	import { AVAILABILITY_RETENTION_MS, AVAILABILITY_STALE_MS } from '../state/availability.svelte';
	import {
		dateLabel,
		groupSlots,
		slotLabels,
		localDate,
		timeLabel,
		timeZones,
		untilLabel,
		untilLabelDelay
	} from '../time';

	type Receipt = NonNullable<FunctionReturnType<typeof backend.csm.bookings.current>>;
	type SetupStatusData = FunctionReturnType<typeof backend.templates.setup.status>;
	type Shared = SetupStatusData['progress'];
	let {
		owner: initialOwner,
		mode: initialMode,
		initialTimeZone,
		onBooked,
		inProgress = $bindable(false),
		admission = 'ready',
		setupStatus,
		flushTop = false,
		description = 'Choose a time that works for you.'
	}: {
		owner: CsmOwner;
		mode: CsmBookingMode;
		initialTimeZone: string;
		onBooked?: () => void;
		inProgress?: boolean;
		admission?: Shared['state'];
		setupStatus?: {
			data: SetupStatusData | undefined;
			loaded: boolean;
			error: boolean;
			retry: () => void;
		};
		flushTop?: boolean;
		description?: string;
	} = $props();
	const owner = untrack(() => initialOwner);
	const client = useConvexClient();
	const id = $props.id();
	const mode = untrack(() => initialMode);
	let shared = $state.raw<Shared>();
	let sharedLoaded = $state(mode !== 'setup');
	let sharedError = $state(false);
	const initialZone = untrack(() => initialTimeZone);
	let timeZone = $state(initialZone);
	const zones = timeZones(initialZone);
	let now = $state(Date.now());
	let selectedSlot = $state<string>();
	const availability = $derived(owner.availability.snapshot);
	const minimumBookingNotice = $derived(availability?.minimumBookingNotice ?? 0);
	const loading = $derived(owner.availability.loading);
	const readError = $derived(
		owner.availability.error ? 'Available times couldn’t load. Please try again.' : ''
	);
	let message = $state('');
	let receipt = $state.raw<Receipt | null>(null);
	let bookingId = $state<Id<'csmBookings'>>();
	let bootLoaded = $state(false);
	let bootError = $state(false);
	let bootRetry = $state(0);
	let mounted = $state(false);
	let submitting = $state(false);
	let submissionUncertain = $state(false);
	let bindingGeneration = $state(0);
	let checking = $state(false);
	let intent: FunctionArgs<typeof backend.csm.bookings.book> | undefined;
	let root: AbortController;
	let membershipId: Id<'memberships'>;
	let timeList = $state<HTMLDivElement>();
	let progressPanel = $state<HTMLDivElement>();

	const ownPending = $derived(submitting || (!!receipt && receipt.status === 'submitting'));
	const blocked = $derived(
		ownPending ||
			(receipt?.status === 'scheduled' && receipt.mode === mode) ||
			admission !== 'ready' ||
			shared?.state === 'in-progress' ||
			shared?.state === 'uncertain' ||
			shared?.state === 'completed'
	);
	const needsRecovery = $derived(
		submissionUncertain ||
			receipt?.error === 'uncertain' ||
			admission === 'uncertain' ||
			shared?.state === 'uncertain'
	);
	const bookingLoading = $derived(
		!bootError &&
			!(sharedError && !ownPending) &&
			!needsRecovery &&
			(ownPending ||
				admission === 'in-progress' ||
				shared?.state === 'in-progress' ||
				(receipt?.status === 'scheduled' && receipt.mode === mode))
	);
	$effect(() => {
		inProgress = blocked;
	});
	const slots = $derived(
		(availability?.slots ?? []).filter((slot) =>
			withinBookingWindow(slot.start, now, minimumBookingNotice)
		)
	);
	const grouped = $derived(groupSlots(slots, timeZone));
	const labels = $derived(
		new Map(
			[...grouped.values()].flatMap((day) => [
				...slotLabels(
					day.map((slot) => slot.start),
					timeZone
				)
			])
		)
	);
	const nearestStart = $derived(slots[0]?.start);
	const nearestUntil = $derived(nearestStart ? untilLabel(nearestStart, now) : undefined);
	const current = () =>
		mounted && !root.signal.aborted && membershipId === owner.membershipId && owner.current();
	const interactive = () =>
		current() &&
		owner.canRead(mode) &&
		bootLoaded &&
		!bootError &&
		!blocked &&
		sharedLoaded &&
		!sharedError &&
		(mode !== 'setup' || shared?.state === 'ready');
	const availabilityActive = $derived(
		mounted && !blocked && !owner.unresolved && owner.canRead(mode)
	);

	onMount(() => {
		root = new AbortController();
		membershipId = owner.membershipId;
		mounted = true;
		const onVisible = () => {
			if (document.hidden) return;
			now = Date.now();
			if (interactive()) owner.availability.refresh(client);
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			document.removeEventListener('visibilitychange', onVisible);
			mounted = false;
			root.abort();
			inProgress = false;
		};
	});

	function receive(
		row: Receipt | null,
		expectedGeneration: number,
		key: Id<'csmBookings'> | undefined
	) {
		if (!current() || expectedGeneration !== bindingGeneration) return;
		if (bookingId && row && row.id !== bookingId) return;
		if (bookingId && !key && !row) return;
		if (key && row?.id !== key) return;
		// An unbound stream may acknowledge only this immutable operation. Another tab's
		// unresolved operation can be adopted only by the mutation's explicit acknowledgement.
		if (!key && intent && row?.operationId !== intent.operationId) return;
		const changed = row?.id !== receipt?.id || row?.status !== receipt?.status;
		receipt = row;
		if (row && !bookingId) bookingId = row.id;
		if (row) {
			submitting = false;
			submissionUncertain = false;
		}
		if (row?.status === 'scheduled' || row?.status === 'completed') {
			owner.setUnresolved(false);
			owner.availability.invalidate();
			if (changed && mode === 'support') onBooked?.();
			return;
		}
		const unresolved = !!row && row.status === 'submitting';
		owner.setUnresolved(unresolved);
		if (unresolved && changed) owner.availability.invalidate();
		if ((row?.status === 'failed' || row?.status === 'cancelled') && changed) {
			owner.availability.invalidate();
			owner.availability.refresh(client, true);
			selectedSlot = undefined;
			message =
				row.error === 'conflict'
					? 'That time is no longer available. Please choose another.'
					: row.error === 'limit'
						? 'You already have an upcoming call. Use the link in your invitation to reschedule it.'
						: row.error === 'expired'
							? 'That time passed before the booking could be confirmed. Please choose another time.'
							: row.status === 'cancelled'
								? 'This booking was cancelled. You can choose another time.'
								: 'Your call wasn’t booked. Please try again.';
			void tick().then(() => {
				if (current() && expectedGeneration === bindingGeneration)
					(timeList?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? timeList)?.focus({
						preventScroll: true
					});
			});
		}
	}
	function applySetupStatus(
		progress: Shared,
		bookingReceipt: Receipt | null,
		expectedGeneration: number,
		key: Id<'csmBookings'> | undefined
	) {
		const progressed = shared?.state !== progress.state;
		if (shared && progressed) {
			owner.availability.invalidate();
			selectedSlot = undefined;
		}
		shared = progress;
		sharedLoaded = true;
		sharedError = false;
		bootError = false;
		bootLoaded = true;
		receive(bookingReceipt, expectedGeneration, key);
		if (progressed && progress.state === 'completed') {
			owner.setUnresolved(false);
			onBooked?.();
		}
	}
	// Setup mode always receives merged `templates.setup.status` from its parent (TemplateSetup).
	$effect(() => {
		if (!mounted || mode !== 'setup') return;
		if (!setupStatus) {
			throw new Error('CsmBooking in setup mode requires setupStatus.');
		}
		const { data, loaded, error } = setupStatus;
		const expectedGeneration = bindingGeneration;
		untrack(() => {
			if (error) {
				sharedError = true;
				sharedLoaded = false;
				bootError = true;
				bootLoaded = false;
				owner.availability.invalidate();
				return;
			}
			if (loaded && data) {
				applySetupStatus(data.progress, data.receipt, expectedGeneration, undefined);
			} else {
				sharedLoaded = false;
				bootLoaded = false;
			}
		});
	});
	// Keep the primary support attempt subscription stable across `book()` instead of tearing down
	// and resubscribing when `bindingGeneration` increments or `bookingId` binds.
	$effect(() => {
		if (!mounted || mode !== 'support') return;
		void bootRetry;
		return untrack(() => {
			bootLoaded = false;
			bootError = false;
			const query = new LiveQuery(client, backend.csm.bookings.current, {
				isCurrent: () => current(),
				onValue: (row) => {
					bootError = false;
					bootLoaded = true;
					receive(row, bindingGeneration, undefined);
				},
				onFailure: () => {
					bootError = true;
					bootLoaded = false;
					query.dispose();
				}
			});
			query.start({ mode });
			return () => query.dispose();
		});
	});
	const watchBoundAttempt = $derived(
		mounted && Boolean(bookingId) && (!receipt || receipt.status === 'submitting')
	);
	// Companion watch strictly for a bound in-flight attempt so terminal failed/cancelled rows remain
	// observable after activeBooking clears, without tearing down the primary subscription.
	$effect(() => {
		if (!watchBoundAttempt || !bookingId) return;
		const key = bookingId;
		const expectedGeneration = bindingGeneration;
		return untrack(() => {
			if (mode === 'setup') {
				const query = new LiveQuery(client, backend.templates.setup.status, {
					isCurrent: () =>
						current() && expectedGeneration === bindingGeneration && bookingId === key,
					onValue: ({ progress, receipt: bookingReceipt }) => {
						applySetupStatus(progress, bookingReceipt, expectedGeneration, key);
					},
					onFailure: () => {
						query.dispose();
					}
				});
				query.start({ bookingId: key });
				return () => query.dispose();
			}
			const query = new LiveQuery(client, backend.csm.bookings.current, {
				isCurrent: () => current() && expectedGeneration === bindingGeneration && bookingId === key,
				onValue: (row) => {
					receive(row, expectedGeneration, key);
				},
				onFailure: () => {
					query.dispose();
				}
			});
			query.start({ mode, bookingId: key });
			return () => query.dispose();
		});
	});
	$effect(() => {
		if (!availabilityActive) return;
		return untrack(() => owner.availability.attach(client));
	});
	$effect(() => {
		if (availability) now = Date.now();
	});
	// Repaint at each change of the nearest start's countdown and drop starts at their notice cutoff.
	$effect(() => {
		if (!mounted || blocked || !nearestStart) return;
		const delay = untilLabelDelay(nearestStart, now, minimumBookingNotice);
		const timer = setTimeout(
			() => {
				now = Date.now();
			},
			Math.max(1, delay + 1)
		);
		return () => clearTimeout(timer);
	});
	$effect(() => {
		if (selectedSlot && !slots.some((slot) => slot.start === selectedSlot))
			selectedSlot = undefined;
	});
	// Refresh the rolling window periodically while visible; hidden tabs refresh when visible again.
	$effect(() => {
		if (!availabilityActive || availability?.status !== 'ready') return;
		const initialDelay = Math.max(
			AVAILABILITY_STALE_MS,
			availability.slotsFetchedAt + AVAILABILITY_RETENTION_MS - Date.now()
		);
		let disposed = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const schedule = (delay: number) => {
			if (disposed) return;
			timer = setTimeout(() => {
				if (disposed) return;
				now = Date.now();
				if (!document.hidden && interactive()) owner.availability.refresh(client);
				schedule(AVAILABILITY_RETENTION_MS);
			}, delay);
		};
		schedule(initialDelay);
		return () => {
			disposed = true;
			clearTimeout(timer);
		};
	});
	function chooseSlot(start: string) {
		now = Date.now();
		if (interactive() && !loading && withinBookingWindow(start, now, minimumBookingNotice)) {
			message = '';
			selectedSlot = start;
		}
	}
	function retryAvailability() {
		if (!interactive()) return;
		message = '';
		owner.availability.retry(client);
	}
	function retryBoot() {
		if (mode === 'setup' && setupStatus) {
			setupStatus.retry();
			return;
		}
		bootError = false;
		bootLoaded = false;
		bootRetry++;
	}
	async function submit(start: string) {
		if (
			!interactive() ||
			loading ||
			availability?.status !== 'ready' ||
			selectedSlot !== start ||
			!withinBookingWindow(start, Date.now(), minimumBookingNotice) ||
			!slots.some((s) => s.start === start)
		)
			return;
		owner.setUnresolved(true);
		owner.availability.invalidate();
		// Freeze identity and replace the binding synchronously, before any continuation can run.
		intent = {
			membershipId,
			mode,
			operationId: crypto.randomUUID(),
			start,
			timeZone
		};
		const expectedGeneration = ++bindingGeneration;
		receipt = null;
		bookingId = undefined;
		submitting = true;
		submissionUncertain = false;
		checking = false;
		message = '';
		await tick();
		if (!current() || expectedGeneration !== bindingGeneration) return;
		progressPanel?.focus({ preventScroll: true });
		await sendIntent();
	}
	async function sendIntent() {
		const args = intent,
			expectedGeneration = bindingGeneration;
		if (!args) return;
		const request = new ReadAttempt(25_000, root.signal);
		try {
			const ack = await waitForRead(
				client.mutation(backend.csm.bookings.book, args),
				request.signal
			);
			if (!current() || expectedGeneration !== bindingGeneration || intent !== args || bookingId)
				return;
			// Binding only. Delayed mutation responses never write receipt state.
			bookingId = ack.bookingId;
			if (ack.operationId !== args.operationId) intent = undefined;
		} catch (error) {
			if (!current() || expectedGeneration !== bindingGeneration || intent !== args || bookingId)
				return;
			if (error instanceof ConvexError) {
				submitting = false;
				intent = undefined;
				now = Date.now();
				selectedSlot = undefined;
				owner.setUnresolved(false);
				bindingGeneration++;
				message = apiErrorMessage(error, 'Your call wasn’t booked. Please try again.');
				return;
			}
			// The mutation may still commit. Check replays this same UUID until it can bind.
			submissionUncertain = true;
			message = '';
		} finally {
			request.complete();
		}
	}
	async function check() {
		if (checking || !current()) return;
		const expectedGeneration = bindingGeneration,
			key = bookingId;
		checking = true;
		message = '';
		const request = new ReadAttempt(35_000, root.signal);
		try {
			let outcome: FunctionReturnType<typeof backend.csm.bookings.reconcileBooking> | undefined;
			if (!key && intent) await sendIntent();
			else if (mode === 'setup' && !key)
				outcome = await waitForRead(
					client.action(backend.csm.bookings.reconcileSetupBooking, {
						membershipId,
						manual: true
					}),
					request.signal
				);
			else if (key) {
				outcome = await waitForRead(
					client.action(backend.csm.bookings.reconcileBooking, { membershipId, bookingId: key }),
					request.signal
				);
			}
			if (current() && expectedGeneration === bindingGeneration) {
				if (outcome === 'throttled')
					message = 'Booking status was just checked. Wait a few seconds before checking again.';
				else if (outcome === 'unchanged')
					message = 'Still waiting for confirmation from the calendar. Please check again shortly.';
			}
		} catch {
			if (current() && expectedGeneration === bindingGeneration)
				message = 'Booking status couldn’t be checked. Please try again shortly.';
		} finally {
			request.complete();
			if (current() && expectedGeneration === bindingGeneration) checking = false;
		}
	}
</script>

{#if bookingLoading}
	<div
		bind:this={progressPanel}
		tabindex="-1"
		aria-labelledby={id + '-progress-heading'}
		class="booking flex min-h-[300px] flex-col items-center justify-center px-6 py-12 text-center outline-none"
	>
		<CircleNotchIcon
			class="mb-4 size-7 animate-spin text-accent motion-reduce:animate-none"
			aria-hidden="true"
		/>
		<h2
			id={id + '-progress-heading'}
			role="status"
			aria-atomic="true"
			class="text-[15.5px] leading-6 font-medium text-ink"
		>
			{receipt?.status === 'scheduled' ? 'Your call is booked' : 'Booking your call'}
		</h2>
	</div>
{:else}
	<CsmBookingLayout {description} headingId={id + '-heading'} {flushTop}>
		{#snippet duration()}
			{#if availability?.duration && !blocked}<span
					class="flex shrink-0 items-center gap-1.5 text-[12px] text-ink-muted"
					><ClockIcon class="size-[15px]" aria-hidden="true" />{availability.duration} min</span
				>{/if}{/snippet}

		<div
			class="mt-3 text-[12.5px] leading-relaxed text-ink-muted empty:hidden"
			role="status"
			aria-live="polite"
			aria-atomic="true"
		>
			{#if bootError || (sharedError && !ownPending)}Your booking status couldn’t load. Please try
				again.
			{:else if message}{message}
			{:else if readError}{readError}
			{:else if availability?.status === 'unavailable'}Booking is temporarily unavailable.
			{/if}
		</div>
		{#if bootError || (sharedError && !ownPending)}
			<Button variant="secondary" class="mt-3" onclick={retryBoot}>Retry</Button>
		{:else if blocked}
			<div
				bind:this={progressPanel}
				tabindex="-1"
				aria-labelledby={id + '-heading'}
				class="mt-3 rounded-base border-hairline border-line bg-surface p-4 outline-none"
			>
				{#if receipt}<p class="text-[13px]">
						{dateLabel(localDate(receipt.start, receipt.timeZone))} at {timeLabel(
							receipt.start,
							receipt.timeZone
						)} <span class="text-ink-muted">({receipt.timeZone.replaceAll('_', ' ')})</span>
					</p>{/if}
				{#if needsRecovery}<p class="mt-2 text-[13px] leading-relaxed text-ink-muted">
						Your booking is taking longer than expected. Check its status before choosing another
						time.
					</p>{/if}
				{#if needsRecovery && (bookingId || submissionUncertain || mode === 'setup')}<Button
						variant="secondary"
						class="mt-4"
						disabled={checking}
						onclick={check}>{checking ? 'Checking…' : 'Check booking status'}</Button
					>{/if}
			</div>
		{:else}
			<CsmTimeListLayout {loading} timeZoneId={id + '-zone'}>
				<div bind:this={timeList} tabindex="-1" aria-label="Available times" class="outline-none">
					{#if readError || availability?.status === 'unavailable'}
						<p class="text-[12.5px] leading-relaxed text-ink-muted">
							{readError ? 'Available times couldn’t load.' : 'Please try again later.'}
						</p>
						<Button
							variant="secondary"
							class="mt-3"
							disabled={!interactive()}
							onclick={retryAvailability}>Retry</Button
						>
					{:else if loading}
						<span role="status" class="sr-only">Loading available times</span>
						<div class="space-y-1.5" aria-hidden="true">
							<SkeletonBlock class="mb-3 h-5 w-32" />
							{#each [0, 1, 2, 3] as skeleton}<SkeletonBlock
									class="h-button-sm rounded-button-lg"
								/>{/each}
						</div>
					{:else if !slots.length}
						<p role="status" class="text-[12.5px] leading-relaxed text-ink-muted">
							No available times in the next 2 days.
						</p>
					{:else}
						<div class="space-y-4">
							{#each [...grouped] as [date, daySlots] (date)}
								<section aria-labelledby={id + '-day-' + date}>
									<h4 id={id + '-day-' + date} class="mb-2 text-[14px] font-medium">
										{dateLabel(date, { weekday: 'short', month: 'short', day: 'numeric' })}
									</h4>
									<div class="space-y-1.5">
										{#each daySlots as slot (slot.start)}{@const label = labels.get(slot.start)!}
											<div class="flex gap-1.5">
												<button
													type="button"
													class={[
														'slot-button relative min-h-button-sm min-w-0 flex-1 cursor-pointer rounded-button-lg border-hairline border-line px-2 py-1.5 text-[12.5px] leading-5 text-ink transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-default disabled:bg-canvas disabled:text-ink-muted motion-reduce:transition-none',
														selectedSlot === slot.start
															? 'bg-canvas'
															: 'enabled:hover:bg-field-hover'
													]}
													aria-pressed={selectedSlot === slot.start}
													disabled={!interactive()}
													onclick={() => chooseSlot(slot.start)}
													>{label.display}{#if nearestUntil && slot.start === slots[0].start}<span
															aria-hidden="true"
															class="pointer-events-none absolute -top-2 right-2 rounded-full border-hairline border-line bg-surface px-1.5 text-[10.5px] leading-4 text-ink-muted"
															>In {nearestUntil}</span
														><span class="sr-only">, in {nearestUntil}</span>{/if}</button
												>
												{#if selectedSlot === slot.start}<Button
														class="h-auto min-h-button-sm min-w-0 flex-1 focus-visible:-outline-offset-2"
														aria-label={'Book ' + dateLabel(date) + ' at ' + label.full}
														disabled={!interactive()}
														onclick={() => submit(slot.start)}>Book</Button
													>{/if}
											</div>
										{/each}
									</div>
								</section>
							{/each}
						</div>
					{/if}
				</div>
				{#snippet timeZoneControl()}<select
						id={id + '-zone'}
						class="h-9 w-full min-w-0 cursor-pointer appearance-none truncate rounded-button-lg border-hairline border-line bg-surface pr-9 pl-3 text-[13px] leading-5 text-ink outline-none transition-colors enabled:hover:not-focus:bg-field-hover focus:border-accent focus:outline-solid focus:outline-2 focus:outline-offset-1 focus:outline-accent/18 disabled:cursor-default disabled:bg-canvas disabled:text-ink-muted motion-reduce:transition-none"
						value={timeZone}
						disabled={!interactive()}
						onchange={(e) => {
							if (!interactive()) return;
							timeZone = e.currentTarget.value;
						}}
						>{#each zones as zone}<option value={zone}>{zone.replaceAll('_', ' ')}</option
							>{/each}</select
					>
					<CaretDownIcon
						aria-hidden="true"
						class="size-3.5 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted"
					/>
				{/snippet}
			</CsmTimeListLayout>
		{/if}
	</CsmBookingLayout>
{/if}
