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
  };
}

router.get('/', async (req, res) => {
  const [rows] = await pool.query(`
    SELECT sq.*,
           COUNT(j.id) AS total_jobs
    FROM search_queries sq
    LEFT JOIN jobs j ON j.query_id = sq.id
    GROUP BY sq.id
    ORDER BY sq.created_at DESC, sq.id DESC
  `);

  res.json(rows.map(formatQuery));
});

router.post('/', async (req, res) => {
  const { label, query_string, time_filter = 'qdr:d', is_active = true } = req.body || {};

  if (!label || !String(label).trim()) {
    return res.status(400).json({ error: 'label is required' });
  }
  if (!query_string || !String(query_string).trim()) {
    return res.status(400).json({ error: 'query_string is required' });
  }

  const [info] = await pool.query(
    `
    INSERT INTO search_queries (label, query_string, time_filter, is_active)
    VALUES (?, ?, ?, ?)
  `,
    [
      String(label).trim(),
      String(query_string).trim(),
      String(time_filter || 'qdr:d').trim(),
      is_active ? 1 : 0,
    ]
  );

  const [rows] = await pool.query(
    'SELECT *, 0 AS total_jobs FROM search_queries WHERE id = ?',
    [info.insertId]
  );

  res.status(201).json(formatQuery(rows[0]));
});

router.patch('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const [existingRows] = await pool.query('SELECT * FROM search_queries WHERE id = ?', [id]);
  const existing = existingRows[0];
  if (!existing) {
    return res.status(404).json({ error: 'Search query not found' });
  }

  const { label, query_string, time_filter, is_active } = req.body || {};

  const nextLabel = label !== undefined ? String(label).trim() : existing.label;
  const nextQueryString =
    query_string !== undefined ? String(query_string).trim() : existing.query_string;
  const nextTimeFilter =
    time_filter !== undefined ? String(time_filter).trim() : existing.time_filter;
  const nextIsActive = is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active;

  if (!nextLabel || !nextQueryString) {
    return res.status(400).json({ error: 'label and query_string cannot be empty' });
  }

  await pool.query(
    `
    UPDATE search_queries
    SET label = ?, query_string = ?, time_filter = ?, is_active = ?
    WHERE id = ?
  `,
    [nextLabel, nextQueryString, nextTimeFilter, nextIsActive, id]
  );

  const [updatedRows] = await pool.query(
    `
    SELECT sq.*, COUNT(j.id) AS total_jobs
    FROM search_queries sq
    LEFT JOIN jobs j ON j.query_id = sq.id
    WHERE sq.id = ?
    GROUP BY sq.id
  `,
    [id]
  );

  res.json(formatQuery(updatedRows[0]));
});

router.delete('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const [info] = await pool.query('DELETE FROM search_queries WHERE id = ?', [id]);
  if (info.affectedRows === 0) {
    return res.status(404).json({ error: 'Search query not found' });
  }
  res.json({ deleted: true, id });
});

router.post('/:id/run', async (req, res) => {
  const id = Number(req.params.id);
  const result = await runQuery(id);
  res.json(result);
});

export default router;
