import { ConvexError } from 'convex/values';
import type { ConvexClient } from 'convex/browser';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import type { Id } from '../../../convex/_generated/dataModel';
import { api } from '../../../convex/_generated/api';
import type { ContractEditors } from '$lib/contracts/state/editors.svelte';
import { contractReadiness } from '$lib/contracts/changes';
import { IdempotentAction } from '$lib/contracts/state/idempotent-action.svelte';
import { convexErrorMessage } from '$lib/data/convex-error';
import { type LiveContractMetadata } from '$lib/contracts/saved';
import { waitForRead } from '$lib/data/attempt';
import { buyerPath } from '../urls';

type CaptureArgs = FunctionArgs<typeof api.buyer.links.ensureLatest>;
type CaptureResult = FunctionReturnType<typeof api.buyer.links.ensureLatest>;

/** Permanent-link preparation for copying buyer links. */
export class BuyerLinkController {
	busy = $state<string | null>(null);
	error = $state<string | null>(null);
	private capture = new IdempotentAction<CaptureArgs, CaptureResult>({ cacheResult: true });
	private alive = true;
	constructor(
		private client: Pick<ConvexClient, 'query' | 'action' | 'connectionState'>,
		private editors: Pick<ContractEditors, 'reserveForLink'>,
		private membershipId: Id<'memberships'>,
		private id: Id<'contracts'>,
		private onCopied: (created: boolean) => void,
		private currentToken: () => string | null | undefined = () => undefined,
		private isCurrent: () => boolean = () => true
	) {}
	destroy() {
		this.alive = false;
		this.capture.reset();
	}
	async copy(operationCurrent: () => boolean = () => true) {
		const current = () => this.alive && this.isCurrent() && operationCurrent();
		if (this.busy || !current()) return;
		this.error = null;
		this.busy = 'Checking link…';
		try {
			if (!this.client.connectionState().isWebSocketConnected)
				throw new ConvexError('Reconnect to prepare a link.');
			const args = { membershipId: this.membershipId, id: this.id };
			let existingToken: string | null = null;
			await this.capture.run({
				timeoutMs: 20_000,
				isCurrent: current,
				prepare: async (signal) => {
					const observedToken = this.currentToken();
					if (typeof observedToken === 'string') {
						existingToken = observedToken;
						return null;
					}
					let fetchedState: LiveContractMetadata | null | undefined;
					if (observedToken === undefined) {
						fetchedState = await waitForRead(
							this.client.query(api.contracts.contracts.state, { id: this.id }),
							signal
						);
						if (fetchedState?.buyerLink) {
							existingToken = fetchedState.buyerLink.token;
							return null;
						}
					}
					if (!current()) return null;
					const reservation = this.editors.reserveForLink(this.id);
					try {
						let savedPending = false;
						if (reservation.needsSave) {
							savedPending = true;
							this.busy = 'Saving changes…';
							if (!(await waitForRead(reservation.editor.savePending(), signal)))
								throw new ConvexError('Resolve unsaved changes before continuing.');
						}
						if (!current()) return null;
						if (reservation.needsSave)
							throw new ConvexError('Resolve unsaved changes before continuing.');
						const state =
							reservation.currentState ??
							(!savedPending && fetchedState !== undefined
								? fetchedState
								: await waitForRead(
										this.client.query(api.contracts.contracts.state, { id: this.id }),
										signal
									));
						if (reservation.needsSave)
							throw new ConvexError('Resolve unsaved changes before continuing.');
						if (state?.buyerLink) {
							existingToken = state.buyerLink.token;
							return null;
						}
						if (!state || !contractReadiness(state.concessions, state.workBlock).ready)
							throw new ConvexError(
								'Approve or remove pending concessions before sharing a buyer link.'
							);
						if (!current()) return null;
						return {
							...args,
							operationId: crypto.randomUUID(),
							expectedStateRevision: state.stateRevision
						};
					} finally {
						reservation.release();
					}
				},
				onDispatch: () => {
					this.busy = 'Creating link…';
				},
				invoke: async (captureArgs) => {
					const link = await this.client.action(api.buyer.links.ensureLatest, captureArgs);
					// A confirmed publication invalidates retained rows even if clipboard work
					// fails or this action finishes after the UI's optional deadline.
					return link;
				},
				finish: async (link) => {
					await this.copyToClipboard(link.token, link.created, current);
				}
			});
			if (existingToken && current()) {
				await this.copyToClipboard(existingToken, false, current);
			}
		} catch (error) {
			if (current())
				this.error = convexErrorMessage(error, 'We couldn’t prepare the link. Try again.');
		} finally {
			if (this.alive) this.busy = null;
		}
	}
	private async copyToClipboard(token: string, created: boolean, current: () => boolean) {
		const tokenCurrent = () => {
			const observed = this.currentToken();
			return current() && (typeof observed !== 'string' || observed === token);
		};
		if (!tokenCurrent()) return;
		try {
			await navigator.clipboard.writeText(`${location.origin}${buyerPath(token)}`);
		} catch {
			if (!tokenCurrent()) return;
			throw new ConvexError(
				created
					? 'Link created, but couldn’t copy it. Try again.'
					: 'Couldn’t copy the link. Try again.'
			);
		}
		if (tokenCurrent()) this.onCopied(created);
	}
}
