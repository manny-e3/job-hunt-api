import fs from 'fs';
import express from 'express';
import cors from 'cors';
import { env } from './config/env.js';
import { initDb } from './config/db.js';
import queriesRouter from './routes/queries.js';
import jobsRouter from './routes/jobs.js';
import logsRouter from './routes/logs.js';
import cronRouter from './routes/cron.js';
import subscribersRouter from './routes/subscribers.js';
import profileRouter from './routes/profile.js';
import authRouter from './routes/auth.js';
import { requireAuth } from './middleware/auth.js';
import { startCronScheduler } from './jobs/cronScheduler.js';

const app = express();

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || origin === env.clientOrigin || origin.startsWith('chrome-extension://')) {
        return callback(null, true);
      }
      return callback(new Error('Not allowed by CORS'));
    },
  })
);
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, database: 'mysql', timestamp: new Date().toISOString() });
});

app.use('/api/auth', authRouter);
app.use('/api/queries', requireAuth, queriesRouter);
app.use('/api/jobs', requireAuth, jobsRouter);
app.use('/api/logs', requireAuth, logsRouter);
app.use('/api/cron', cronRouter);
app.use('/api/subscribers', requireAuth, subscribersRouter);
app.use('/api/profile', requireAuth, profileRouter);

app.use((err, req, res, next) => {
  const status = err.statusCode || 500;
  console.error(`[API Error] ${req.method} ${req.originalUrl}:`, err.message);
  res.status(status).json({ error: err.message || 'Internal server error' });
});

async function start() {
  await initDb();
  console.log(`Connected to MySQL database "${env.db.database}" at ${env.db.host}:${env.db.port}`);
  if (env.socketPath) {
    if (fs.existsSync(env.socketPath)) {
      fs.unlinkSync(env.socketPath);
    }
    app.listen(env.socketPath, () => {
      try {
        fs.chmodSync(env.socketPath, 0o777);
      } catch (err) {
        console.warn(`Unable to chmod socket ${env.socketPath}:`, err.message);
      }
      console.log(`Job Hunter server listening on Unix socket ${env.socketPath}`);
      startCronScheduler();
    });
  } else {
    app.listen(env.port, () => {
      console.log(`Job Hunter server listening on http://localhost:${env.port}`);
      startCronScheduler();
    });
  }
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
