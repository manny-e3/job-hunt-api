import cron from 'node-cron';
import { env } from '../config/env.js';
import { runAllActive } from '../services/scraperService.js';

let scheduledTask = null;

export function startCronScheduler() {
  if (!cron.validate(env.cronSchedule)) {
    console.error(`Invalid CRON_SCHEDULE "${env.cronSchedule}". Daily scheduler disabled.`);
    return null;
  }

  scheduledTask = cron.schedule(
    env.cronSchedule,
    async () => {
      console.log(`[Cron] Running scheduled job scrape (${new Date().toISOString()})...`);
      try {
        const summary = await runAllActive();
        console.log(
          `[Cron] Completed: ${summary.succeeded}/${summary.totalQueries} queries succeeded, ${summary.totalNewJobs} new jobs added.`
        );
      } catch (err) {
        console.error('[Cron] Unexpected scheduler error:', err);
      }
    },
    {
      timezone: env.cronTimezone,
    }
  );

  console.log(`[Cron] Scheduled "${env.cronSchedule}" (${env.cronTimezone})`);
  return scheduledTask;
}

