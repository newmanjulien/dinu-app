import { randomBytes } from 'node:crypto';
import { convexToJson, jsonToConvex } from 'convex/values';
import { createServer } from 'vite';
import { configuredEnvFrom } from './convex-env.mjs';
import { demoRepEmail, loadProvisionBundle } from './provision/bundle.mjs';
import { buildProvisionPayload } from './provision/anchors.mjs';

const BUYER_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const BUYER_CODE_LENGTH = 13;
const BUYER_TOKEN_COLLISION = 'Buyer link code collision.';
const EMAIL_PROFILE_CONFLICT = 'A profile already exists for email';
const MAX_EMAIL_ATTEMPTS = 20;

/** @param {string[]} argv */
function parseCliArgs(argv) {
	/** @type {string | undefined} */
	let bundleDir;
	/** @type {string | undefined} */
	let originOverride;
	let dryRun = false;
	let prod = false;

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--dry-run') {
			dryRun = true;
		} else if (arg === '--prod') {
			prod = true;
		} else if (arg === '--origin') {
			originOverride = argv[i + 1];
			if (!originOverride || originOverride.startsWith('--')) {
				throw new Error('Expected a URL after --origin.');
			}
			i += 1;
		} else if (arg.startsWith('--')) {
			throw new Error(`Unknown option: ${arg}`);
		} else if (!bundleDir) {
			bundleDir = arg;
		} else {
			throw new Error(`Unexpected extra argument: ${arg}`);
		}
	}

	if (!bundleDir) {
		throw new Error(
			'Usage: npm run ops:provision-demo -- <bundle-dir> [--dry-run] [--prod] [--origin <url>]'
		);
	}

	return { bundleDir, dryRun, prod, originOverride };
}

/** Generate a cryptographically random 13-char buyer token matching src/lib/buyer/token.ts. */
function generateBuyerToken() {
	const limit = 256 - (256 % BUYER_CODE_ALPHABET.length);
	let token = '';
	while (token.length < BUYER_CODE_LENGTH) {
		const bytes = randomBytes(32);
		for (const byte of bytes) {
			if (byte < limit) {
				token += BUYER_CODE_ALPHABET[byte % BUYER_CODE_ALPHABET.length];
				if (token.length === BUYER_CODE_LENGTH) break;
			}
		}
	}
	return token;
}

/**
 * Validate blocks, playbook items, and comment anchors locally using the app's canonical engines.
 * @param {ReturnType<typeof buildProvisionPayload>} payload
 */
async function validatePayloadLocally(payload) {
	const server = await createServer({
		server: { middlewareMode: true },
		appType: 'custom',
		logLevel: 'error'
	});
	try {
		const [
			{ validatePlaybook },
			{ DocumentCompositionEngine },
			{ anchorPassage, validDiscussionAnchor },
			{ validDiscussionText }
		] = await Promise.all([
			/** @type {Promise<typeof import('../../src/lib/playbook/audit.ts')>} */ (
				server.ssrLoadModule('/src/lib/playbook/audit.ts')
			),
			/** @type {Promise<typeof import('../../src/lib/document/compose/compose.ts')>} */ (
				server.ssrLoadModule('/src/lib/document/compose/compose.ts')
			),
			/** @type {Promise<typeof import('../../src/lib/discussions/anchors.ts')>} */ (
				server.ssrLoadModule('/src/lib/discussions/anchors.ts')
			),
			/** @type {Promise<typeof import('../../src/lib/discussions/limits.ts')>} */ (
				server.ssrLoadModule('/src/lib/discussions/limits.ts')
			)
		]);
		validatePlaybook(payload.blocks, payload.items);

		if (payload.comments.length > 0) {
			const engine = new DocumentCompositionEngine(payload.blocks);
			const resolved = [
				...engine.compose({
					items: [],
					activeConcessions: {},
					view: 'effective'
				})
			];
			for (const comment of payload.comments) {
				if (!validDiscussionAnchor(comment.anchor)) {
					throw new Error(
						`comments.md [${comment.label}]: invalid comment anchor (quote must be non-empty and <= 20,000 characters).`
					);
				}
				if (!validDiscussionText(comment.text)) {
					throw new Error(
						`comments.md [${comment.label}]: comment text must be non-empty and <= 20,000 characters.`
					);
				}
				if (!anchorPassage(resolved, comment.anchor, true)) {
					throw new Error(
						`comments.md [${comment.label}]: quote cannot be anchored as a discussion passage (avoid quotes spanning tables or non-text boundaries).`
					);
				}
			}
		}
	} finally {
		await server.close();
	}
}

