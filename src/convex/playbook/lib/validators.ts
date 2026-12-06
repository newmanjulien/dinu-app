import { v } from 'convex/values';
import { sourceTarget } from '../../../lib/document/source/source-validators';
import {
	repInstruction,
	buyerExplanation,
	templateAudience,
	trigger
} from '../../../lib/playbook/validators';
export {
	concession,
	contractChange,
	instructions,
	repInstruction,
	trigger
} from '../../../lib/playbook/validators';

export const authoringSourceIdentity = v.object({
	templateSourceId: v.union(v.id('templateSources'), v.null()),
	templateSourceFingerprint: v.string()
});
export const authoringWatermark = authoringSourceIdentity.extend({
	authoringGeneration: v.number(),
	structuralGeneration: v.number()
});
const structureItem = v.object({
	_id: v.id('playbookItems'),
	_creationTime: v.number(),
	companyId: v.id('companies'),
	contentRevision: v.number(),
	renderKey: v.string(),
	audience: templateAudience,
	trigger,
	concessions: v.array(
		v.object({
			id: v.string(),
			changes: v.array(
				v.object({ target: sourceTarget, paragraphBreaks: v.number(), meaningful: v.boolean() })
			)
		})
	)
});
/** Shared live/server projection; hydrated rule bodies retain independent reads. */
export const currentStructureView = authoringWatermark.extend({
	ready: v.boolean(),
	items: v.array(structureItem)
});

// Historical identity describes the original item, never the transport operation.
const historicalFields = {
	_id: v.id('playbookItems'),
	_creationTime: v.number(),
	companyId: v.id('companies'),
	contentRevision: v.number()
};

export const historicalRepItem = repInstruction.extend(historicalFields);
export const historicalBuyerItem = buyerExplanation.extend(historicalFields);
export const historicalItem = v.union(historicalRepItem, historicalBuyerItem);

/** Mutable business head; replay identity is absent or complete. */
const detailFields = {
	currentRevisionId: v.id('playbookItemRevisions'),
	lastOperation: v.optional(v.object({ id: v.string(), callerId: v.id('profiles') })),
	renderKey: v.string()
};
export const hydratedTemplateItem = v.union(
	historicalRepItem.extend(detailFields),
	historicalBuyerItem.extend(detailFields)
);
export const itemHeadFields = {
	companyId: v.id('companies'),
	createdAt: v.number(),
	contentRevision: v.number(),
	currentRevisionId: v.id('playbookItemRevisions'),
	lastOperation: v.optional(v.object({ id: v.string(), callerId: v.id('profiles') }))
};
export const storedTemplateItem = v.object({
	...itemHeadFields,
	audience: templateAudience,
	renderKey: v.string(),
	structure: v.bytes()
});
