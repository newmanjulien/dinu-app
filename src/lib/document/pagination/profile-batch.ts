import type { PreparedBlock } from './prepare';

/** A scan bound for grouping paragraph bounds into one offscreen DOM layout pass. */
export const PROFILE_LOOKAHEAD_BLOCKS = 20;
const MAX_BATCH_COST = 2048;
export const PROFILE_TRANSACTION_TARGET_MS = 4;

/** Conservative admission feedback; synchronous DOM work itself cannot be preempted. */
export class ProfileBatchBudget {
	#epoch?: string;
	#msPerUnit = 1 / 256;
	#singleTransactions = 0;
	#slow = new WeakSet<PreparedBlock>();
	#costs = new WeakMap<PreparedBlock, number>();

	useEpoch(epoch: string) {
		if (this.#epoch === epoch) return;
		this.#epoch = epoch;
		this.#msPerUnit = 1 / 256;
		this.#singleTransactions = 0;
		this.#slow = new WeakSet();
	}

	cost(block: PreparedBlock): number {
		const cached = this.#costs.get(block);
		if (cached !== undefined) return cached;
		const fragment = block.fragment;
		const textCost = Math.ceil(block.geometryFingerprint.length / 64);
		const cost =
			fragment.type === 'paragraph'
				? 4 + Math.ceil(fragment.tokens.length / 2) + textCost
				: 32 + fragment.rows.length * (8 + (fragment.rows[0]?.length ?? 0) * 4) + textCost;
		this.#costs.set(block, cost);
		return cost;
	}

	eligible(block: PreparedBlock): boolean {
		const fragment = block.fragment;
		return (
			fragment.type === 'paragraph' && !this.#slow.has(block) && this.cost(block) <= MAX_BATCH_COST
		);
	}

	limit(deadline: number): number {
		if (this.#singleTransactions) return 0;
		// Leave room in the caller's slice for pagination and reconciliation.
		const remaining = deadline - performance.now() - 0.5;
		if (!(remaining > 0)) return 0;
		return Math.min(
			MAX_BATCH_COST,
			Math.floor(Math.min(PROFILE_TRANSACTION_TARGET_MS, remaining) / this.#msPerUnit)
		);
	}

	observe(blocks: readonly PreparedBlock[], elapsed: number, completed: boolean) {
		if (this.#singleTransactions) this.#singleTransactions--;
		if (!Number.isFinite(elapsed) || elapsed <= 0) return;
		const cost = blocks.reduce((total, block) => total + this.cost(block), 0);
		const observed = elapsed / cost;
		// Shrink immediately for slower work; grow cautiously only after successful work.
		if (observed > this.#msPerUnit) this.#msPerUnit = observed;
		else if (completed) this.#msPerUnit = this.#msPerUnit * 0.9 + observed * 0.1;
		if (elapsed > PROFILE_TRANSACTION_TARGET_MS) {
			this.#singleTransactions = 4;
			if (blocks.length === 1) this.#slow.add(blocks[0]);
		}
	}
}
