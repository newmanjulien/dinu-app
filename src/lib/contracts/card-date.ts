// Shared by all mounted cards; keep the existing locale and local time-zone policy.
const createdDate = new Intl.DateTimeFormat('en', {
	month: 'short',
	day: 'numeric',
	year: 'numeric'
});

export const formatCardDate = (createdAt: number) => createdDate.format(createdAt);
