import { Router } from 'express';
import { env } from '../config/env.js';
import { runAllActive } from '../services/scraperService.js';

const router = Router();

router.post('/trigger', async (req, res) => {
  const providedSecret = req.get('x-cron-secret');

  if (!env.cronSecret || providedSecret !== env.cronSecret) {
    return res.status(401).json({ error: 'Unauthorized: invalid or missing x-cron-secret' });
  }

  const summary = await runAllActive();
  res.json(summary);
});

export default router;