/**
 * Validate Convex, Clerk, and app origin environment variables for a live run.
 * @param {{ prod: boolean; originOverride?: string }} options
 */
async function resolveRuntimeConfig({ prod, originOverride }) {
	const envFile = prod ? '.env.prod.local' : '.env.local';
	const env = await configuredEnvFrom(
		envFile,
		'PUBLIC_CONVEX_URL',
		'CONVEX_DEPLOYMENT',
		'CONVEX_DEPLOY_KEY',
		'CONVEX_SELF_HOSTED_ADMIN_KEY',
		'CLERK_SECRET_KEY',
		'CLERK_JWT_ISSUER_DOMAIN',
		'APP_URL',
		'PUBLIC_APP_URL'
	);

	const deployKeyPrefix = env.CONVEX_DEPLOY_KEY?.split('|')[0];
	const deployment = env.CONVEX_DEPLOYMENT ?? deployKeyPrefix;
	const match = deployment?.match(/^(dev|local|prod):([^:]+)$/u);
	if (!match) {
		throw new Error(
			`Configure CONVEX_DEPLOY_KEY (e.g. prod:<name>|...) or CONVEX_DEPLOYMENT in ${envFile} or the shell environment.`
		);
	}
	const [, kind, name] = match;
	const url =
		env.PUBLIC_CONVEX_URL ?? (kind === 'local' ? undefined : `https://${name}.convex.cloud`);
	if (!url) {
		throw new Error(`Configure PUBLIC_CONVEX_URL in ${envFile} or the shell environment.`);
	}
	if (kind === 'prod' && !prod) {
		throw new Error(
			`Refusing to write to production deployment (${deployment}) without explicit --prod flag.`
		);
	}
	if (kind !== 'prod' && prod) {
		throw new Error(
			`--prod was specified, but CONVEX_DEPLOYMENT is "${deployment}" (not a prod:* deployment).`
		);
	}

	const target = new URL(url);
	const isLocal = ['127.0.0.1', 'localhost'].includes(target.hostname);
	if (
		target.username ||
		target.password ||
		target.search ||
		target.hash ||
		target.pathname !== '/' ||
		(kind === 'local'
			? !isLocal || !['http:', 'https:'].includes(target.protocol)
			: target.protocol !== 'https:' || target.port || target.hostname !== `${name}.convex.cloud`)
	) {
		throw new Error('PUBLIC_CONVEX_URL does not match CONVEX_DEPLOYMENT. No operation was run.');
	}

	const convexKey = kind === 'local' ? env.CONVEX_SELF_HOSTED_ADMIN_KEY : env.CONVEX_DEPLOY_KEY;
	const keyParts = (convexKey ?? '').split('|');
	if (
		!convexKey ||
		(kind !== 'local' &&
			(keyParts.length !== 2 || keyParts[0] !== `${kind}:${name}` || !keyParts[1]))
	) {
		throw new Error(
			kind === 'local'
				? 'Configure CONVEX_SELF_HOSTED_ADMIN_KEY for the local Convex deployment.'
				: `Configure a CONVEX_DEPLOY_KEY matching ${deployment}.`
		);
	}

	const clerkSecretKey = env.CLERK_SECRET_KEY?.trim();
	const clerkIssuer = env.CLERK_JWT_ISSUER_DOMAIN?.trim().replace(/\/+$/u, '');
	if (!clerkSecretKey) throw new Error('Configure CLERK_SECRET_KEY to create the Clerk account.');
	if (prod && clerkSecretKey.startsWith('sk_test_')) {
		throw new Error(
			'Refusing to run --prod with a test CLERK_SECRET_KEY (sk_test_*). Provide the production sk_live_* key.'
		);
	}
	if (!prod && clerkSecretKey.startsWith('sk_live_')) {
		throw new Error(
			'Refusing to run against dev/local with a live CLERK_SECRET_KEY (sk_live_*). Provide a test sk_test_* key.'
		);
	}
	if (!clerkIssuer)
		throw new Error('Configure CLERK_JWT_ISSUER_DOMAIN to link the Clerk identity.');

	const rawOrigin = originOverride ?? env.APP_URL ?? env.PUBLIC_APP_URL;
	if (!rawOrigin) {
		throw new Error('Configure APP_URL (or pass --origin https://...) to build the buyer link.');
	}
	const appOrigin = new URL(rawOrigin).origin;

	return {
		deployment,
		convexOrigin: target.origin,
		convexKey,
		clerkSecretKey,
		clerkIssuer,
		appOrigin
	};
}

