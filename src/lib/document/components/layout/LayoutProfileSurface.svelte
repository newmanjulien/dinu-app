<script module lang="ts">
	// INVARIANT: This offscreen profiling surface must stay mounted with exact `.document-content`
	// style parity and monotonically isolated epoch IDs so exact pagination matches rendered DOM.
	// Distinct mounts/handles cannot reuse geometry from a departed surface.
	let epochRevision = 0;
</script>

<script lang="ts">
	import { countStartupWork, recordColdStart } from '$lib/document/runtime/render-perf';
	import { flushSync, onMount } from 'svelte';
	import '$lib/document/components/document.css';
	import { LAYOUT_EPOCH, PAGE_FORMAT } from '$lib/document/pagination/page-format';
	import type { PageFragment } from '$lib/document/pagination/types';
	import type { PreparedBlock } from '$lib/document/pagination/prepare';
	import type {
		BlockLayoutProfile,
		GeometryDetail,
		LayoutProfiles
	} from '$lib/document/pagination/profile';
	import { validateBlockLayoutProfile } from '$lib/document/pagination/profile';
	import {
		StaleLayoutProfileError,
		type LayoutProfileMetrics,
		type LayoutProfileSurface
	} from '$lib/document/pagination/profiler';
	import {
		readParagraph,
		readTableColumns,
		readTableProfile
	} from '$lib/document/pagination/profile-dom';
	import BlockFragment from '../render/BlockFragment.svelte';
	import { DOCUMENT_STYLE } from '$lib/document/format';

	let { surface = $bindable() }: { surface?: LayoutProfileSurface } = $props();
	let element: HTMLDivElement;
	let fragments = $state.raw<readonly PageFragment[]>([]);

	onMount(() => {
		countStartupWork('profileSurfaceMount');
		recordColdStart('profile-surface-mounted');
		let mounted = true;
		let profiling = false;
		const epoch = `${LAYOUT_EPOCH}:profiles-${epochRevision++}`;
		surface = {
			get epoch() {
				return mounted ? epoch : undefined;
			},
			withBlocks<T>(
				blocks: readonly PreparedBlock[],
				expected: string,
				detail: GeometryDetail,
				checkCurrent: () => void,
				deadline: number,
				visit: (
					profiles: LayoutProfiles,
					readExact: (block: PreparedBlock) => BlockLayoutProfile
				) => T,
				metrics?: LayoutProfileMetrics
			): T {
				return profile(blocks, expected, detail, checkCurrent, deadline, visit, metrics);
			}
		};
		recordColdStart('layout-epoch-ready');
		// Keep this synchronous: pagination may request exact geometry before the measured DOM is cleared.
		function profile<T>(
			blocks: readonly PreparedBlock[],
			expectedEpoch: string,
			detail: GeometryDetail,
			checkCurrent: () => void,
			deadline: number,
			visit: (
				profiles: LayoutProfiles,
				readExact: (block: PreparedBlock) => BlockLayoutProfile
			) => T,
			metrics?: LayoutProfileMetrics
		): T {
			let active = true;
			const check = () => {
				if (!active) throw new Error('Profile transaction has ended.');
				checkCurrent();
				if (!mounted || epoch !== expectedEpoch) throw new StaleLayoutProfileError();
			};
			check();
			if (profiling) throw new Error('Profile surface transaction is already active.');
			if (
				!blocks.length ||
				(blocks.length > 1 &&
					(detail !== 'bounds' || blocks.some((block) => block.fragment.type === 'table')))
			)
				throw new Error(
					'Profile batches require paragraph bounds; exact/table work is a singleton.'
				);
			const blockReadMs = new Map<PreparedBlock, number>();
			function write(next: readonly PageFragment[] = []) {
				const startedAt = metrics ? performance.now() : 0;
				try {
					flushSync(() => {
						fragments = next;
					});
				} finally {
					if (metrics) metrics.profileDomUpdateMs += performance.now() - startedAt;
				}
			}
			function read<R>(block: PreparedBlock, measure: () => R): R {
				check();
				const startedAt = metrics ? performance.now() : 0;
				try {
					return measure();
				} finally {
					if (metrics) {
						const elapsed = performance.now() - startedAt;
						metrics.profileReadMs += elapsed;
						const total = (blockReadMs.get(block) ?? 0) + elapsed;
						blockReadMs.set(block, total);
						metrics.maxProfileBlockMs = Math.max(metrics.maxProfileBlockMs, total);
					}
				}
			}
			function currentElement(index: number): HTMLElement {
				check();
				const current = element.children[index];
				if (!(current instanceof HTMLElement)) throw new Error('Missing profile block.');
				return current;
			}
			profiling = true;
			try {
				write(blocks.map((block) => block.fragment));
				check();
				const measured = new Map<PreparedBlock, BlockLayoutProfile>();
				for (const [index, block] of blocks.entries()) {
					// Speculation cannot extend an already expensive required read.
					if (index > 0 && performance.now() >= deadline) break;
					const whole = block.fragment;
					if (whole.type === 'table') {
						const table = currentElement(index);
						if (!(table instanceof HTMLTableElement)) throw new Error('Missing profile table.');
						const fixed = {
							...whole,
							columnWidths: read(block, () => readTableColumns(table, whole))
						};
						check();
						write([fixed]);
						const canonical = currentElement(index);
						if (!(canonical instanceof HTMLTableElement))
							throw new Error('Missing fixed profile table.');
						measured.set(
							block,
							read(block, () => readTableProfile(canonical, fixed))
						);
					} else {
						const current = currentElement(index);
						try {
							const value = read(block, () => {
								// A future unsupported paragraph must fail/fall back at its own demand.
								const profile = readParagraph(
									current,
									whole,
									detail,
									index === 0 ? 'exact' : 'defer'
								);
								if (profile && !profile.lines) validateBlockLayoutProfile(profile);
								return profile;
							});
							if (value) measured.set(block, value);
						} catch (cause) {
							check();
							if (index === 0) throw cause;
							// Retain no geometry from a failed speculative read; demand will retry it.
						}
					}
				}
				check();
				const result = visit(measured, (block) => {
					check();
					let value = measured.get(block);
					if (!value)
						throw new Error('Exact upgrade requested outside the current profile transaction.');
					const whole = block.fragment;
					if (value.kind === 'paragraph' && !value.lines && whole.type === 'paragraph') {
						value = read(block, () =>
							readParagraph(currentElement(blocks.indexOf(block)), whole, 'exact')
						);
						measured.set(block, value);
					}
					check();
					return value;
				});
				check();
				return result;
			} finally {
				active = false;
				try {
					write();
				} finally {
					profiling = false;
				}
			}
		}

		return () => {
			mounted = false;
			surface = undefined;
			recordColdStart('layout-epoch-invalidated-unmount');
		};
	});
</script>

<!-- Definite content width and flex margins stay canonical; contain layout/style without size containment. -->
<div
	class="document-content pointer-events-none invisible fixed top-0 left-[-100000px] flex w-(--document-content-width) flex-col [contain:layout_style]"
	aria-hidden="true"
	inert
	bind:this={element}
	style={DOCUMENT_STYLE}
	style:--document-content-width={`${PAGE_FORMAT.contentWidth}px`}
>
	{#each fragments as fragment}
		<BlockFragment {fragment} profileMode />
	{/each}
</div>
