import type { DeepReadonly } from '../utils/immutable';
import type { ValidationSourceFacts } from '../document/source/validation-source';
import { boundaryBreakGroup, shareSourceBoundaryBreak, targetContainers } from '../document/ranges';
import { pointPosition } from '../document/source/source-index';
import { isTextTarget } from '../document/source/source-model';
import {
	GeometryError,
	changeCrossesBoundaryTrigger,
	changeTriggerOwner,
	playbookGeometryKey,
	triggersIntersect,
	validateTriggerRange
} from './geometry';
import type { RepInstruction, SourceTarget, Trigger } from './model';
import { playbookStructure, type ChangeStructure, type ItemStructure } from './structure';
import { validateChangeGeometry, validateTriggers } from './validation';
import { PlaybookValidationError } from './validation-error';

interface TriggerEntry {
	itemId: string;
	trigger: Trigger;
	containers: readonly string[];
	breakGroup?: number;
}
interface ChangeEntry {
	itemId: string;
	change: DeepReadonly<ChangeStructure>;
	containers: readonly string[];
	breakGroup?: number;
}
type GeometryItem = DeepReadonly<ItemStructure>;
interface ItemGeometry {
	item: GeometryItem;
	triggers: TriggerEntry[];
	changes: ChangeEntry[];
	failures: unknown[];
}

/** Pure, bounded by the current Playbook. Buckets include cross-container Triggers and break groups. */
export class PlaybookGeometryIndex {
	readonly items = new Map<string, ItemGeometry>();
	readonly triggerIds = new Map<string, Set<TriggerEntry>>();
	readonly metrics = { queries: 0, candidatesVisited: 0, entriesInserted: 0, entriesRemoved: 0 };
	version = 0;
	private triggers = new Map<string, Set<TriggerEntry>>();
	private changes = new Map<string, Set<ChangeEntry>>();
	private boundaryTriggers = new Map<number, Set<TriggerEntry>>();
	private boundaryChanges = new Map<number, Set<ChangeEntry>>();
	private failures = new Map<string, unknown>();
	private dirty = new Set<string>();
	private loadingCertified = false;
	private containers: { key: string; start: number; end: number }[];
	constructor(
		readonly document: {
			index: ValidationSourceFacts;
		}
	) {
		this.containers = [...document.index.containers.values()]
			.map((container) => ({
				key: container.containerKey,
				start: container.units[0].position,
				end: container.units.at(-1)!.position + container.units.at(-1)!.length
			}))
			.sort((a, b) => a.start - b.start);
	}

	/** A certified unchanged snapshot needs buckets, not another audit of every relation. */
	loadCertified(items: Iterable<readonly [string, GeometryItem]>) {
		if (this.items.size) throw new Error('Certified geometry requires an empty index');
		this.loadingCertified = true;
		try {
			for (const [id, item] of items) this.set(id, item);
		} finally {
			this.loadingCertified = false;
		}
		for (const { failures } of this.items.values()) if (failures.length) throw failures[0];
		this.dirty.clear();
		this.failures.clear();
	}