/**
 * Create a passwordless Clerk user via Clerk Backend API.
 * @param {{ clerkSecretKey: string; email: string; name: string }} params
 * @returns {Promise<{ id: string } | null>} null when the email is already taken in Clerk.
 */
async function createClerkUser({ clerkSecretKey, email, name }) {
	const parts = name.trim().split(/\s+/u).filter(Boolean);
	const firstName = parts[0] ?? name.trim();
	const lastName = parts.slice(1).join(' ');

	const response = await fetch('https://api.clerk.com/v1/users', {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${clerkSecretKey}`,
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({
			email_address: [email],
			first_name: firstName,
			...(lastName ? { last_name: lastName } : {}),
			skip_password_requirement: true
		}),
		signal: AbortSignal.timeout(30_000)
	});

	const body = /** @type {unknown} */ (await response.json().catch(() => null));
	if (!response.ok) {
		const errors =
			body && typeof body === 'object' && 'errors' in body && Array.isArray(body.errors)
				? body.errors
				: [];
		if (
			errors.some(
				(err) =>
					err && typeof err === 'object' && 'code' in err && err.code === 'form_identifier_exists'
			)
		)
			return null;
		const detail =
			errors.length > 0
				? errors
						.map((err) =>
							err && typeof err === 'object' && 'long_message' in err
								? String(err.long_message)
								: JSON.stringify(err)
						)
						.join('; ')
				: `HTTP ${response.status}`;
		throw new Error(`Clerk user creation failed: ${detail}`);
	}

	if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') {
		throw new Error('Clerk user creation returned an unexpected response.');
	}
	return { id: body.id };
}

/**
 * Best-effort cleanup if Convex provisioning fails after Clerk user creation.
 * @param {{ clerkSecretKey: string; userId: string }} params
 */
async function deleteClerkUser({ clerkSecretKey, userId }) {
	const response = await fetch(`https://api.clerk.com/v1/users/${encodeURIComponent(userId)}`, {
		method: 'DELETE',
		headers: { Authorization: `Bearer ${clerkSecretKey}` },
		signal: AbortSignal.timeout(15_000)
	});
	if (!response.ok) {
		console.error(
			`Warning: failed to roll back Clerk user ${userId} (HTTP ${response.status}). Delete it manually in Clerk.`
		);
	}
}

/**
 * Call platform/operator:provisionDemo over Convex's HTTP mutation protocol.
 * @param {{ convexOrigin: string; convexKey: string }} target
 * @param {import('./operator-types').ProvisionDemoArgs} args
 * @returns {Promise<import('./operator-types').ProvisionDemoResult>}
 */
