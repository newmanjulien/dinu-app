import { tick } from 'svelte';
import type { SignInFutureResource, SignUpFutureResource } from '@clerk/shared/types';

type ClerkMutationResult = { error: unknown | null };
type SignInEmailCodeFactor = Extract<
	SignInFutureResource['supportedFirstFactors'][number],
	{ strategy: 'email_code' }
>;

export type ClerkEmailCodeAuthController = {
	sendCreateAccountCode(email: string): Promise<void>;
	sendLoginCode(email: string): Promise<void>;
	sendInvitationCode(email: string): Promise<void>;
	acceptCreateAccountTicket(ticket: string): Promise<void>;
	acceptLoginTicket(ticket: string): Promise<void>;
	verifyCode(code: string): Promise<void>;
	resendCode(): Promise<void>;
	reset(): void;
	getErrorMessage(error: unknown): string;
};

type ClerkEmailCodeAuthControllerDeps = {
	getSignIn: () => SignInFutureResource | null;
	getSignUp: () => SignUpFutureResource | null;
	waitForClerkUpdate?: () => Promise<void>;
};

type FlowMode = 'login' | 'createAccount' | 'invitation';
type Attempt =
	| {
			mode: 'login' | 'invitation';
			origin: FlowMode;
			email: string;
			id: string;
			emailAddressId?: string;
			transferReady?: boolean;
	  }
	| {
			mode: 'createAccount';
			origin: FlowMode;
			email: string;
			id: string;
	  };

// Clerk shares its current resources across mounted flows. Drain abandoned requests
// before starting another operation so their responses cannot replace a newer attempt.
let pendingOperation: Promise<void> = Promise.resolve();

export function createClerkEmailCodeAuthController({
	getSignIn,
	getSignUp,
	waitForClerkUpdate = tick
}: ClerkEmailCodeAuthControllerDeps): ClerkEmailCodeAuthController {
	let generation = 0;
	let attempt: Attempt | null = null;

	function reset() {
		generation++;
		attempt = null;
	}

	function check(current: number) {
		if (current !== generation) throw new Error('This authentication attempt was abandoned.');
	}

	function run(operation: (current: number) => Promise<void>) {
		const current = generation;
		const result = pendingOperation.then(() => {
			check(current);
			return operation(current);
		});
		pendingOperation = result.catch(() => {});
		return result;
	}

	async function settle(current: number, result: Promise<ClerkMutationResult>) {
		const completed = await result;
		check(current);
		await waitForClerkUpdate();
		check(current);
		return completed;
	}

	async function mutate(current: number, result: Promise<ClerkMutationResult>) {
		const completed = await settle(current, result);
		throwIfClerkError(completed);
	}

	function requireResource<T extends { readonly id?: string }>(resource: T | null, id?: string): T {
		if (!resource) throw new Error('Clerk is still loading.');
		if (id && resource.id !== id) throw new Error('Start the email verification again.');
		return resource;
	}

	async function startAttempt(current: number, normalized: string, mode: FlowMode) {
		if (mode !== 'createAccount') {
			await mutate(
				current,
				requireResource(getSignIn()).create({
					identifier: normalized,
					...(mode === 'invitation' ? { signUpIfMissing: true } : {})
				})
			);
			const signIn = requireResource(getSignIn());
			const factor =
				mode === 'login' ? signIn.supportedFirstFactors.find(isEmailCodeFactor) : undefined;
			if (mode === 'login' && !factor)
				throw new Error('Email code log-in is not enabled in Clerk.');
			if (!signIn.id) throw new Error('Start the email verification again.');
			const id = signIn.id;
			const emailAddressId = factor?.emailAddressId;
			await mutate(
				current,
				signIn.emailCode.sendCode(emailAddressId ? { emailAddressId } : undefined)
			);
			requireResource(getSignIn(), id);
			attempt = { mode, origin: mode, email: normalized, id, emailAddressId };
		} else {
			await mutate(current, requireResource(getSignUp()).create({ emailAddress: normalized }));
			const signUp = requireResource(getSignUp());
			if (!signUp.id) throw new Error('Start the email verification again.');
			const id = signUp.id;
			await mutate(current, signUp.verifications.sendEmailCode());
			requireResource(getSignUp(), id);
			attempt = { mode, origin: mode, email: normalized, id };
		}
	}

	function begin(email: string, mode: FlowMode) {
		const normalized = email.trim().toLowerCase();
		if (!normalized) return Promise.reject(new Error('Enter your work email.'));
		reset();
		return run((current) => startAttempt(current, normalized, mode));
	}

	function verifyCode(code: string) {
		const normalizedCode = code.trim();
		if (!normalizedCode) return Promise.reject(new Error('Enter your verification code.'));
		return run(async (current) => {
			if (!attempt) throw new Error('Start the email verification again.');
			const currentAttempt = attempt;
			const { mode, origin, email, id } = currentAttempt;
			if (mode !== 'createAccount') {
				const existingSignIn = getSignIn();
				const alreadyTransferable =
					mode === 'invitation' &&
					(Boolean(currentAttempt.transferReady) ||
						(existingSignIn !== null &&
							existingSignIn.id === id &&
							isSignInTransferable(existingSignIn)));
				let verifyError: unknown | null = null;
				if (!alreadyTransferable) {
					const signIn = requireResource(existingSignIn, id);
					if (signIn.status !== 'complete') {
						const completed = await settle(
							current,
							signIn.emailCode.verifyCode({ code: normalizedCode })
						);
						verifyError = completed.error;
					}
				}
				const verified = getSignIn();
				const shouldTransfer =
					mode === 'invitation' &&
					(alreadyTransferable ||
						(verified !== null && verified.id === id && isSignInTransferable(verified)) ||
						isTransferToSignUpError(verifyError));
				if (shouldTransfer) {
					currentAttempt.transferReady = true;
					// Clerk carries the verified email into account creation; no second code or account choice.
					await mutate(current, requireResource(getSignUp()).create({ transfer: true }));
					const signUp = requireResource(getSignUp());
					if (!signUp.id) throw new Error('Start the email verification again.');
					assertSignUpComplete(signUp);
					attempt = { mode: 'createAccount', origin, email, id: signUp.id };
					await mutate(current, signUp.finalize());
					return;
				}
				if (verifyError) throw verifyError;
				const completedSignIn = requireResource(verified, id);
				assertSignInComplete(completedSignIn);
				await mutate(current, completedSignIn.finalize());
			} else {
				const signUp = requireResource(getSignUp(), id);
				if (origin === 'createAccount' && signUp.status !== 'complete')
					await mutate(current, signUp.verifications.verifyEmailCode({ code: normalizedCode }));
				const verified = requireResource(getSignUp(), id);
				assertSignUpComplete(verified);
				await mutate(current, verified.finalize());
			}
		});
	}

	function resendCode() {
		return run(async (current) => {
			if (!attempt) throw new Error('Start the email verification again.');
			if (attempt.mode !== 'createAccount') {
				const signIn = getSignIn();
				if (
					signIn &&
					signIn.id === attempt.id &&
					signIn.status === 'needs_first_factor' &&
					!attempt.transferReady &&
					!isSignInTransferable(signIn)
				) {
					await mutate(
						current,
						signIn.emailCode.sendCode(
							attempt.emailAddressId ? { emailAddressId: attempt.emailAddressId } : undefined
						)
					);
					return;
				}
				await startAttempt(current, attempt.email, attempt.origin);
			} else {
				const signUp = getSignUp();
				if (
					attempt.origin === 'createAccount' &&
					signUp &&
					signUp.id === attempt.id &&
					signUp.status !== 'complete'
				) {
					await mutate(current, signUp.verifications.sendEmailCode());
					return;
				}
				await startAttempt(current, attempt.email, attempt.origin);
			}
		});
	}

	function acceptCreateAccountTicket(ticket: string) {
		reset();
		return run(async (current) => {
			await mutate(current, requireResource(getSignUp()).create({ strategy: 'ticket', ticket }));
			const signUp = requireResource(getSignUp());
			if (signUp.status !== 'complete')
				throw new Error(
					'This invitation could not finish creating your account. Continue with your email address.'
				);
			await mutate(current, signUp.finalize());
		});
	}

	function acceptLoginTicket(ticket: string) {
		reset();
		return run(async (current) => {
			await mutate(current, requireResource(getSignIn()).ticket({ ticket }));
			const signIn = requireResource(getSignIn());
			assertSignInComplete(signIn);
			await mutate(current, signIn.finalize());
		});
	}

	return {
		sendCreateAccountCode: (email) => begin(email, 'createAccount'),
		sendLoginCode: (email) => begin(email, 'login'),
		sendInvitationCode: (email) => begin(email, 'invitation'),
		acceptCreateAccountTicket,
		acceptLoginTicket,
		verifyCode,
		resendCode,
		reset,
		getErrorMessage
	};
}

