import type { FunctionReturnType } from 'convex/server';
import type { api } from '../../convex/_generated/api';
import type { StartupContent } from '$lib/data/startup/content';
import { canonicalJson } from '$lib/utils/canonical-json';

export type BuyerPageContext = Extract<
	FunctionReturnType<typeof api.buyer.links.pageContext>,
	{ status: 'current' }
>;
export type BuyerStartup = FunctionReturnType<typeof api.buyer.links.routeBootstrap>;
export type BuyerReadIdentity = NonNullable<
	FunctionReturnType<typeof api.buyer.links.routeContent>
>['identity'];
export type BuyerStartupContent = StartupContent<
	BuyerReadIdentity,
	NonNullable<FunctionReturnType<typeof api.buyer.links.routeContent>>['content']
>;
export type BuyerStartupStreams = {
	bootstrap?: Promise<BuyerStartup | null> | null;
	content?: Promise<BuyerStartupContent | null> | null;
};

/** Compare the state projection only, even when a document also carries blocks/explanations. */
export function sameBuyerDisplayState(
	expected: BuyerReadIdentity['displayState'],
	actual: BuyerReadIdentity['displayState']
) {
	return (
		expected.status === actual.status &&
		expected.companyName === actual.companyName &&
		expected.buyerName === actual.buyerName &&
		expected.buyerRefreshable === actual.buyerRefreshable &&
		expected.templateVersionId === actual.templateVersionId &&
		expected.title === actual.title &&
		expected.contentRevision === actual.contentRevision &&
		expected.displayIdentity === actual.displayIdentity &&
		canonicalJson(expected.concessions) === canonicalJson(actual.concessions) &&
		canonicalJson(expected.appliedOverlays) === canonicalJson(actual.appliedOverlays)
	);
}

/**
 * Compare immutable token/company/frozen-version/source witnesses only — decoupled from mutable
 * `displayState` so concurrent concession approvals or renames do not discard valid template prose.
 */
export function sameBuyerReadIdentity(expected: BuyerReadIdentity, actual: BuyerReadIdentity) {
	return (
		expected.token === actual.token &&
		expected.companyId === actual.companyId &&
		expected.templateVersionId === actual.templateVersionId &&
		expected.templateSourceId === actual.templateSourceId &&
		expected.templateSourceFingerprint === actual.templateSourceFingerprint &&
		expected.versionAuthoringGeneration === actual.versionAuthoringGeneration &&
		expected.versionStructuralGeneration === actual.versionStructuralGeneration &&
		expected.blockCount === actual.blockCount &&
		expected.itemCount === actual.itemCount &&
		expected.blocksJsonBytes === actual.blocksJsonBytes
	);
}
