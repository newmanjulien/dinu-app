import { v, type Infer } from 'convex/values';
import type { MutationCtx } from '../../_generated/server';
import { buyerTokenCollision, isBuyerCode } from '../../../lib/buyer/token';
import { discussionAnchor } from '../../../lib/discussions/validators';
import { sourceBlock } from '../../../lib/document/source/source-validators';
import { validatePlaybook } from '../../../lib/playbook/audit';
import { templateItem } from '../../../lib/playbook/validators';
import type { TemplateDetailRecord } from '../../../lib/playbook/structure';
import { textPrefix } from '../../../lib/utils/text';
import type { CompanyAccess } from '../../accounts/lib/auth';
import { displayIdentityFor } from '../../buyer/links';
import { createContract } from '../../contracts/contracts';
import { buyerName } from '../../contracts/lib/buyer';
import { markDirectoryBuyerLinkPublished } from '../../contracts/lib/directory';
import { writeDiscussion } from '../../discussions/lib/commands';
import { sellerDiscussionActor } from '../../discussions/lib/service';
import { createAuthoringItem } from '../../playbook/lib/itemRevisions';
import {
	canonicalFingerprint,
	templateSourceIntegrity,
	writeTemplateSourceChunks
} from '../../templates/lib/sourceStorage';
import { saveTemplateVersion } from '../../templates/lib/versionWrites';
import { apiError } from './apiErrors';

export const provisionDemoArgs = {
	account: v.object({
		issuer: v.string(),
		clerkId: v.string(),
		email: v.string(),
		name: v.string(),
		companyName: v.string()
	}),
	blocks: v.array(sourceBlock),
	items: v.array(templateItem),
	contractTitle: v.string(),
	buyerToken: v.string(),
	welcomeThread: v.object({
		anchor: discussionAnchor,
		messages: v.array(v.string())
	})
};

export const provisionDemoResult = v.object({
	profileId: v.id('profiles'),
	companyId: v.id('companies'),
	membershipId: v.id('memberships'),
	templateSourceId: v.id('templateSources'),
	versionId: v.id('templateVersions'),
	contractId: v.id('contracts'),
	buyerToken: v.string()
});

type ProvisionDemoInput = {
	account: Infer<typeof provisionDemoArgs.account>;
	blocks: Infer<typeof provisionDemoArgs.blocks>;
	items: Infer<typeof provisionDemoArgs.items>;
	contractTitle: string;
	buyerToken: string;
	welcomeThread: Infer<typeof provisionDemoArgs.welcomeThread>;
};

