import { v, type GenericValidator, type Infer } from 'convex/values';
import { validate } from 'convex-helpers/validators';
import { readTextBody } from '../utils/http-body';
import { discussionCommand } from './validators';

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
