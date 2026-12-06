import type { FunctionReturnType } from 'convex/server';
import type { api } from '../../convex/_generated/api';

type Viewer = FunctionReturnType<typeof api.accounts.accounts.viewer>;

/** Only an initial live null or email-sync result may provision state; a live profile vanishing later is session loss. */
export class AccountPreparation {
	private initializedGeneration = -1;
	private observedProfile = false;
	observe(viewer: Viewer | undefined) {
		if (viewer) this.observedProfile = true;
	}
	hasLostProfile(viewer: Viewer | undefined) {
		return viewer === null && this.observedProfile;
	}
	initialize(viewer: Viewer | undefined, generation: number, initialize: () => Promise<unknown>) {
		this.observe(viewer);
		if (
			viewer === undefined ||
			(viewer && !viewer.needsInitialization) ||
			this.hasLostProfile(viewer) ||
			generation === this.initializedGeneration
		)
			return;
		this.initializedGeneration = generation;
		return initialize();
	}
}
