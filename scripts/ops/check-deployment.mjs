import { createPublicKey, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { parsePublishableKey } from '@clerk/shared/keys';
import { Webhook } from 'svix';

// Both release phases use this production target. Keep local development independent.
const deployment = 'befitting-lyrebird-846';
const appUrl = 'https://app.dinu.co';
const clerkDomain = 'app.dinu.co';
const clerkHost = `clerk.${clerkDomain}`;
const instanceId = 'ins_3LFqe1zQR22UO50Z6le0kuij55b';
const convexUrl = `https://${deployment}.convex.cloud`;
const convexSiteUrl = `https://${deployment}.convex.site`;
const webhookUrl = `${convexSiteUrl}/clerk/webhook`;
const issuer = `https://${clerkHost}`;
const jwksUrl = `${issuer}/.well-known/jwks.json`;
const networkErrorCodes = new Set([
	'ECONNRESET',
	'ECONNREFUSED',
	'ENOTFOUND',
	'EAI_AGAIN',
	'ETIMEDOUT',
	'UND_ERR_CONNECT_TIMEOUT',
	'UND_ERR_HEADERS_TIMEOUT',
	'UND_ERR_BODY_TIMEOUT',
	'UND_ERR_SOCKET'
]);
const phase = process.argv[2];
const phaseTimeoutMs = 60_000;
const deadline = Date.now() + phaseTimeoutMs;
const cancellation = new AbortController();
const phaseSignal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(phaseTimeoutMs)]);

class CheckError extends Error {
	/** @param {string} check @param {string} reason @param {boolean} [retryable] @param {number} [retryAfterMs] */
	constructor(check, reason, retryable = false, retryAfterMs = 0) {
		super(`${check}: ${reason}`);
		this.retryable = retryable;
		this.retryAfterMs = retryAfterMs;
	}
}

/** @param {unknown} condition @param {string} check @param {string} reason @returns {asserts condition} */
function requireValue(condition, check, reason) {
	if (!condition) throw new CheckError(check, reason);
}

/** @param {Record<string,unknown>} environment @param {string} name @param {string} location */
function envValue(environment, name, location) {
	const value = environment[name];
	const check = `${location} ${name}`;
	requireValue(typeof value === 'string' && value.length > 0, check, 'missing value');
	requireValue(value === value.trim(), check, 'remove leading or trailing whitespace');
	return value;
}

/** @param {string|null} value */
function retryAfterMs(value) {
	if (!value) return 0;
	const seconds = Number(value);
	const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
	return Number.isFinite(wait) ? Math.max(0, wait) : 0;
}

/** @param {string} check @param {string} url @param {RequestInit & {expectedStatus?:number;json?:boolean}} [options] */
async function request(check, url, { expectedStatus = 200, json = true, ...init } = {}) {
	for (let attempt = 0; ; attempt++) {
		const signal = AbortSignal.any([phaseSignal, AbortSignal.timeout(15_000)]);
		try {
			const response = await fetch(url, {
				...init,
				redirect: 'error',
				signal
			});
			if (response.status !== expectedStatus) {
				const wait = retryAfterMs(response.headers.get('retry-after'));
				await response.body?.cancel();
				throw new CheckError(
					check,
					`HTTP ${response.status}; expected ${expectedStatus}`,
					response.status === 429 || response.status >= 500,
					wait
				);
			}
			if (!json) {
				await response.body?.cancel();
				return {};
			}
			return object(await response.json());
		} catch (error) {
			let failure = error instanceof CheckError ? error : new CheckError(check, 'request failed');
			if (!(error instanceof CheckError)) {
				// Aborting response-body reads can produce AbortError rather than TimeoutError.
				const timeout = signal.aborted || (error instanceof Error && error.name === 'TimeoutError');
				const errorCode =
					error instanceof Error &&
					error.cause &&
					typeof error.cause === 'object' &&
					'code' in error.cause &&
					typeof error.cause.code === 'string'
						? error.cause.code
						: '';
				const network = networkErrorCodes.has(errorCode);
				let reason = 'request failed';
				if (phaseSignal.aborted) reason = 'phase deadline reached or checks cancelled';
				else if (timeout) reason = 'request timed out';
				else if (network) reason = `network request failed (${errorCode})`;
				else if (error instanceof SyntaxError) reason = 'invalid JSON response';
				failure = new CheckError(check, reason, timeout || network);
			}
			if (!failure.retryable || attempt === 2 || phaseSignal.aborted) throw failure;
			const wait = Math.max(250 * 2 ** attempt, failure.retryAfterMs);
			if (wait >= deadline - Date.now()) {
				failure.message += '; retry delay exceeds remaining phase time';
				throw failure;
			}
			try {
				await delay(wait, undefined, { signal: phaseSignal });
			} catch {
				throw new CheckError(check, 'phase deadline reached or checks cancelled');
			}
		}
	}
}

