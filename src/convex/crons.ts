import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();
crons.interval('recover due work', { minutes: 10 }, internal.platform.recovery.sweep, {});
crons.interval(
	'expire ephemeral state',
	{ minutes: 15 },
	internal.platform.maintenance.expireEphemeral,
	{}
);
crons.cron('expire daily state', '0 3 * * *', internal.platform.maintenance.expireDaily, {});
crons.cron('reconcile Clerk accounts', '0 5 * * *', internal.accounts.clerk.reconcile, {});
export default crons;
