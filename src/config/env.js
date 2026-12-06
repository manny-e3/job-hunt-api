import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '..', '..');

dotenv.config({ path: path.join(serverRoot, '.env') });

export const env = {
  port: Number(process.env.PORT) || 5000,
  socketPath: process.env.SOCKET_PATH || '',
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME || 'job_hunter',
  },
  serpProvider: (process.env.SERP_PROVIDER || 'serper').toLowerCase(),
  serperApiKey: process.env.SERPER_API_KEY || '',
  serpapiKey: process.env.SERPAPI_KEY || '',
  cronSchedule: process.env.CRON_SCHEDULE || '0 8 * * *',
  cronTimezone: process.env.CRON_TIMEZONE || 'Africa/Lagos',
  cronSecret: process.env.CRON_SECRET || '',
  jwtSecret: process.env.JWT_SECRET || process.env.CRON_SECRET || 'job-hunter-dev-secret-change-me',
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT) || 587,
    secure: String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.ALERT_EMAIL_FROM || process.env.SMTP_USER || '',
    to: process.env.ALERT_EMAIL_TO || '',
  },
};
