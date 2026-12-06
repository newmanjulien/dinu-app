import { parseGuideMarkdown } from './markdown';
import type { GuideDocument, GuideRole } from './types';

export * from './types';

const adminRawModules = import.meta.glob<string>('/src/lib/guides/content/admin/*.md', {
	query: '?raw',
	eager: true,
	import: 'default'
});

const repRawModules = import.meta.glob<string>('/src/lib/guides/content/rep/*.md', {
	query: '?raw',
	eager: true,
	import: 'default'
});

function loadRoleGuides(
	modules: Record<string, string>,
	role: GuideRole
): readonly GuideDocument[] {
	const seenSlugs = new Set<string>();
	const parsed = Object.entries(modules).map(([path, raw]) => {
		const guide = parseGuideMarkdown(raw, role, path);
		if (seenSlugs.has(guide.slug)) {
			throw new Error(`Duplicate ${role} guide slug "${guide.slug}" in ${path}.`);
		}
		seenSlugs.add(guide.slug);
		return guide;
	});
	return parsed.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

const guidesByRole: Record<GuideRole, readonly GuideDocument[]> = {
	admin: loadRoleGuides(adminRawModules, 'admin'),
	rep: loadRoleGuides(repRawModules, 'rep')
};

export function getGuidesForRole(role: GuideRole): readonly GuideDocument[] {
	return guidesByRole[role];
}

export function findGuideForRole(role: GuideRole, slug: string): GuideDocument | undefined {
	return guidesByRole[role].find((guide) => guide.slug === slug);
}
