import cron from 'node-cron';
import { env } from '../config/env.js';
import { pool } from '../config/db.js';
import { runQuery } from '../services/scraperService.js';

let scheduledTask = null;

function getCurrentHourInTimezone(timezone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: 'numeric',
    hour12: false,
  }).formatToParts(new Date());
  const hourPart = parts.find((p) => p.type === 'hour');
  const parsed = Number(hourPart?.value ?? 0);
  return parsed === 24 ? 0 : parsed;
}

function isUserDueForRun(user, currentHour) {
  const freq = user.alert_frequency || 'daily';
  const preferredHour = Number.isInteger(user.alert_hour) ? user.alert_hour : Number(user.alert_hour ?? 8);

  switch (freq) {
    case 'hourly':
      return true;
    case 'every_2h':
      return currentHour % 2 === 0;
    case 'every_6h':
      return currentHour % 6 === 0;
    case 'twice_daily':
      return currentHour === preferredHour || currentHour === (preferredHour + 12) % 24;
    case 'daily':
    default:
      return currentHour === preferredHour;
  }
}

export async function runScheduledTick() {
  const currentHour = getCurrentHourInTimezone(env.cronTimezone);
  const [users] = await pool.query(
    'SELECT id, alert_frequency, alert_hour FROM users ORDER BY id ASC'
  );

  let totalQueries = 0;
  let succeeded = 0;
  let totalNewJobs = 0;

  for (const user of users) {
    if (!isUserDueForRun(user, currentHour)) continue;

    const [queries] = await pool.query(
      'SELECT id FROM search_queries WHERE user_id = ? AND is_active = 1 ORDER BY id ASC',
      [user.id]
    );
    if (queries.length === 0) continue;

    for (const q of queries) {
      totalQueries += 1;
      const outcome = await runQuery(q.id);
      if (outcome.status === 'success') succeeded += 1;
      totalNewJobs += outcome.newJobsAdded || 0;
    }

    await pool.query('UPDATE users SET last_auto_run_at = NOW() WHERE id = ?', [user.id]);
  }

  // Legacy unowned queries (if any) run once daily at 08:00
  if (currentHour === 8) {
    const [legacyQueries] = await pool.query(
      'SELECT id FROM search_queries WHERE user_id IS NULL AND is_active = 1 ORDER BY id ASC'
    );
    for (const q of legacyQueries) {
      totalQueries += 1;
      const outcome = await runQuery(q.id);
      if (outcome.status === 'success') succeeded += 1;
      totalNewJobs += outcome.newJobsAdded || 0;
    }
  }

  return { currentHour, totalQueries, succeeded, totalNewJobs };
}

export function startCronScheduler() {
  scheduledTask = cron.schedule(
    '0 * * * *',
    async () => {
      console.log(`[Cron] Hourly alert check (${new Date().toISOString()})...`);
      try {
        const summary = await runScheduledTick();
        if (summary.totalQueries > 0) {
          console.log(
            `[Cron] Hour ${summary.currentHour}:00 (${env.cronTimezone}) -> ${summary.succeeded}/${summary.totalQueries} queries succeeded, ${summary.totalNewJobs} new jobs added.`
          );
        }
      } catch (err) {
        console.error('[Cron] Unexpected scheduler error:', err);
      }
    },
    {
      timezone: env.cronTimezone,
    }
  );

  console.log(`[Cron] Hourly per-user scheduler active (${env.cronTimezone})`);
  return scheduledTask;
}
