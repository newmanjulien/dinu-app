export type GuideRole = 'admin' | 'rep';

export type GuideIconName =
	| 'file-text'
	| 'book-open'
	| 'users'
	| 'check-circle'
	| 'link'
	| 'chat-circle'
	| 'plugs-connected'
	| 'shield-check'
	| 'sliders';

export type GuideAccent = 'warm' | 'cool' | 'violet';

export type GuideTocItem = Readonly<{
	id: string;
	title: string;
	depth: 2 | 3;
}>;

export type GuideInline =
	| Readonly<{ kind: 'text'; value: string }>
	| Readonly<{ kind: 'emphasis'; children: readonly GuideInline[] }>
	| Readonly<{ kind: 'strike'; children: readonly GuideInline[] }>
	| Readonly<{ kind: 'link'; href: string; children: readonly GuideInline[]; external: boolean }>;

export type GuideBlock =
	| Readonly<{
			kind: 'heading';
			depth: 2 | 3;
			id: string;
			text: string;
			children: readonly GuideInline[];
	  }>
	| Readonly<{ kind: 'paragraph'; children: readonly GuideInline[] }>
	| Readonly<{
			kind: 'figure';
			src: string;
			alt: string;
			wide: boolean;
	  }>
	| Readonly<{
			kind: 'video';
			id: string;
			title: string;
			poster?: string;
			wide: boolean;
	  }>
	| Readonly<{ kind: 'divider' }>;

export type GuideSummary = Readonly<{
	role: GuideRole;
	slug: string;
	title: string;
	description: string;
	order: number;
	heroImage?: string;
	heroAlt?: string;
	accent: GuideAccent;
	icons: readonly [GuideIconName, GuideIconName];
	labels: readonly [string, string];
}>;

export type GuideDocument = GuideSummary &
	Readonly<{
		toc: readonly GuideTocItem[];
		blocks: readonly GuideBlock[];
	}>;
