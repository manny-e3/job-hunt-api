import { Router } from 'express';
import { pool } from '../config/db.js';

const router = Router();

router.get('/', async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const [logs] = await pool.query(
    `
    SELECT rl.*, sq.label AS query_label
    FROM run_logs rl
    INNER JOIN search_queries sq ON sq.id = rl.query_id
    WHERE sq.user_id = ?
    ORDER BY rl.executed_at DESC, rl.id DESC
    LIMIT ?
  `,
    [req.user.id, limit]
  );

  res.json(logs);
});

export default router;
