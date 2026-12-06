import { v } from 'convex/values';
import { issue } from './setupValidators';
import { templateAudience } from '../../../lib/playbook/validators';
import { role } from '../../accounts/lib/permissions';

/** Fresh current authoring/source observation; stored byte facts describe source storage. */
export const templateReadIdentity = v.object({
	profileId: v.id('profiles'),
	membershipId: v.id('memberships'),
	companyId: v.id('companies'),
	role,
	isOwner: v.boolean(),
	audience: templateAudience,
	templateVersionId: v.id('templateVersions'),
	versionMutability: v.union(v.literal('mutable'), v.literal('frozen')),
	templateSourceId: v.id('templateSources'),
	templateSourceFingerprint: v.string(),
	authoringGeneration: v.number(),
	structuralGeneration: v.number(),
	blockCount: v.number(),
	chunkCount: v.number(),
	blocksJsonBytes: v.number(),
	chunkReadBytes: v.number()
});

const common = v.object({
	companyId: v.id('companies'),
	fingerprint: v.string(),
	issues: v.array(issue),
	blockCount: v.number(),
	chunkCount: v.number(),
	blocksJsonBytes: v.number(),
	chunkReadBytes: v.number()
});
const docx = common.extend({
	source: v.literal('docx'),
	originalFileId: v.id('_storage'),
	filename: v.string(),
	fileHash: v.string(),
	parserVersion: v.string(),
	uploaderId: v.id('profiles'),
	uploadedAt: v.number()
});
const seed = common.extend({
	source: v.literal('seed'),
	bootstrapKey: v.string(),
	activatedAt: v.number()
});

export const storedTemplateSource = v.union(
	docx.extend({
		state: v.literal('pending'),
		expiresAt: v.number()
	}),
	docx.extend({
		state: v.literal('active'),
		activatedAt: v.number()
	}),
	docx.extend({
		state: v.literal('deleting'),
		expiresAt: v.number()
	}),
	seed.extend({ state: v.literal('active') })
);
