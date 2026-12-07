import { env } from '../../_generated/server';

export const HUBSPOT_BASE_SCOPES = [
	'oauth',
	'crm.objects.deals.read',
	'crm.objects.companies.read',
	'crm.objects.deals.write',
	'files.read',
	'files.write'
] as const;

export function hubspotRedirectUri(): string | null {
	const raw = env.APP_URL?.trim();
	if (!raw) return null;
	try {
		const url = new URL(raw);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
		return `${url.origin}/api/hubspot/callback`;
	} catch {
		return null;
	}
}

export function hubspotConfigured(): boolean {
	return Boolean(
		env.HUBSPOT_CLIENT_ID?.trim() && env.HUBSPOT_CLIENT_SECRET?.trim() && hubspotRedirectUri()
	);
}
