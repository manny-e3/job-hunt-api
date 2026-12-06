import { Router } from 'express';
import { pool } from '../config/db.js';

const router = Router();
const VALID_STATUSES = new Set(['new', 'saved', 'applied', 'dismissed']);

router.get('/', async (req, res) => {
  const { status, query_id, search } = req.query;
  const conditions = [];
  const params = [];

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
    conditions.push('(j.title LIKE ? OR j.snippet LIKE ?)');
    params.push(term, term);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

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
  const { status } = req.body || {};

  if (!status || !VALID_STATUSES.has(String(status))) {
    return res.status(400).json({
      error: 'status must be one of: new, saved, applied, dismissed',
    });
  }

  const [info] = await pool.query('UPDATE jobs SET status = ? WHERE id = ?', [String(status), id]);
  if (info.affectedRows === 0) {
    return res.status(404).json({ error: 'Job not found' });
  }

  const [rows] = await pool.query(
    `
    SELECT j.*, sq.label AS query_label
    FROM jobs j
    LEFT JOIN search_queries sq ON sq.id = j.query_id
    WHERE j.id = ?
  `,
    [id]
  );

  res.json(rows[0]);
});

export default router;
