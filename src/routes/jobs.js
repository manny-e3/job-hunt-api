import { Router } from 'express';
import { pool } from '../config/db.js';

const router = Router();
const VALID_STATUSES = new Set(['new', 'saved', 'applied', 'dismissed']);

function normalizeBaseUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return String(rawUrl || '').trim().replace(/\/+$/, '');
  }
}

async function getOrCreateExtensionQueryId(userId) {
  const [rows] = await pool.query(
    "SELECT id FROM search_queries WHERE user_id = ? AND label = 'Saved via Extension' LIMIT 1",
    [userId]
  );
  if (rows.length > 0) return rows[0].id;

  const [info] = await pool.query(
    "INSERT INTO search_queries (user_id, label, query_string, time_filter, is_active) VALUES (?, 'Saved via Extension', 'chrome-extension://manual-save', '', 0)",
    [userId]
  );
  return info.insertId;
}

router.get('/', async (req, res) => {
  const { status, query_id, search } = req.query;
  const conditions = ['j.user_id = ?'];
  const params = [req.user.id];

  if (status && status !== 'all') {
    if (!VALID_STATUSES.has(String(status))) {
      return res.status(400).json({ error: `Invalid status "${status}"` });
    }
    conditions.push('j.status = ?');
    params.push(String(status));
  }

  if (query_id && query_id !== 'all') {
    const parsedId = Number(query_id);
    if (!Number.isInteger(parsedId)) {
      return res.status(400).json({ error: 'Invalid query_id' });
    }
    conditions.push('j.query_id = ?');
    params.push(parsedId);
  }

  if (search && String(search).trim()) {
    const term = `%${String(search).trim()}%`;
    conditions.push('(j.title LIKE ? OR j.snippet LIKE ? OR j.notes LIKE ?)');
    params.push(term, term, term);
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  const [jobs] = await pool.query(
    `
    SELECT j.*, sq.label AS query_label
    FROM jobs j
    LEFT JOIN search_queries sq ON sq.id = j.query_id
    ${whereClause}
    ORDER BY j.found_at DESC, j.id DESC
  `,
    params
  );

  res.json(jobs);
});

router.patch('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const { status, notes } = req.body || {};

  if (status === undefined && notes === undefined) {
    return res.status(400).json({ error: 'Provide status or notes to update' });
  }

  if (status !== undefined && !VALID_STATUSES.has(String(status))) {
    return res.status(400).json({
      error: 'status must be one of: new, saved, applied, dismissed',
    });
  }

  const sets = [];
  const params = [];

  if (status !== undefined) {
    sets.push('status = ?');
    params.push(String(status));
    if (String(status) === 'applied') {
      sets.push('applied_at = COALESCE(applied_at, NOW())');
    }
  }

  if (notes !== undefined) {
    sets.push('notes = ?');
    params.push(notes ? String(notes).trim() : null);
  }

  params.push(id, req.user.id);
  const [info] = await pool.query(
    `UPDATE jobs SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`,
    params
  );
  if (info.affectedRows === 0) {
    return res.status(404).json({ error: 'Job not found' });
  }

  const [rows] = await pool.query(
    `
    SELECT j.*, sq.label AS query_label
    FROM jobs j
    LEFT JOIN search_queries sq ON sq.id = j.query_id
    WHERE j.id = ? AND j.user_id = ?
  `,
    [id, req.user.id]
  );

  res.json(rows[0]);
});

router.post('/save-external', async (req, res) => {
  const { url, title, snippet = '', status = 'saved' } = req.body || {};
  const rawUrl = url ? String(url).trim() : '';
  if (!rawUrl) {
    return res.status(400).json({ error: 'url is required' });
  }
  if (!VALID_STATUSES.has(String(status))) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  const baseUrl = normalizeBaseUrl(rawUrl);
  const [existing] = await pool.query(
    "SELECT id FROM jobs WHERE user_id = ? AND (url = ? OR TRIM(TRAILING '/' FROM SUBSTRING_INDEX(url, '?', 1)) = ?) LIMIT 1",
    [req.user.id, rawUrl, baseUrl]
  );

  if (existing.length > 0) {
    const jobId = existing[0].id;
    await pool.query(
      `UPDATE jobs SET status = ?, applied_at = ${
        status === 'applied' ? 'COALESCE(applied_at, NOW())' : 'applied_at'
      } WHERE id = ? AND user_id = ?`,
      [status, jobId, req.user.id]
    );
    const [rows] = await pool.query('SELECT * FROM jobs WHERE id = ?', [jobId]);
    return res.json({ created: false, job: rows[0] });
  }

  const queryId = await getOrCreateExtensionQueryId(req.user.id);
  const cleanTitle = (title ? String(title).trim() : '') || baseUrl;
  const appliedAt = status === 'applied' ? new Date() : null;

  const [info] = await pool.query(
    'INSERT INTO jobs (user_id, query_id, title, url, snippet, status, applied_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      req.user.id,
      queryId,
      cleanTitle.slice(0, 512),
      baseUrl.slice(0, 512),
      String(snippet || ''),
      status,
      appliedAt,
    ]
  );

  const [rows] = await pool.query('SELECT * FROM jobs WHERE id = ?', [info.insertId]);
  res.status(201).json({ created: true, job: rows[0] });
});

router.post('/mark-applied', async (req, res) => {
  const rawUrl = req.body?.url ? String(req.body.url).trim() : '';
  const title = req.body?.title ? String(req.body.title).trim() : '';
  if (!rawUrl) {
    return res.status(400).json({ error: 'url is required' });
  }

  const baseUrl = normalizeBaseUrl(rawUrl);
  const [info] = await pool.query(
    `
    UPDATE jobs
    SET status = 'applied', applied_at = COALESCE(applied_at, NOW())
    WHERE user_id = ? AND (url = ? OR TRIM(TRAILING '/' FROM SUBSTRING_INDEX(url, '?', 1)) = ?)
  `,
    [req.user.id, rawUrl, baseUrl]
  );

  if (info.affectedRows === 0 && title) {
    const queryId = await getOrCreateExtensionQueryId(req.user.id);
    await pool.query(
      'INSERT INTO jobs (user_id, query_id, title, url, snippet, status, applied_at) VALUES (?, ?, ?, ?, ?, ?, NOW())',
      [req.user.id, queryId, title.slice(0, 512), baseUrl.slice(0, 512), '', 'applied']
    );
    return res.json({ matched: true, created: true, updated: 1 });
  }

  res.json({
    matched: info.affectedRows > 0,
    created: false,
    updated: info.changedRows || 0,
  });
});

export default router;
