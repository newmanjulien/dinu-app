import { env } from '$env/dynamic/public';

export function convexSiteUrl(): string | null {
	const raw =
		env.PUBLIC_CONVEX_SITE_URL?.trim() ||
		env.PUBLIC_CONVEX_URL?.trim().replace('.convex.cloud', '.convex.site');
	return raw ? raw.replace(/\/+$/, '') : null;
}
