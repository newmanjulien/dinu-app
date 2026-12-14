import { ConvexError, v, type GenericValidator, type Infer } from 'convex/values';
import { validate } from 'convex-helpers/validators';
import type { Id } from '../../convex/_generated/dataModel';
import { waitForRead } from '../data/attempt';
import { readTextBody } from '../utils/http-body';
import { validDiscussionText } from './limits';
import {
	discussionCommand,
	type DiscussionAccess,
	type DiscussionCommand,
	type DiscussionWriteResult
} from './validators';

const discussionViewerPayload = v.object({
	token: v.string()
});

const discussionViewerRequest = v.object({
	kind: v.literal('viewer'),
	token: v.string()
});

const discussionWriteRequest = v.object({
	kind: v.literal('write'),
	token: v.string(),
	operationId: v.string(),
	command: discussionCommand
});

const discussionRequest = v.union(discussionViewerRequest, discussionWriteRequest);

async function readValidatedRequest<V extends GenericValidator>(
	request: Request,
	validator: V,
	maxBytes: number
): Promise<Infer<V> | null> {
	const reader = request.body?.getReader();
	if (!reader) return null;
	try {
		const text = await readTextBody(reader, maxBytes);
		if (text === null) return null;
		const value: unknown = JSON.parse(text);
		return validate(validator, value) ? (value as Infer<V>) : null;
	} catch {
		return null;
	}
}

export function readDiscussionViewerPayload(request: Request) {
	return readValidatedRequest(request, discussionViewerPayload, 4_096);
}

export function readDiscussionWriteRequest(request: Request) {
	return readValidatedRequest(request, discussionWriteRequest, 150_000);
}

export function readDiscussionRequest(request: Request) {
	return readValidatedRequest(request, discussionRequest, 150_000);
}

export type ScopedDiscussionAccess =
	| Extract<DiscussionAccess, { kind: 'buyer' }>
	| (Extract<DiscussionAccess, { kind: 'seller' }> & { membershipId: Id<'memberships'> });

export class DiscussionRequestError extends Error {
	constructor(
		message: string,
		readonly status?: number
	) {
		super(message);
	}
}

export function isDefiniteDiscussionError(error: unknown) {
	if (error instanceof ConvexError) return true;
	if (error instanceof DiscussionRequestError && error.status !== undefined) {
		return (
			error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429
		);
	}
	return false;
}

export async function postBuyerDiscussion(
	path: '/api/buyer/discussions' | '/api/buyer/discussions/viewer',
	body: unknown,
	signal: AbortSignal,
	canDispatch: () => boolean,
	sessionToken?: (signal: AbortSignal) => Promise<string | null>
): Promise<unknown> {
	const requireAccess = () => {
		if (!canDispatch()) throw new Error('The discussion view changed. Reopen it and try again.');
	};
	try {
		requireAccess();
		let token: string | null = null;
		if (sessionToken) {
			try {
				token = await sessionToken(signal);
			} catch {
				token = null;
			}
		}
		signal.throwIfAborted();
		requireAccess();
		const init: RequestInit & { cache?: string } = {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(token ? { Authorization: `Bearer ${token}` } : {})
			},
			credentials: 'same-origin',
			cache: 'no-store',
			body: JSON.stringify(body),
			signal
		};
		const response = await fetch(path, init);
		const result: unknown = await response.json().catch(() => null);
		if (!response.ok)
			throw Object.assign(
				new Error(
					result &&
						typeof result === 'object' &&
						'message' in result &&
						typeof result.message === 'string'
						? result.message
						: 'We couldn’t save this message. Try again.'
				),
				{ status: response.status }
			);
		if (!result || typeof result !== 'object')
			throw new Error('We couldn’t save this message. Try again.');
		return result;
	} catch (error) {
		throw new DiscussionRequestError(
			error instanceof Error ? error.message : 'We couldn’t save this message. Try again.',
			error instanceof Error && 'status' in error && typeof error.status === 'number'
				? error.status
				: undefined
		);
	}
}

export async function sendDiscussionWrite(options: {
	access: ScopedDiscussionAccess;
	command: DiscussionCommand;
	operationId: string;
	canDispatch: () => boolean;
	writeSeller: (args: {
		membershipId: Id<'memberships'>;
		id: Id<'contracts'>;
		operationId: string;
		command: DiscussionCommand;
	}) => Promise<DiscussionWriteResult>;
	sessionToken?: (signal: AbortSignal) => Promise<string | null>;
}): Promise<DiscussionWriteResult & { authorKey?: string }> {
	const { access, command, operationId, canDispatch, writeSeller, sessionToken } = options;
	if (!canDispatch()) throw new Error('The discussion view changed. Reopen it and try again.');
	if (command.kind !== 'delete' && !validDiscussionText(command.text))
		throw new Error('Enter a message of 20,000 characters or fewer.');
	if (access.kind === 'seller') {
		return await waitForRead(
			writeSeller({
				membershipId: access.membershipId,
				id: access.id,
				operationId,
				command
			}),
			AbortSignal.timeout(15_000)
		);
	}
	return (await postBuyerDiscussion(
		'/api/buyer/discussions',
		{
			kind: 'write',
			token: access.token,
			operationId,
			command
		},
		AbortSignal.timeout(15_000),
		canDispatch,
		sessionToken
	)) as DiscussionWriteResult & { authorKey?: string };
}