/** @param {string} deployKey */
async function readConvexEnvironment(deployKey) {
	const result = await request(
		'Convex environment read (requires deployment-key environment read access)',
		`${convexUrl}/api/v1/list_environment_variables`,
		{ headers: { Authorization: `Convex ${deployKey}` } }
	);
	const environment = result.environmentVariables;
	requireValue(
		environment && typeof environment === 'object' && !Array.isArray(environment),
		'Convex environment read',
		'expected an environmentVariables object'
	);
	return object(environment);
}

/** @param {string} check @param {string} path @param {string} secretKey */
function clerkRequest(check, path, secretKey) {
	return request(check, `https://api.clerk.com/v1/${path}`, {
		headers: { Authorization: `Bearer ${secretKey}` }
	});
}

/** @param {string} secretKey @param {string} location */
async function checkInstance(secretKey, location) {
	const check = `${location} Clerk production instance`;
	requireValue(secretKey.startsWith('sk_live_'), check, 'expected a production secret key');
	const instance = await clerkRequest(check, 'instance', secretKey);
	requireValue(
		instance?.id === instanceId && instance.environment_type === 'production',
		check,
		'key must belong to the configured production instance'
	);
}

/** @param {Record<string,unknown>} environment */
function webhookSigner(environment) {
	const secret = envValue(environment, 'CLERK_WEBHOOK_SIGNING_SECRET', 'Convex');
	try {
		return new Webhook(secret);
	} catch {
		throw new CheckError('Convex CLERK_WEBHOOK_SIGNING_SECRET', 'invalid signing secret');
	}
}

/** @param {string} raw */
function parseJwtPublicKey(raw) {
	try {
		return createPublicKey(raw.replace(/\\n/g, '\n')).export({ type: 'spki', format: 'der' });
	} catch {
		throw new CheckError('Vercel CLERK_JWT_KEY', 'invalid PEM public key');
	}
}

/** @param {unknown} value */
function parseJwkPublicKey(value) {
	try {
		return createPublicKey({
			key: /** @type {import('node:crypto').JsonWebKey} */ (object(value)),
			format: 'jwk'
		}).export({ type: 'spki', format: 'der' });
	} catch {
		return null;
	}
}

