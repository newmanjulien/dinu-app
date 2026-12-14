/** Identical addresses on the server and browser; identity is established by the caller. */
export const SAVED_CONTENT_SCHEMA = 21;
export const BUYER_CONTENT_SCHEMA = 3;
export const WORKSPACE_CONTENT_SCHEMA = 10;
export const savedContentDatabase = (deployment: string, profile: string, membership: string) =>
	`dinu:v10:${deployment}:${profile}:${membership}:snapshots`;
export const buyerContentDatabase = (deployment: string) => `dinu:buyer-content:v2:${deployment}`;
export const workspaceContentDatabase = (
	deployment: string,
	profile: string,
	membership: string,
	company: string
) => `dinu:workspace-read:v3:${deployment}:${profile}:${membership}:${company}`;
export const sourceContentKey = (fingerprint: string) => `source:${fingerprint}`;
