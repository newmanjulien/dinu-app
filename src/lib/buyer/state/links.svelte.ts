import { ConvexError } from 'convex/values';
import type { ConvexClient } from 'convex/browser';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import type { Id } from '../../../convex/_generated/dataModel';
import { api } from '../../../convex/_generated/api';
import type { ContractStore } from '$lib/contracts/state/contract-store.svelte';
import { contractReadiness } from '$lib/contracts/changes';
import { IdempotentAction } from '$lib/contracts/state/idempotent-action.svelte';
import { apiErrorMessage } from '$lib/data/convex-error';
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
		private editors: Pick<ContractStore, 'reserveForLink'>,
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
		// Synchronous clipboard fast path when the token is already known (preserves Safari user activation).
		const immediateToken = this.currentToken();
		if (typeof immediateToken === 'string') {
			this.busy = 'Checking link…';
			try {
				await this.copyToClipboard(immediateToken, false, current);
			} catch (error) {
				if (current())
					this.error = apiErrorMessage(error, 'We couldn’t prepare the link. Try again.');
			} finally {
				if (this.alive) this.busy = null;
			}
			return;
		}
		this.busy = 'Checking link…';
		const canAsyncClipboard =
			typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function';
		let resolveUrl!: (blob: Blob) => void;
		let rejectUrl!: (error: unknown) => void;
		let clipboardWrite: Promise<void> | undefined;
		if (canAsyncClipboard) {
			try {
				const blobPromise = new Promise<Blob>((resolve, reject) => {
					resolveUrl = resolve;
					rejectUrl = reject;
				});
				// Prevent unhandled rejection when link creation fails before clipboard reads the blob.
				blobPromise.catch(() => {});
				clipboardWrite = navigator.clipboard.write([
					new ClipboardItem({ 'text/plain': blobPromise })
				]);
				clipboardWrite.catch(() => {});
			} catch {
				clipboardWrite = undefined;
			}
		}
		let resolvedLink: { token: string; created: boolean } | undefined;
		try {
			if (!this.client.connectionState().isWebSocketConnected)
				throw new ConvexError('Reconnect to prepare a link.');
			const args = { membershipId: this.membershipId, contractId: this.id };
			await this.capture.run({
				timeoutMs: 20_000,
				isCurrent: current,
				prepare: async (signal) => {
					const observedToken = this.currentToken();
					if (typeof observedToken === 'string') {
						resolvedLink = { token: observedToken, created: false };
						return null;
					}
					let fetchedState: LiveContractMetadata | null | undefined;
					if (observedToken === undefined) {
						fetchedState = await waitForRead(
							this.client.query(api.contracts.contracts.state, { contractId: this.id }),
							signal
						);
						if (fetchedState?.buyerLink) {
							resolvedLink = { token: fetchedState.buyerLink.token, created: false };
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
						const persisted = reservation.editor.persistence;
						const state =
							reservation.currentState ??
							(savedPending && persisted && !reservation.editor.isDeleted
								? {
										concessions: persisted.confirmed.concessions,
										stateRevision: persisted.confirmed.stateRevision,
										workBlock: persisted.workBlock,
										buyerLink: reservation.editor.buyerLink ?? null
									}
								: !savedPending && fetchedState !== undefined
									? fetchedState
									: await waitForRead(
											this.client.query(api.contracts.contracts.state, { contractId: this.id }),
											signal
										));
						if (reservation.needsSave)
							throw new ConvexError('Resolve unsaved changes before continuing.');
						if (state?.buyerLink) {
							resolvedLink = { token: state.buyerLink.token, created: false };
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
					resolvedLink = { token: link.token, created: link.created };
				}
			});
			if (!resolvedLink || !current()) {
				rejectUrl?.(new Error('Link operation retired.'));
				return;
			}
			const { token, created } = resolvedLink;
			if (clipboardWrite) {
				const tokenCurrent = () => {
					const observed = this.currentToken();
					return current() && (typeof observed !== 'string' || observed === token);
				};
				if (!tokenCurrent()) {
					rejectUrl(new Error('Link operation retired.'));
					return;
				}
				resolveUrl(new Blob([`${location.origin}${buyerPath(token)}`], { type: 'text/plain' }));
				try {
					await clipboardWrite;
				} catch {
					if (!tokenCurrent()) return;
					throw new ConvexError(
						created
							? 'Link created, but couldn’t copy it. Try again.'
							: 'Couldn’t copy the link. Try again.'
					);
				}
				if (tokenCurrent()) this.onCopied(created);
			} else {
				await this.copyToClipboard(token, created, current);
			}
		} catch (error) {
			rejectUrl?.(error);
			if (current())
				this.error = apiErrorMessage(error, 'We couldn’t prepare the link. Try again.');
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