/** @param {string} deployKey */
async function preflight(deployKey) {
	requireValue(
		envValue(process.env, 'PUBLIC_CONVEX_URL', 'Vercel') === convexUrl,
		'Vercel PUBLIC_CONVEX_URL',
		'must be set to the configured production deployment URL for runtime access'
	);
	if (process.env.PUBLIC_CONVEX_SITE_URL !== undefined) {
		requireValue(
			envValue(process.env, 'PUBLIC_CONVEX_SITE_URL', 'Vercel') === convexSiteUrl,
			'Vercel PUBLIC_CONVEX_SITE_URL',
			'must match the configured production Convex site URL when set'
		);
	}
	const secretKey = envValue(process.env, 'CLERK_SECRET_KEY', 'Vercel');
	const publishableKey = envValue(process.env, 'PUBLIC_CLERK_PUBLISHABLE_KEY', 'Vercel');
	const jwtPublicKey = parseJwtPublicKey(envValue(process.env, 'CLERK_JWT_KEY', 'Vercel'));
	const buyerIngestSecret = envValue(process.env, 'BUYER_LINK_INGEST_SECRET', 'Vercel');
	requireValue(
		publishableKey.startsWith('pk_live_') &&
			parsePublishableKey(publishableKey)?.frontendApi === clerkHost,
		'Clerk publishable key',
		'expected a production key for the configured Clerk host'
	);

	await Promise.all([
		readConvexEnvironment(deployKey).then(async (environment) => {
			const backendSecret = envValue(environment, 'CLERK_SECRET_KEY', 'Convex');
			requireValue(
				envValue(environment, 'CLERK_JWT_ISSUER_DOMAIN', 'Convex') === issuer,
				'Convex Clerk JWT issuer',
				'must match the configured Clerk issuer'
			);
			requireValue(
				envValue(environment, 'APP_URL', 'Convex') === appUrl,
				'Convex application URL',
				'must match the production website origin'
			);
			requireValue(
				envValue(environment, 'BUYER_LINK_INGEST_SECRET', 'Convex') === buyerIngestSecret,
				'Buyer link ingest secret',
				'Vercel and Convex values must match'
			);
			webhookSigner(environment);
			// Different active keys are valid; identical keys need only one instance lookup.
			if (backendSecret !== secretKey) await checkInstance(backendSecret, 'Convex');
		}),
		checkInstance(secretKey, 'Vercel'),
		clerkRequest('Clerk production domain', 'domains', secretKey).then((domains) => {
			requireValue(
				Array.isArray(domains?.data) &&
					domains.data.some((value) => {
						const domain = object(value);
						return domain.name === clerkDomain && domain.frontend_api_url === issuer;
					}),
				'Clerk production domain',
				'website domain and frontend API must match the production target'
			);
		}),
		request('Clerk OpenID discovery', `${issuer}/.well-known/openid-configuration`).then(
			(discovery) => {
				requireValue(
					discovery?.issuer === issuer && discovery?.jwks_uri === jwksUrl,
					'Clerk OpenID discovery',
					'issuer and JWKS URI must match the production target'
				);
			}
		),
		request('Clerk JWKS public key', jwksUrl).then((jwks) => {
			requireValue(
				Array.isArray(jwks?.keys) &&
					jwks.keys.some((key) => parseJwkPublicKey(key)?.equals(jwtPublicKey)),
				'Vercel CLERK_JWT_KEY',
				'must match a signing key published by the production Clerk instance'
			);
		})
	]);
}

/** @param {string} deployKey */
async function smoke(deployKey) {
	const webhook = webhookSigner(await readConvexEnvironment(deployKey));
	const body = JSON.stringify({ type: 'configuration.check' });
	const id = `configuration-check-${randomUUID()}`;
	const timestamp = new Date();
	const headers = {
		'Content-Type': 'application/json',
		'svix-id': id,
		'svix-timestamp': String(Math.floor(timestamp.getTime() / 1000))
	};
	const init = { method: 'POST', body, json: false };
	await Promise.all([
		request('Webhook rejects missing signature', webhookUrl, {
			...init,
			headers: { 'Content-Type': 'application/json' },
			expectedStatus: 400
		}),
		request('Webhook rejects invalid signature', webhookUrl, {
			...init,
			// A well-formed signature for different bytes must fail verification.
			headers: { ...headers, 'svix-signature': webhook.sign(id, timestamp, `${body} `) },
			expectedStatus: 400
		}),
		request('Webhook accepts signed inert event', webhookUrl, {
			...init,
			headers: { ...headers, 'svix-signature': webhook.sign(id, timestamp, body) },
			expectedStatus: 204
		})
	]);
}

try {
	requireValue(
		phase === 'preflight' || phase === 'smoke',
		'Release phase',
		'expected preflight or smoke'
	);
	requireValue(
		process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'production',
		'Vercel environment',
		'checks require a production build'
	);
	const deployKey = envValue(process.env, 'CONVEX_DEPLOY_KEY', 'Vercel');
	requireValue(
		deployKey.startsWith(`prod:${deployment}|`),
		'Convex deployment key',
		'must target the configured production deployment'
	);
	await (phase === 'preflight' ? preflight(deployKey) : smoke(deployKey));
	console.log(`Production ${phase} checks passed.`);
} catch (error) {
	cancellation.abort();
	// Only our own fixed-context errors are safe to log; never print raw errors or responses.
	const reason =
		error instanceof CheckError ? error.message : 'unexpected local error while running checks';
	console.error(`Deployment ${phase === 'smoke' ? 'smoke' : 'preflight'} failed: ${reason}.`);
	if (phase === 'smoke') {
		console.error(
			'Convex has already deployed; Vercel publication is blocked. Repair and rerun the complete release.'
		);
	}
	process.exitCode = 1;
}

/** @param {unknown} value @returns {Record<string,unknown>} */
function object(value) {
	requireValue(
		value && typeof value === 'object' && !Array.isArray(value),
		'Provider response',
		'expected an object'
	);
	return /** @type {Record<string,unknown>} */ (value);
}
