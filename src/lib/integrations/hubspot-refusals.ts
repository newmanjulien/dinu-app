import { ConvexError } from 'convex/values';

/** Only this durable server refusal proves that an uncertain deal attempt cannot commit later. */
export function isHubSpotDealConflict(error: unknown) {
	return (
		error instanceof ConvexError &&
		error.data !== null &&
		typeof error.data === 'object' &&
		'code' in error.data &&
		error.data.code === 'hubspot-deal-already-linked'
	);
}
export function isHubSpotInstallationRetired(error: unknown) {
	return (
		error instanceof ConvexError &&
		error.data !== null &&
		typeof error.data === 'object' &&
		'code' in error.data &&
		error.data.code === 'hubspot-installation-retired'
	);
}
