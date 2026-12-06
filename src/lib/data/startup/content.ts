/** Route-specific identity includes the opening, authority and exact source/version witnesses.
 * Consumers must match all of it against their current opening before using content.
 */
export type StartupContent<Identity extends object, Content> = {
	readonly identity: Identity;
	readonly content: Content;
};