function throwIfClerkError(result: ClerkMutationResult) {
	if (result.error) {
		throw result.error;
	}
}

function errorRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}
function errorString(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}
function firstClerkError(root: Record<string, unknown> | undefined) {
	return Array.isArray(root?.errors) ? errorRecord(root.errors[0]) : undefined;
}
export function getClerkErrorCode(error: unknown): string | undefined {
	const root = errorRecord(error);
	return errorString(firstClerkError(root)?.code) ?? errorString(root?.code);
}
function getErrorMessage(error: unknown): string {
	const root = errorRecord(error);
	const first = firstClerkError(root);
	return (
		errorString(first?.longMessage) ??
		errorString(first?.message) ??
		errorString(root?.longMessage) ??
		errorString(root?.message) ??
		(error instanceof Error ? error.message : 'Something went wrong.')
	);
}

function describeClerkFields(fields: readonly string[]) {
	return fields.length > 0 ? fields.join(', ') : 'none reported';
}

function assertSignInComplete(signIn: SignInFutureResource) {
	if (signIn.status !== 'complete') {
		throw new Error(`Clerk sign-in is not complete. Current status: ${signIn.status}.`);
	}
}

function assertSignUpComplete(signUp: SignUpFutureResource) {
	if (signUp.status !== 'complete') {
		throw new Error(
			`Clerk sign-up is not complete. Current status: ${signUp.status}. Missing required fields: ${describeClerkFields(signUp.missingFields)}.`
		);
	}
}

function isSignInTransferable(signIn: SignInFutureResource) {
	return signIn.isTransferable || signIn.firstFactorVerification?.status === 'transferable';
}

function isTransferToSignUpError(error: unknown) {
	return getClerkErrorCode(error) === 'sign_up_if_missing_transfer';
}

function isEmailCodeFactor(
	factor: SignInFutureResource['supportedFirstFactors'][number]
): factor is SignInEmailCodeFactor {
	return factor.strategy === 'email_code';
}
