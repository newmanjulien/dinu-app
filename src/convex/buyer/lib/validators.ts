import { v } from 'convex/values';
import { sourceBlock } from '../../../lib/document/source/source-validators';
import { contractChange, textTrigger, trigger } from '../../../lib/playbook/validators';
import { frozenVersionIdentity } from '../../templates/lib/validators';
import { immutableContentWire } from '../../platform/lib/contentOmission';

/** Small derived pointer, auto-synced when 0 pending & 0 rejected concessions. */
export const buyerCurrentView = v.object({
	templateVersionId: v.id('templateVersions'),
	title: v.string(),
	buyerName: v.union(v.string(), v.null()),
	buyerRefreshable: v.boolean(),
	concessions: v.record(v.id('playbookItems'), v.string()),
	contentRevision: v.number(),
	displayIdentity: v.string()
});

export const buyerLink = v.object({
	companyId: v.id('companies'),
	contractId: v.id('contracts'),
	creatorId: v.id('profiles'),
	token: v.string(),
	createdAt: v.number(),
	currentView: v.union(buyerCurrentView, v.null())
});

export const buyerExplanation = v.object({
	itemId: v.id('playbookItems'),
	trigger: textTrigger,
	explanation: v.string()
});

/** Only applied concession changes — never unapplied alternatives or internal rep notes. */
export const appliedOverlay = v.object({
	itemId: v.id('playbookItems'),
	trigger,
	concessions: v.array(
		v.object({
			id: v.string(),
			changes: v.array(contractChange)
		})
	)
});

/** Immutable template payload fetched once per templateVersionId on a buyer link. */
export const buyerTemplateContent = v.object({
	templateVersionId: v.id('templateVersions'),
	blocks: v.array(sourceBlock),
	explanations: v.array(buyerExplanation)
});
export const buyerContentWire = immutableContentWire(buyerTemplateContent.omit('blocks'));

/** Small reactive state pushed to a buyer link when title or approved concessions change. */
export const currentBuyerDocumentState = v.object({
	kind: v.literal('current'),
	companyName: v.string(),
	buyerName: v.union(v.string(), v.null()),
	buyerRefreshable: v.boolean(),
	templateVersionId: v.id('templateVersions'),
	title: v.string(),
	contentRevision: v.number(),
	displayIdentity: v.string(),
	concessions: v.record(v.id('playbookItems'), v.string()),
	appliedOverlays: v.array(appliedOverlay)
});

export const buyerDocumentState = v.union(
	v.object({ kind: v.literal('unavailable') }),
	currentBuyerDocumentState
);

/** Actual token-authorized opening, complete display state and captured immutable source. */
export const buyerReadIdentity = frozenVersionIdentity.extend({
	token: v.string(),
	companyId: v.id('companies'),
	displayState: currentBuyerDocumentState
});

/** One authorized acquisition for a buyer Word download. */
export const buyerDownloadSnapshot = v.union(
	v.object({
		kind: v.literal('ready'),
		companyId: v.id('companies'),
		title: v.string(),
		blocks: v.array(sourceBlock),
		concessions: v.record(v.id('playbookItems'), v.string()),
		appliedOverlays: v.array(appliedOverlay)
	}),
	v.object({
		kind: v.literal('too-large'),
		companyId: v.id('companies'),
		templateVersionId: v.id('templateVersions'),
		title: v.string(),
		concessions: v.record(v.id('playbookItems'), v.string()),
		appliedOverlays: v.array(appliedOverlay)
	})
);

export const linkCapture = v.object({
	id: v.id('buyerLinks'),
	token: v.string(),
	createdAt: v.number(),
	created: v.boolean()
});