export async function provisionDemoAccount(
	ctx: MutationCtx,
	args: ProvisionDemoInput
): Promise<Infer<typeof provisionDemoResult>> {
	const issuer = args.account.issuer.trim().replace(/\/+$/u, '');
	const clerkId = args.account.clerkId.trim();
	const email = args.account.email.trim().toLowerCase();
	const name = textPrefix(args.account.name.trim(), 32);
	const companyName = args.account.companyName.trim();
	const contractTitle = args.contractTitle.trim();

	if (!issuer || !clerkId) throw apiError('VALIDATION', 'Clerk issuer and clerkId are required.');
	if (!email) throw apiError('VALIDATION', 'A rep email is required.');
	if (!name) throw apiError('VALIDATION', 'A rep name is required.');
	if (!companyName || companyName.length > 120)
		throw apiError('VALIDATION', 'Enter a company name of 120 characters or fewer.');
	if (!contractTitle || contractTitle.length > 200)
		throw apiError('VALIDATION', 'Enter a contract title of 200 characters or fewer.');
	if (!isBuyerCode(args.buyerToken))
		throw apiError('VALIDATION', 'Invalid buyer link token.');
	const [welcomeMessage, ...welcomeReplies] = args.welcomeThread.messages;
	if (welcomeMessage === undefined)
		throw apiError('VALIDATION', 'The welcome thread needs at least one message.');

	validatePlaybook(args.blocks, args.items);

	const identity = `${issuer}|${clerkId}`;
	const [existingIdentity, existingEmails, existingToken] = await Promise.all([
		ctx.db
			.query('profiles')
			.withIndex('by_identity', (q) => q.eq('identity', identity))
			.unique(),
		ctx.db
			.query('profiles')
			.withIndex('by_email', (q) => q.eq('email', email))
			.take(16),
		ctx.db
			.query('buyerLinks')
			.withIndex('by_token', (q) => q.eq('token', args.buyerToken))
			.unique()
	]);
	if (existingIdentity)
		throw apiError('CONFLICT', 'A profile already exists for this Clerk identity.');
	if (existingEmails.some((row) => row.deletedAt === undefined))
		throw apiError('CONFLICT', `A profile already exists for email ${email}.`);
	if (existingToken) throw apiError('VALIDATION', buyerTokenCollision);

	// 1. Create profile, company, and owner membership.
	const now = Date.now();
	const profileId = await ctx.db.insert('profiles', {
		identity,
		issuer,
		clerkId,
		email,
		name
	});
	const companyId = await ctx.db.insert('companies', {
		name: companyName,
		hasRepInstructions: false,
		ownerProfileId: profileId,
		approvalEmail: email
	});
	const membershipId = await ctx.db.insert('memberships', {
		profileId,
		companyId,
		role: 'admin',
		setupCompletedAt: now
	});

	// 2. Store template source, chunks, playbook items, and active template version.
	const bootstrapKey = canonicalFingerprint({ blocks: args.blocks, items: args.items });
	const templateSourceId = await ctx.db.insert('templateSources', {
		companyId,
		source: 'seed' as const,
		state: 'active' as const,
		...templateSourceIntegrity(args.blocks),
		bootstrapKey,
		activatedAt: now,
		issues: [],
		blockCount: args.blocks.length,
		chunkCount: 0,
		chunkReadBytes: 0
	});
	const counters = await writeTemplateSourceChunks(ctx, {
		companyId,
		templateSourceId,
		blocks: args.blocks
	});
	await ctx.db.patch('templateSources', templateSourceId, counters);

	const [savedTemplateSource, initialCompany] = await Promise.all([
		ctx.db.get('templateSources', templateSourceId),
		ctx.db.get('companies', companyId)
	]);
	if (!savedTemplateSource || !initialCompany)
		throw new Error('Failed to load newly created company or template source.');

	const liveItems: TemplateDetailRecord[] = [];
	for (const item of args.items) {
		liveItems.push(await createAuthoringItem(ctx, { ...item, companyId }));
	}
	const versionId = await saveTemplateVersion(
		ctx,
		companyId,
		{
			pointer: null,
			templateSource: savedTemplateSource,
			blocks: args.blocks,
			items: liveItems
		},
		initialCompany
	);

	// 3. Create contract and publish buyer link.
	const [profile, company, membership] = await Promise.all([
		ctx.db.get('profiles', profileId),
		ctx.db.get('companies', companyId),
		ctx.db.get('memberships', membershipId)
	]);
	if (!profile || !company || !membership)
		throw new Error('Failed to load newly provisioned account records.');

	const access: CompanyAccess = {
		identity: {
			tokenIdentifier: identity,
			issuer,
			subject: clerkId,
			email,
			emailVerified: true,
			name
		},
		profile,
		membership,
		company,
		companyId,
		membershipId,
		isOwner: true
	};

	const contract = await createContract(ctx, access, contractTitle);
	const concessions: Record<string, string> = {};
	const currentView = {
		templateVersionId: contract.root.templateVersionId,
		title: contract.root.title,
		buyerName: buyerName(contract.root),
		buyerRefreshable: false,
		concessions,
		contentRevision: 1,
		displayIdentity: displayIdentityFor(
			contract.root.templateVersionId,
			concessions,
			contract.root.title
		)
	};
	const buyerLinkId = await ctx.db.insert('buyerLinks', {
		companyId,
		contractId: contract.root._id,
		creatorId: profileId,
		token: args.buyerToken,
		createdAt: Date.now(),
		currentView
	});
	await markDirectoryBuyerLinkPublished(ctx, contract.root._id, args.buyerToken, profileId);

	// 4. Post the rep welcome thread (first message + replies) on the buyer-visible contract.
	const link = (await ctx.db.get('buyerLinks', buyerLinkId))!;
	const actor = sellerDiscussionActor(contract.root, access);
	const context = {
		root: contract.root,
		link,
		view: currentView
	};
	const { threadId } = await writeDiscussion(ctx, context, actor, {
		operationId: 'provision-welcome-1',
		command: {
			kind: 'create',
			anchor: args.welcomeThread.anchor,
			contentRevision: 1,
			text: welcomeMessage
		}
	});
	for (const [index, text] of welcomeReplies.entries()) {
		await writeDiscussion(ctx, context, actor, {
			operationId: `provision-welcome-${index + 2}`,
			command: { kind: 'reply', threadId, text }
		});
	}

	return {
		profileId,
		companyId,
		membershipId,
		templateSourceId,
		versionId,
		contractId: contract.root._id,
		buyerToken: args.buyerToken
	};
}