	/** Binary-search the first possible container; include both endpoints for point ownership. */
	private containersFor(target: SourceTarget): string[] {
		if (!isTextTarget(target))
			return targetContainers(this.document.index, target).map(
				(container) => container.containerKey
			);
		const start = pointPosition(this.document.index, target.range.start);
		const end = pointPosition(this.document.index, target.range.end);
		if (start > end) throw new PlaybookValidationError('Source range is reversed');
		let low = 0,
			high = this.containers.length;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (this.containers[mid].end < start) low = mid + 1;
			else high = mid;
		}
		const result: string[] = [];
		for (let i = low; i < this.containers.length && this.containers[i].start <= end; i++)
			result.push(this.containers[i].key);
		return result;
	}

	private add<K, T>(buckets: Map<K, Set<T>>, key: K, entry: T) {
		let bucket = buckets.get(key);
		if (!bucket) buckets.set(key, (bucket = new Set()));
		bucket.add(entry);
	}

	private removeEntry<K, T>(buckets: Map<K, Set<T>>, key: K, entry: T) {
		const bucket = buckets.get(key);
		bucket?.delete(entry);
		if (!bucket?.size) buckets.delete(key);
	}

	private isExcluded(itemId: string, exclude?: string, extraExclude?: string) {
		return itemId === exclude || (extraExclude !== undefined && itemId === extraExclude);
	}

	/** Invalid imported entries retain diagnostics and remain replaceable by an editable draft. */
	set(itemId: string, item: GeometryItem) {
		const compiled: ItemGeometry = { item, triggers: [], changes: [], failures: [] };
		const trigger = item.trigger;
		try {
			validateTriggerRange(this.document.index, trigger.target);
			compiled.triggers.push({
				itemId,
				trigger,
				containers: this.containersFor(trigger.target),
				...(trigger.target.kind === 'boundary'
					? { breakGroup: boundaryBreakGroup(this.document.index, trigger.target) }
					: {})
			});
		} catch (error) {
			compiled.failures.push(error);
		}
		for (const concession of item.concessions)
			for (const change of concession.changes) {
				try {
					targetContainers(this.document.index, change.target);
					compiled.changes.push({
						itemId,
						change,
						containers: this.containersFor(change.target),
						...(change.target.kind === 'boundary'
							? { breakGroup: boundaryBreakGroup(this.document.index, change.target) }
							: {})
					});
				} catch (error) {
					compiled.failures.push(error);
				}
			}
		this.remove(itemId);
		this.items.set(itemId, compiled);
		for (const entry of compiled.triggers) {
			this.add(this.triggerIds, entry.trigger.id, entry);
			for (const key of entry.containers) this.add(this.triggers, key, entry);
			if (entry.breakGroup !== undefined) this.add(this.boundaryTriggers, entry.breakGroup, entry);
		}
		for (const entry of compiled.changes) {
			for (const key of entry.containers) this.add(this.changes, key, entry);
			if (entry.breakGroup !== undefined) this.add(this.boundaryChanges, entry.breakGroup, entry);
		}
		if (!this.loadingCertified) {
			this.markAffected(compiled);
			this.dirty.add(itemId);
		}
		this.metrics.entriesInserted += compiled.triggers.length + compiled.changes.length;
		this.version++;
	}

	remove(itemId: string) {
		const previous = this.items.get(itemId);
		if (!previous) return;
		if (!this.loadingCertified) this.markAffected(previous);
		for (const entry of previous.triggers) {
			this.removeEntry(this.triggerIds, entry.trigger.id, entry);
			for (const key of entry.containers) this.removeEntry(this.triggers, key, entry);
			if (entry.breakGroup !== undefined)
				this.removeEntry(this.boundaryTriggers, entry.breakGroup, entry);
		}
		for (const entry of previous.changes) {
			for (const key of entry.containers) this.removeEntry(this.changes, key, entry);
			if (entry.breakGroup !== undefined)
				this.removeEntry(this.boundaryChanges, entry.breakGroup, entry);
		}
		this.items.delete(itemId);
		this.failures.delete(itemId);
		this.dirty.delete(itemId);
		this.metrics.entriesRemoved += previous.triggers.length + previous.changes.length;
		this.version++;
	}

	private candidates<T extends { itemId: string }>(
		buckets: Map<string, Set<T>>,
		boundaryBuckets: Map<number, Set<T>>,
		range: SourceTarget,
		exclude?: string,
		extraExclude?: string
	): T[] {
		this.metrics.queries++;
		const candidates = new Set<T>();
		for (const key of this.containersFor(range))
			for (const entry of buckets.get(key) ?? [])
				if (!this.isExcluded(entry.itemId, exclude, extraExclude)) candidates.add(entry);
		if (range.kind === 'boundary') {
			const group = boundaryBreakGroup(this.document.index, range);
			for (const entry of boundaryBuckets.get(group) ?? [])
				if (!this.isExcluded(entry.itemId, exclude, extraExclude)) candidates.add(entry);
		}
		this.metrics.candidatesVisited += candidates.size;
		return [...candidates];
	}

	private triggerCandidates(
		range: SourceTarget,
		exclude?: string,
		extraExclude?: string
	): Trigger[] {
		return this.candidates(this.triggers, this.boundaryTriggers, range, exclude, extraExclude).map(
			(entry) => entry.trigger
		);
	}

	triggersIntersecting(range: SourceTarget, exclude?: string): Trigger[] {
		return this.triggerCandidates(range, exclude).filter((trigger) =>
			triggersIntersect(this.document.index, trigger.target, range)
		);
	}

	/** Each collapsed source break group can be occupied by at most one playbook item. */
	private validateBoundaryOwnership(
		target: SourceTarget,
		exclude?: string,
		extraExclude?: string,
		checkTriggers = true
	) {
		if (target.kind !== 'boundary') return;
		const group = boundaryBreakGroup(this.document.index, target);
		if (checkTriggers) {
			for (const entry of this.boundaryTriggers.get(group) ?? [])
				if (!this.isExcluded(entry.itemId, exclude, extraExclude))
					throw new GeometryError(
						'ambiguous-owner',
						'Structural boundary already has a playbook item'
					);
		}
		for (const entry of this.boundaryChanges.get(group) ?? [])
			if (!this.isExcluded(entry.itemId, exclude, extraExclude))
				throw new GeometryError(
					'ambiguous-owner',
					'Structural boundary already has a playbook item'
				);
	}

	private ownerForChange(
		change: DeepReadonly<ChangeStructure>,
		exclude?: string,
		draft: readonly Trigger[] = []
	) {
		return changeTriggerOwner(
			this.document.index,
			[...this.triggerCandidates(change.target, exclude), ...draft],
			change
		);
	}

	/** Validate the proposed Trigger overlay, never a copied persisted Trigger universe. */
	validateTriggersReplacing(exclude: string | undefined, triggers: readonly Trigger[]) {
		this.refreshValidation();
		for (const [id, failure] of this.failures) {
			if (id === exclude) continue;
			if (exclude === undefined) throw failure;
			// A replacement can repair a relation involving the excluded saved item.
			this.validatePersistedGeometry(id, exclude);
		}
		validateTriggers(this.document.index, triggers);
		for (const trigger of triggers) {
			if ([...(this.triggerIds.get(trigger.id) ?? [])].some((entry) => entry.itemId !== exclude))
				throw new PlaybookValidationError(`Duplicate Trigger ID: ${trigger.id}`);
			const other = this.triggersIntersecting(trigger.target, exclude)[0];
			if (other)
				throw new PlaybookValidationError(`Overlapping Triggers: ${other.id}, ${trigger.id}`);
			this.validateBoundaryOwnership(trigger.target, exclude, undefined, false);
		}
		this.validateOwnershipAfterTriggers(triggers, exclude);
	}

	/** Throws the original boundary/ambiguous-owner diagnostic for affected persisted changes. */
	private validateOwnershipAfterTriggers(triggers: readonly Trigger[], exclude?: string) {
		const affected = new Set(
			triggers.flatMap((trigger) =>
				this.candidates(this.changes, this.boundaryChanges, trigger.target, exclude)
			)
		);
		for (const entry of affected) {
			if (
				triggers.some(
					(trigger) =>
						triggersIntersect(this.document.index, trigger.target, entry.change.target) ||
						changeCrossesBoundaryTrigger(this.document.index, entry.change.target, trigger.target)
				)
			)
				this.ownerForChange(entry.change, exclude, triggers);
		}
	}

	private validateChangesInternal(
		changes: readonly DeepReadonly<ChangeStructure>[],
		draft: readonly Trigger[],
		exclude?: string,
		extraExclude?: string
	) {
		// Item-local conflict order and diagnostic precedence stay in the canonical validator.
		const triggers = [
			...new Set(
				changes.flatMap((change) => this.triggerCandidates(change.target, exclude, extraExclude))
			),
			...draft
		];
		validateChangeGeometry(this.document.index, triggers, changes);
		for (const change of changes) {
			this.validateBoundaryOwnership(change.target, exclude, extraExclude, true);
			if (change.target.kind === 'boundary') {
				for (const trigger of draft)
					if (
						trigger.target.kind === 'boundary' &&
						shareSourceBoundaryBreak(this.document.index, trigger.target, change.target) &&
						trigger.target.afterBlockKey !== change.target.afterBlockKey
					)
						throw new GeometryError(
							'ambiguous-owner',
							'Structural boundary shares an insertion gap with another trigger'
						);
			}
		}
	}

	validateChanges(
		changes: readonly DeepReadonly<ChangeStructure>[],
		exclude?: string,
		draft: readonly Trigger[] = []
	) {
		this.validateChangesInternal(changes, draft, exclude);
	}

	/** Invalidate relations sharing an old/new container, break group, or global Trigger ID. */
	private markAffected(item: ItemGeometry) {
		for (const entry of item.triggers) {
			for (const other of this.triggerIds.get(entry.trigger.id) ?? []) this.dirty.add(other.itemId);
			for (const key of entry.containers) {
				for (const other of this.triggers.get(key) ?? []) this.dirty.add(other.itemId);
				for (const other of this.changes.get(key) ?? []) this.dirty.add(other.itemId);
			}
			if (entry.breakGroup !== undefined) {
				for (const other of this.boundaryTriggers.get(entry.breakGroup) ?? [])
					this.dirty.add(other.itemId);
				for (const other of this.boundaryChanges.get(entry.breakGroup) ?? [])
					this.dirty.add(other.itemId);
			}
		}
		for (const entry of item.changes) {
			if (entry.breakGroup !== undefined) {
				for (const other of this.boundaryTriggers.get(entry.breakGroup) ?? [])
					this.dirty.add(other.itemId);
				for (const other of this.boundaryChanges.get(entry.breakGroup) ?? [])
					this.dirty.add(other.itemId);
			}
		}
	}

	private validatePersistedGeometry(id: string, exclude?: string) {
		const { item, failures } = this.items.get(id)!;
		if (failures.length) throw failures[0];
		validateTriggers(this.document.index, [item.trigger]);
		const trigger = item.trigger;
		if (
			[...(this.triggerIds.get(trigger.id) ?? [])].some(
				(entry) => !this.isExcluded(entry.itemId, id, exclude)
			)
		)
			throw new PlaybookValidationError(`Duplicate Trigger ID: ${trigger.id}`);
		const other = this.candidates(
			this.triggers,
			this.boundaryTriggers,
			trigger.target,
			id,
			exclude
		).find((entry) => triggersIntersect(this.document.index, entry.trigger.target, trigger.target));
		if (other)
			throw new PlaybookValidationError(`Overlapping Triggers: ${other.trigger.id}, ${trigger.id}`);
		this.validateBoundaryOwnership(trigger.target, id, exclude, false);
		for (const concession of item.concessions)
			this.validateChangesInternal(concession.changes, [item.trigger], id, exclude);
	}

	/** Coalesce a snapshot's edits before refreshing persisted relational diagnostics. */
	refreshValidation() {
		for (const id of this.dirty) {
			this.failures.delete(id);
			try {
				this.validatePersistedGeometry(id);
			} catch (error) {
				this.failures.set(id, error);
			}
		}
		this.dirty.clear();
	}

	/** Relational geometry only. Content-bearing callers separately audit real arrays. */
	auditGeometry() {
		this.refreshValidation();
		for (const failure of this.failures.values()) throw failure;
	}

	/** One draft's geometry memo, excluding business copy. No persisted universe is cached. */
	createDraftValidator() {
		let previous = '',
			failure: { diagnostic: unknown } | undefined;
		return (
			exclude: string | undefined,
			item: DeepReadonly<
				Pick<ItemStructure, 'audience'> & Pick<RepInstruction, 'trigger' | 'concessions'>
			>
		) => {
			const facts = playbookStructure(item);
			const key = JSON.stringify([this.version, exclude, playbookGeometryKey(facts)]);
			if (key !== previous) {
				previous = key;
				failure = undefined;
				try {
					this.validateTriggersReplacing(exclude, [item.trigger]);
					for (const concession of facts.concessions)
						this.validateChanges(concession.changes, exclude, [item.trigger]);
				} catch (diagnostic) {
					failure = { diagnostic };
				}
			}
			if (failure) throw failure.diagnostic;
		};
	}
}
