import { v } from 'convex/values';
import { sourceBlock } from '../../../lib/document/source/source-validators';
import { historicalItem } from '../../playbook/lib/validators';

/** Parent/source facts only; source bytes are exact canonical UTF-8 JSON array bytes. */
export const frozenVersionIdentity = v.object({
	templateVersionId: v.id('templateVersions'),
	templateSourceId: v.id('templateSources'),
	templateSourceFingerprint: v.string(),
	versionAuthoringGeneration: v.number(),
	versionStructuralGeneration: v.number(),
	blockCount: v.number(),
	itemCount: v.number(),
	blocksJsonBytes: v.number()
});

export const templateContent = v.object({
	blockCount: v.number(),
	itemCount: v.number(),
	blocks: v.array(sourceBlock),
	items: v.array(historicalItem)
});
