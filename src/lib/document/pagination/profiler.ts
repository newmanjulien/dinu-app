import type { PreparedBlock } from './prepare';
import {
	hasExactGeometry,
	type BlockLayoutProfile,
	type GeometryDetail,
	type LayoutProfiles
} from './profile';
import { LayoutProfileCache } from './profile-cache';
import { DocumentScheduler } from '../runtime/scheduler';
import {
	ProfileBatchBudget,
	PROFILE_LOOKAHEAD_BLOCKS,
	PROFILE_TRANSACTION_TARGET_MS
} from './profile-batch';

/** Request-local counters for foreground rendering and background preparation. */
export interface LayoutProfileMetrics {
	profileCacheHits: number;
	/** Unique shapes admitted to DOM transactions, including speculative bounds attempts. */
	profileCacheMisses: number;
	profileUniqueMisses: number;
	profileBatchCount: number;
	profileDomUpdateMs: number;
	profileReadMs: number;
	profileTotalMs: number;
	/** Largest block's geometry-read time, summed across table passes. */
	maxProfileBlockMs: number;
	maxProfileTransactionMs: number;
	profileTransactionOverruns: number;
}

export interface LayoutProfileSurface {
	/** Undefined while the surface is detached. Mount and style identity must be read live. */
	readonly epoch: string | undefined;
	/** First block is required; lookahead may be omitted if unsupported or out of time.
	 * Every visitor/exact upgrade finishes before all DOM is cleared. Tables are singletons. */
	withBlocks<T>(
		blocks: readonly PreparedBlock[],
		expectedEpoch: string,
		detail: GeometryDetail,
		checkCurrent: () => void,
		deadline: number,
		visit: (profiles: LayoutProfiles, readExact: (block: PreparedBlock) => BlockLayoutProfile) => T,
		metrics?: LayoutProfileMetrics
	): T;
}

export interface ProfileLookahead {
	blocks: readonly PreparedBlock[];
	startIndex: number;
	/** Actual deadline of the current serialized scheduler callback. */
	deadline: number;
}

export class StaleLayoutProfileError extends Error {
	constructor() {
		super('Layout environment changed during profiling.');
		this.name = 'StaleLayoutProfileError';
	}
}

function validateAssociation(block: PreparedBlock, profile: BlockLayoutProfile): void {
	const fragment = block.fragment;
	if (
		profile.kind !== fragment.type ||
		(profile.kind === 'paragraph' &&
			fragment.type === 'paragraph' &&
			profile.tokenCount !== fragment.tokens.length) ||
		(profile.kind === 'table' &&
			fragment.type === 'table' &&
			(profile.headerRowCount !== fragment.headerRowCount ||
				profile.bodyRowHeights.length !== fragment.rows.length - fragment.headerRowCount ||
				fragment.rows.some((row) => row.length !== profile.columnWidths.length)))
	)
		throw new Error('Layout profile does not match its prepared block.');
}

function strongestGeometry(associations: Iterable<readonly [PreparedBlock, BlockLayoutProfile]>) {
	const geometry = new Map<string, BlockLayoutProfile>();
	for (const [block, profile] of associations) {
		const existing = geometry.get(block.geometryFingerprint);
		if (!existing || (!hasExactGeometry(existing) && hasExactGeometry(profile)))
			geometry.set(block.geometryFingerprint, profile);
	}
	return geometry;
}

/** Serializes shared-surface requests; deduplicates geometry before any DOM work.
 * Returned associations always use the current request's prepared objects, never cached content.
 */
export class LayoutProfiler {
	#alternatives = new Set<AbortController>();
	#retained?: { owner: symbol; epoch: string };
	#batchBudget = new ProfileBatchBudget();

	constructor(
		readonly surface: LayoutProfileSurface,
		readonly cache = new LayoutProfileCache(),
		readonly scheduler = new DocumentScheduler()
	) {}

	get epoch(): string | undefined {
		return this.surface.epoch;
	}

