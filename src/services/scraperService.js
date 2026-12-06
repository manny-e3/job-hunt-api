import { pool } from '../config/db.js';
import { searchGoogle } from './serpService.js';
import { notifyNewJobs } from './notifierService.js';

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ashby_jid',
  'gh_src',
  'ref',
  'source',
]);

function normalizeJobUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    const qs = parsed.searchParams.toString();
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.origin}${pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return String(rawUrl || '').trim().replace(/\/+$/, '');
  }
}

function parseKeywords(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
}

function filterResultsBySiteOperator(results, queryString) {
  const match = String(queryString || '').match(/(?:^|\s)(?:site|inurl):([^\s]+)/i);
  if (!match) return results;

  const rawTarget = match[1].replace(/^https?:\/\//i, '').toLowerCase();
  const slashIdx = rawTarget.indexOf('/');
  const expectedHost = (slashIdx >= 0 ? rawTarget.slice(0, slashIdx) : rawTarget).replace(
    /^www\./,
    ''
  );
  const expectedPath = slashIdx >= 0 ? rawTarget.slice(slashIdx) : '';

  if (!expectedHost || !expectedHost.includes('.')) return results;

  return results.filter((job) => {
    try {
      const parsed = new URL(job.url);
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      const hostMatches = host === expectedHost || host.endsWith(`.${expectedHost}`);
      if (!hostMatches) return false;
      if (expectedPath && !parsed.pathname.toLowerCase().startsWith(expectedPath)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  });
}

function extractNegativeTermsFromQuery(queryString = '') {
  const negatives = [];
  const regex = /(?:^|\s)-"([^"]+)"|(?:^|\s)-([^\s"]+)/g;
  let match;
  while ((match = regex.exec(String(queryString))) !== null) {
    const term = (match[1] || match[2] || '').trim().toLowerCase();
    if (term) negatives.push(term);
  }
  return negatives;
}

function filterResultsByKeywords(results, query) {
  const domainFiltered = filterResultsBySiteOperator(results, query.query_string);
  const mustInclude = parseKeywords(query.must_include);
  const excludeKeywords = Array.from(
    new Set([
      ...parseKeywords(query.exclude_keywords),
      ...extractNegativeTermsFromQuery(query.query_string),
    ])
  );

  if (mustInclude.length === 0 && excludeKeywords.length === 0) {
    return domainFiltered;
  }

  return domainFiltered.filter((job) => {
    const haystack = `${job.title || ''} ${job.snippet || ''}`.toLowerCase();
    if (excludeKeywords.some((kw) => haystack.includes(kw))) {
      return false;
    }
    if (mustInclude.length > 0 && !mustInclude.some((kw) => haystack.includes(kw))) {
      return false;
    }
    return true;
  });
}

async function insertJobsAndUpdateLastRun(queryId, userId, results) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const insertedJobs = [];
    for (const job of results) {
      const cleanUrl = normalizeJobUrl(job.url).slice(0, 512);
      const [info] = await conn.query(
        'INSERT IGNORE INTO jobs (user_id, query_id, title, url, snippet) VALUES (?, ?, ?, ?, ?)',
        [userId || null, queryId, job.title.slice(0, 512), cleanUrl, job.snippet]
      );
      if (info.affectedRows > 0) {
        insertedJobs.push({ id: info.insertId, ...job, url: cleanUrl });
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

    const filteredResults = filterResultsByKeywords(results, query);
    const newJobs = await insertJobsAndUpdateLastRun(query.id, query.user_id, filteredResults);
    const [logInfo] = await pool.query(
      'INSERT INTO run_logs (query_id, jobs_found, new_jobs_added, status, error_message) VALUES (?, ?, ?, ?, ?)',
      [query.id, results.length, newJobs.length, 'success', null]
    );
    const log = await getLogById(logInfo.insertId);

    if (newJobs.length > 0) {
      await notifyNewJobs({
        queryId: query.id,
        userId: query.user_id,
        queryLabel: query.label,
        queryString: query.query_string,
        newJobs,
      });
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
