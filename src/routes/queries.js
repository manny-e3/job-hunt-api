import { Router } from 'express';
import { pool } from '../config/db.js';
import { runQuery } from '../services/scraperService.js';

const router = Router();

function formatQuery(row) {
  if (!row) return null;
  return {
    ...row,
    is_active: Boolean(row.is_active),
    total_jobs: Number(row.total_jobs || 0),
    subscriber_count: Number(row.subscriber_count || 0),
  };
}

router.get('/', async (req, res) => {
  const [rows] = await pool.query(
    `
    SELECT sq.*,
           COUNT(DISTINCT j.id) AS total_jobs,
           COUNT(DISTINCT subq.subscriber_id) AS subscriber_count
    FROM search_queries sq
    LEFT JOIN jobs j ON j.query_id = sq.id
    LEFT JOIN subscriber_queries subq ON subq.query_id = sq.id
    WHERE sq.user_id = ?
    GROUP BY sq.id
    ORDER BY sq.created_at DESC, sq.id DESC
  `,
    [req.user.id]
  );

  res.json(rows.map(formatQuery));
});

router.post('/', async (req, res) => {
  const {
    label,
    query_string,
    time_filter = 'qdr:d',
    is_active = true,
    must_include = null,
    exclude_keywords = null,
  } = req.body || {};

  if (!label || !String(label).trim()) {
    return res.status(400).json({ error: 'label is required' });
  }
  if (!query_string || !String(query_string).trim()) {
    return res.status(400).json({ error: 'query_string is required' });
  }

  const [info] = await pool.query(
    `
    INSERT INTO search_queries (user_id, label, query_string, time_filter, is_active, must_include, exclude_keywords)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `,
    [
      req.user.id,
      String(label).trim(),
      String(query_string).trim(),
      String(time_filter || 'qdr:d').trim(),
      is_active ? 1 : 0,
      must_include ? String(must_include).trim() : null,
      exclude_keywords ? String(exclude_keywords).trim() : null,
    ]
  );

  const [rows] = await pool.query(
    'SELECT *, 0 AS total_jobs, 0 AS subscriber_count FROM search_queries WHERE id = ?',
    [info.insertId]
  );

  res.status(201).json(formatQuery(rows[0]));
});

router.post('/bulk', async (req, res) => {
  const items = Array.isArray(req.body?.queries) ? req.body.queries : [];
  if (items.length === 0) {
    return res.status(400).json({ error: 'queries array is required' });
  }

  const created = [];
  for (const item of items) {
    const label = String(item?.label || '').trim();
    const queryString = String(item?.query_string || '').trim();
    if (!label || !queryString) continue;

    const [info] = await pool.query(
      `
      INSERT INTO search_queries (user_id, label, query_string, time_filter, is_active, must_include, exclude_keywords)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
      [
        req.user.id,
        label,
        queryString,
        String(item?.time_filter ?? 'qdr:d').trim(),
        item?.is_active !== false ? 1 : 0,
        item?.must_include ? String(item.must_include).trim() : null,
        item?.exclude_keywords ? String(item.exclude_keywords).trim() : null,
      ]
    );
    const [rows] = await pool.query(
      'SELECT *, 0 AS total_jobs, 0 AS subscriber_count FROM search_queries WHERE id = ?',
      [info.insertId]
    );
    created.push(formatQuery(rows[0]));
  }

  res.status(201).json(created);
});

router.patch('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const [existingRows] = await pool.query(
    'SELECT * FROM search_queries WHERE id = ? AND user_id = ?',
    [id, req.user.id]
  );
  const existing = existingRows[0];
  if (!existing) {
    return res.status(404).json({ error: 'Search query not found' });
  }

  const { label, query_string, time_filter, is_active, must_include, exclude_keywords } =
    req.body || {};

  const nextLabel = label !== undefined ? String(label).trim() : existing.label;
  const nextQueryString =
    query_string !== undefined ? String(query_string).trim() : existing.query_string;
  const nextTimeFilter =
    time_filter !== undefined ? String(time_filter).trim() : existing.time_filter;
  const nextIsActive = is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active;
  const nextMustInclude =
    must_include !== undefined
      ? must_include
        ? String(must_include).trim()
        : null
      : existing.must_include;
  const nextExcludeKeywords =
    exclude_keywords !== undefined
      ? exclude_keywords
        ? String(exclude_keywords).trim()
        : null
      : existing.exclude_keywords;

  if (!nextLabel || !nextQueryString) {
    return res.status(400).json({ error: 'label and query_string cannot be empty' });
  }

  await pool.query(
    `
    UPDATE search_queries
    SET label = ?, query_string = ?, time_filter = ?, is_active = ?, must_include = ?, exclude_keywords = ?
    WHERE id = ? AND user_id = ?
  `,
    [
      nextLabel,
      nextQueryString,
      nextTimeFilter,
      nextIsActive,
      nextMustInclude,
      nextExcludeKeywords,
      id,
      req.user.id,
    ]
  );

  const [updatedRows] = await pool.query(
    `
    SELECT sq.*,
           COUNT(DISTINCT j.id) AS total_jobs,
           COUNT(DISTINCT subq.subscriber_id) AS subscriber_count
    FROM search_queries sq
    LEFT JOIN jobs j ON j.query_id = sq.id
    LEFT JOIN subscriber_queries subq ON subq.query_id = sq.id
    WHERE sq.id = ? AND sq.user_id = ?
    GROUP BY sq.id
  `,
    [id, req.user.id]
  );

  res.json(formatQuery(updatedRows[0]));
});

router.delete('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const [info] = await pool.query('DELETE FROM search_queries WHERE id = ? AND user_id = ?', [
    id,
    req.user.id,
  ]);
  if (info.affectedRows === 0) {
    return res.status(404).json({ error: 'Search query not found' });
  }
  res.json({ deleted: true, id });
});

router.post('/run-all', async (req, res) => {
  const [activeQueries] = await pool.query(
    'SELECT id FROM search_queries WHERE user_id = ? AND is_active = 1 ORDER BY id ASC',
    [req.user.id]
  );

  const results = [];
  for (const query of activeQueries) {
    const outcome = await runQuery(query.id);
    results.push(outcome);
  }

  const succeeded = results.filter((r) => r.status === 'success').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const totalNewJobs = results.reduce((sum, r) => sum + r.newJobsAdded, 0);

  res.json({
    totalQueries: activeQueries.length,
    succeeded,
    failed,
    totalNewJobs,
    results,
  });
});

router.post('/:id/run', async (req, res) => {
  const id = Number(req.params.id);
  const [rows] = await pool.query('SELECT id FROM search_queries WHERE id = ? AND user_id = ?', [
    id,
    req.user.id,
  ]);
  if (rows.length === 0) {
    return res.status(404).json({ error: 'Search query not found' });
  }
  const result = await runQuery(id);
  res.json(result);
});

export default router;
