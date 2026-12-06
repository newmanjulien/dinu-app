/** Identical addresses on the server and browser; identity is established by the caller. */
export const SAVED_CONTENT_SCHEMA = 20;
export const BUYER_CONTENT_SCHEMA = 2;
export const WORKSPACE_CONTENT_SCHEMA = 9;
export const savedContentDatabase = (deployment: string, profile: string, membership: string) =>
	`dinu:v9:${deployment}:${profile}:${membership}:snapshots`;
export const buyerContentDatabase = (deployment: string) => `dinu:buyer-content:v1:${deployment}`;
export const workspaceContentDatabase = (
	deployment: string,
	profile: string,
	membership: string,
	company: string
) => `dinu:workspace-read:v2:${deployment}:${profile}:${membership}:${company}`;
export const sourceContentKey = (fingerprint: string) => `source:${fingerprint}`;