	beginPreparation() {
		for (const abort of this.#alternatives) abort.abort();
		this.#alternatives.clear();
	}

	trackAlternative(abort: AbortController) {
		this.#alternatives.add(abort);
		return () => this.#alternatives.delete(abort);
	}

	/** Synchronous cost-bounded transactions; all geometry also stays request-local. */
	createRequest(
		epoch: string,
		metrics?: LayoutProfileMetrics,
		initial?: LayoutProfiles,
		checkCurrent: () => void = () => {}
	) {
		const profiles = new Map<PreparedBlock, BlockLayoutProfile>(initial);
		const geometry = strongestGeometry(profiles);
		const store = (measured: LayoutProfiles) => {
			checkCurrent();
			if (this.epoch !== epoch) throw new StaleLayoutProfileError();
			for (const [block, profile] of measured) validateAssociation(block, profile);
			const stored = this.cache.setBatch(epoch, strongestGeometry(measured));
			for (const [block] of measured) {
				const profile = stored.get(block.geometryFingerprint)!;
				geometry.set(block.geometryFingerprint, profile);
				profiles.set(block, profile);
			}
		};
		const available = (block: PreparedBlock) => {
			const local = geometry.get(block.geometryFingerprint);
			const cached = this.cache.get(epoch, block.geometryFingerprint);
			return cached && hasExactGeometry(cached) ? cached : (local ?? cached);
		};
		const resolve = <T>(
			block: PreparedBlock,
			detail: GeometryDetail = 'exact',
			advance?: (upgrade: () => void) => T,
			lookahead?: ProfileLookahead
		): T | undefined => {
			checkCurrent();
			if (this.epoch !== epoch) throw new StaleLayoutProfileError();
			this.cache.useEpoch(epoch);
			this.#batchBudget.useEpoch(epoch);
			const key = block.geometryFingerprint;
			const profile = available(block);
			if (profile && (detail === 'bounds' || hasExactGeometry(profile))) {
				if (metrics) metrics.profileCacheHits++;
				validateAssociation(block, profile);
				geometry.set(key, profile);
				profiles.set(block, profile);
				return advance?.(() => {
					resolve(block, 'exact');
				});
			}
			const blocks = [block];
			if (
				detail === 'bounds' &&
				lookahead?.blocks[lookahead.startIndex] === block &&
				this.#batchBudget.eligible(block)
			) {
				let cost = this.#batchBudget.cost(block);
				const keys = new Set([key]);
				for (
					let i = lookahead.startIndex + 1;
					i < Math.min(lookahead.blocks.length, lookahead.startIndex + PROFILE_LOOKAHEAD_BLOCKS);
					i++
				) {
					checkCurrent();
					if (cost >= this.#batchBudget.limit(lookahead.deadline)) break;
					const candidate = lookahead.blocks[i];
					// Never cross complex/table/heading work to speculate farther ahead.
					if (!this.#batchBudget.eligible(candidate)) break;
					if (keys.has(candidate.geometryFingerprint) || available(candidate)) continue;
					const nextCost = cost + this.#batchBudget.cost(candidate);
					if (nextCost > this.#batchBudget.limit(lookahead.deadline)) break;
					blocks.push(candidate);
					keys.add(candidate.geometryFingerprint);
					cost = nextCost;
				}
			}
			if (metrics) {
				metrics.profileCacheMisses += blocks.length;
				metrics.profileUniqueMisses += blocks.length;
				metrics.profileBatchCount++;
			}
			const started = performance.now();
			let completed = false;
			try {
				checkCurrent();
				if (this.epoch !== epoch) throw new StaleLayoutProfileError();
				const result = this.surface.withBlocks(
					blocks,
					epoch,
					detail,
					checkCurrent,
					Math.min(lookahead?.deadline ?? Infinity, started + PROFILE_TRANSACTION_TARGET_MS),
					(measured, readExact) => {
						if (!measured.has(block) || [...measured.keys()].some((item) => !blocks.includes(item)))
							throw new Error('Layout profiles do not match the current transaction blocks.');
						store(measured);
						return advance?.(() => {
							checkCurrent();
							if (this.epoch !== epoch) throw new StaleLayoutProfileError();
							store(new Map([[block, readExact(block)]]));
						});
					},
					metrics
				);
				checkCurrent();
				if (this.epoch !== epoch) throw new StaleLayoutProfileError();
				completed = true;
				return result;
			} finally {
				const elapsed = performance.now() - started;
				this.#batchBudget.observe(blocks, elapsed, completed);
				if (metrics) {
					metrics.profileTotalMs += elapsed;
					metrics.maxProfileTransactionMs = Math.max(metrics.maxProfileTransactionMs, elapsed);
					if (elapsed > 4) metrics.profileTransactionOverruns++;
				}
			}
		};
		return { profiles, resolve };
	}

	retain(blocks: readonly PreparedBlock[], profiles: LayoutProfiles, epoch: string, owner: symbol) {
		if (this.epoch !== epoch || (this.#retained?.owner === owner && this.#retained.epoch === epoch))
			return;
		this.cache.useEpoch(epoch);
		this.cache.retain(
			epoch,
			strongestGeometry(blocks.map((block) => [block, profiles.get(block)!] as const))
		);
		this.#retained = { owner, epoch };
	}
	release(owner: symbol) {
		if (this.#retained?.owner !== owner) return;
		this.cache.release(this.#retained.epoch);
		this.#retained = undefined;
	}
}
