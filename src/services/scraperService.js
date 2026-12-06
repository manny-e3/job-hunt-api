import { pool } from '../config/db.js';
import { searchGoogle } from './serpService.js';
import { notifyNewJobs } from './notifierService.js';

async function insertJobsAndUpdateLastRun(queryId, results) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const insertedJobs = [];
    for (const job of results) {
      const [info] = await conn.query(
        'INSERT IGNORE INTO jobs (query_id, title, url, snippet) VALUES (?, ?, ?, ?)',
        [queryId, job.title.slice(0, 512), job.url.slice(0, 512), job.snippet]
      );
      if (info.affectedRows > 0) {
        insertedJobs.push({ id: info.insertId, ...job });
      }
    }

    await conn.query('UPDATE search_queries SET last_run_at = NOW() WHERE id = ?', [queryId]);
    await conn.commit();
    return insertedJobs;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function getLogById(logId) {
  const [rows] = await pool.query(
    `
    SELECT rl.*, sq.label AS query_label
    FROM run_logs rl
    LEFT JOIN search_queries sq ON sq.id = rl.query_id
    WHERE rl.id = ?
  `,
    [logId]
  );
  return rows[0] || null;
}

export async function runQuery(queryId) {
  const [rows] = await pool.query('SELECT * FROM search_queries WHERE id = ?', [queryId]);
  const query = rows[0];

  if (!query) {
    const error = new Error(`Search query ${queryId} not found`);
    error.statusCode = 404;
    throw error;
  }

  try {
    const results = await searchGoogle({
      queryString: query.query_string,
      timeFilter: query.time_filter,
    });

    const newJobs = await insertJobsAndUpdateLastRun(query.id, results);
    const [logInfo] = await pool.query(
      'INSERT INTO run_logs (query_id, jobs_found, new_jobs_added, status, error_message) VALUES (?, ?, ?, ?, ?)',
      [query.id, results.length, newJobs.length, 'success', null]
    );
    const log = await getLogById(logInfo.insertId);

    if (newJobs.length > 0) {
      await notifyNewJobs({ queryLabel: query.label, newJobs });
    }

    return {
      queryId: query.id,
      label: query.label,
      jobsFound: results.length,
      newJobsAdded: newJobs.length,
      status: 'success',
      log,
    };
  } catch (err) {
    await pool.query('UPDATE search_queries SET last_run_at = NOW() WHERE id = ?', [query.id]);
    const [logInfo] = await pool.query(
      'INSERT INTO run_logs (query_id, jobs_found, new_jobs_added, status, error_message) VALUES (?, ?, ?, ?, ?)',
      [query.id, 0, 0, 'failed', err.message]
    );
    const log = await getLogById(logInfo.insertId);

    return {
      queryId: query.id,
      label: query.label,
      jobsFound: 0,
      newJobsAdded: 0,
      status: 'failed',
      error: err.message,
      log,
    };
  }
}

export async function runAllActive() {
  const [activeQueries] = await pool.query(
    'SELECT * FROM search_queries WHERE is_active = 1 ORDER BY id ASC'
  );
  const results = [];

  for (const query of activeQueries) {
    const outcome = await runQuery(query.id);
    results.push(outcome);
  }

  const succeeded = results.filter((r) => r.status === 'success').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const totalNewJobs = results.reduce((sum, r) => sum + r.newJobsAdded, 0);

  return {
    totalQueries: activeQueries.length,
    succeeded,
    failed,
    totalNewJobs,
    results,
  };
}
