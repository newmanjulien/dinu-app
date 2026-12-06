import type { TemplateAudience, TemplateItemId } from './model';
import type { DeepReadonly } from '../utils/immutable';
import { semanticTemplateItem } from './content';
import type { ConvexClient } from 'convex/browser';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import { ConvexError } from 'convex/values';
import { convexErrorMessage } from '../data/convex-error';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';

export type SaveRequest = Omit<
	FunctionArgs<typeof api.playbook.items.saveTemplateItem>,
	'membershipId'
>;
export type Operation =
	| { kind: 'save'; request: SaveRequest }
	| { kind: 'delete'; id: TemplateItemId; expectedContentRevision: number };
export type SaveResult =
	| FunctionReturnType<typeof api.playbook.items.saveTemplateItem>
	| FunctionReturnType<typeof api.playbook.items.deleteTemplateItem>
	| { status: 'rejected'; message: string };
export type SaveTransport = (operation: DeepReadonly<Operation>) => Promise<SaveResult>;
export const convexSaveTransport =
	(
		client: Pick<ConvexClient, 'mutation'>,
		membershipId: Id<'memberships'>,
		audience: TemplateAudience
	): SaveTransport =>
	async (operation) => {
		try {
			const result = await (operation.kind === 'save'
				? client.mutation(api.playbook.items.saveTemplateItem, {
						...operation.request,
						item: semanticTemplateItem(operation.request.item),
						membershipId
					})
				: client.mutation(api.playbook.items.deleteTemplateItem, {
						membershipId,
						audience,
						id: operation.id,
						expectedContentRevision: operation.expectedContentRevision
					}));
			return result;
		} catch (error) {
			if (error instanceof ConvexError) {
				const message = convexErrorMessage(error, '');
				if (message) return { status: 'rejected', message };
			}
			throw error;
		}
	};