async function callProvisionDemo(target, args) {
	const response = await fetch(`${target.convexOrigin}/api/mutation`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Convex ${target.convexKey}`
		},
		body: JSON.stringify({
			path: 'platform/operator:provisionDemo',
			format: 'convex_encoded_json',
			args: [convexToJson(args)]
		}),
		redirect: 'error',
		signal: AbortSignal.timeout(60_000)
	});

	if (!response.ok && response.status !== 605) {
		throw new Error(`platform/operator:provisionDemo failed: HTTP ${response.status}.`);
	}
	const result = /** @type {unknown} */ (await response.json());
	if (!result || typeof result !== 'object' || Array.isArray(result) || !('status' in result)) {
		throw new Error('platform/operator:provisionDemo returned an invalid response.');
	}
	if (result.status === 'error') {
		const message =
			'errorMessage' in result && typeof result.errorMessage === 'string'
				? result.errorMessage
				: 'Unknown error';
		throw new Error(`platform/operator:provisionDemo failed: ${message}`);
	}
	if (!response.ok || result.status !== 'success' || !('value' in result)) {
		throw new Error('platform/operator:provisionDemo returned an invalid response.');
	}
	return /** @type {import('./operator-types').ProvisionDemoResult} */ (
		jsonToConvex(/** @type {import('convex/values').JSONValue} */ (result.value))
	);
}

const cli = parseCliArgs(process.argv.slice(2));
const bundle = await loadProvisionBundle(cli.bundleDir);
const payload = buildProvisionPayload(bundle);
await validatePayloadLocally(payload);

const buyerGuidanceCount = payload.items.filter((item) => item.audience === 'buyer').length;

if (cli.dryRun) {
	console.log('DRY RUN OK — local parsing, quote matching, and playbook validation passed.');
	console.log(`  Company:         ${payload.account.companyName}`);
	console.log(
		`  Rep:             ${payload.account.repName} <${demoRepEmail(payload.account.companyName)}> (or the next free <name>N@ address)`
	);
	console.log(`  Contract Title:  ${payload.account.contractTitle}`);
	console.log(`  Contract Blocks: ${payload.blocks.length}`);
	console.log(`  Rep Instruction: 1 (auto-attached to # Title)`);
	console.log(`  Buyer Guidance:  ${buyerGuidanceCount}`);
	console.log(`  Rep Comments:    ${payload.comments.length}`);
	for (const comment of payload.comments) console.log(`    "${comment.text}"`);
	process.exit(0);
}

const config = await resolveRuntimeConfig({ prod: cli.prod, originOverride: cli.originOverride });
console.log(
	`Provisioning demo account on ${config.deployment} (${config.appOrigin}) for ${payload.account.companyName}...`
);

/**
 * Provision with one generated email, retrying buyer-token collisions.
 * Rolls back the Clerk user on failure. Returns null when the email is already used in Convex.
 * @param {string} email
 * @param {{ id: string }} clerkUser
 * @returns {Promise<import('./operator-types').ProvisionDemoResult | null>}
 */
async function provisionWithEmail(email, clerkUser) {
	try {
		for (let attempt = 1; ; attempt += 1) {
			try {
				return await callProvisionDemo(config, {
					account: {
						issuer: config.clerkIssuer,
						clerkId: clerkUser.id,
						email,
						name: payload.account.repName,
						companyName: payload.account.companyName
					},
					blocks: payload.blocks,
					items: payload.items,
					contractTitle: payload.account.contractTitle,
					buyerToken: generateBuyerToken(),
					comments: payload.comments.map(({ anchor, text }) => ({ anchor, text }))
				});
			} catch (error) {
				const isCollision = error instanceof Error && error.message.includes(BUYER_TOKEN_COLLISION);
				if (isCollision && attempt < 3) continue;
				throw error;
			}
		}
	} catch (error) {
		await deleteClerkUser({ clerkSecretKey: config.clerkSecretKey, userId: clerkUser.id });
		if (error instanceof Error && error.message.includes(EMAIL_PROFILE_CONFLICT)) return null;
		throw error;
	}
}

/** @type {{ email: string; clerkUser: { id: string }; provisioned: import('./operator-types').ProvisionDemoResult } | null} */
let result = null;
for (let attempt = 1; attempt <= MAX_EMAIL_ATTEMPTS && !result; attempt += 1) {
	const email = demoRepEmail(payload.account.companyName, attempt);
	const clerkUser = await createClerkUser({
		clerkSecretKey: config.clerkSecretKey,
		email,
		name: payload.account.repName
	});
	if (!clerkUser) continue;
	const provisioned = await provisionWithEmail(email, clerkUser);
	if (provisioned) result = { email, clerkUser, provisioned };
}
if (!result) {
	throw new Error(
		`No free rep email found after ${MAX_EMAIL_ATTEMPTS} attempts (${demoRepEmail(payload.account.companyName)} through ${demoRepEmail(payload.account.companyName, MAX_EMAIL_ATTEMPTS)}).`
	);
}
const { email, clerkUser, provisioned } = result;

const buyerUrl = `${config.appOrigin}/${provisioned.buyerToken}`;
console.log('');
console.log('Provisioning complete!');
console.log(`  Buyer Link:    ${buyerUrl}`);
console.log(`  Clerk User ID: ${clerkUser.id}`);
console.log(`  Company ID:    ${provisioned.companyId}`);
console.log(`  Contract ID:   ${provisioned.contractId}`);
console.log(`  Rep Email:     ${email}`);
