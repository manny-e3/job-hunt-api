import express from 'express';
import cors from 'cors';
import { env } from './config/env.js';
import { initDb } from './config/db.js';
import queriesRouter from './routes/queries.js';
import jobsRouter from './routes/jobs.js';
import logsRouter from './routes/logs.js';
import cronRouter from './routes/cron.js';
import { startCronScheduler } from './jobs/cronScheduler.js';

const app = express();

app.use(
  cors({
    origin: env.clientOrigin,
  })
);
app.use(express.json());

app.get('/api/health', (req, res) => {
  res.json({ ok: true, database: 'mysql', timestamp: new Date().toISOString() });
});

app.use('/api/queries', queriesRouter);
app.use('/api/jobs', jobsRouter);
app.use('/api/logs', logsRouter);
app.use('/api/cron', cronRouter);

app.use((err, req, res, next) => {
  const status = err.statusCode || 500;
  console.error(`[API Error] ${req.method} ${req.originalUrl}:`, err.message);
  res.status(status).json({ error: err.message || 'Internal server error' });
});

async function start() {
  await initDb();
  console.log(`Connected to MySQL database "${env.db.database}" at ${env.db.host}:${env.db.port}`);
  app.listen(env.port, () => {
    console.log(`Job Hunter server listening on http://localhost:${env.port}`);
    startCronScheduler();
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
