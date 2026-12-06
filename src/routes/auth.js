import crypto from 'node:crypto';
import { Router } from 'express';
import { pool } from '../config/db.js';
import { env } from '../config/env.js';
import { hashPassword, requireAuth, signToken, verifyPassword } from '../middleware/auth.js';
import { sendPasswordResetEmail } from '../services/notifierService.js';

const router = Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_FREQUENCIES = new Set(['hourly', 'every_2h', 'every_6h', 'twice_daily', 'daily']);

function formatUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    telegram_chat_id: row.telegram_chat_id || '',
    alerts_enabled: Boolean(row.alerts_enabled),
    alert_frequency: row.alert_frequency || 'daily',
    alert_hour: Number.isInteger(row.alert_hour) ? row.alert_hour : Number(row.alert_hour ?? 8),
    created_at: row.created_at,
  };
}

router.post('/register', async (req, res) => {
  const { name, email, password, telegram_chat_id = '' } = req.body || {};

  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const rawPassword = String(password || '');

  if (!cleanName) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (!EMAIL_RE.test(cleanEmail)) {
    return res.status(400).json({ error: 'Valid email address is required' });
  }
  if (rawPassword.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }

  const [existing] = await pool.query('SELECT id FROM users WHERE email = ? LIMIT 1', [cleanEmail]);
  if (existing.length > 0) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }

  const passwordHash = hashPassword(rawPassword);
  const cleanTelegram = String(telegram_chat_id || '').trim() || null;

  const conn = await pool.getConnection();
  let userId;
  try {
    await conn.beginTransaction();
    const [info] = await conn.query(
      'INSERT INTO users (name, email, password_hash, telegram_chat_id, alerts_enabled) VALUES (?, ?, ?, ?, 1)',
      [cleanName, cleanEmail, passwordHash, cleanTelegram]
    );
    userId = info.insertId;

    const nameParts = cleanName.split(/\s+/);
    const firstName = nameParts[0] || '';
    const lastName = nameParts.slice(1).join(' ');

    await conn.query(
      'INSERT INTO applicant_profiles (user_id, first_name, last_name, email) VALUES (?, ?, ?, ?)',
      [userId, firstName, lastName, cleanEmail]
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  const [rows] = await pool.query('SELECT * FROM users WHERE id = ?', [userId]);
  const user = formatUser(rows[0]);
  const token = signToken({ sub: user.id, email: user.email, name: user.name });

  res.status(201).json({ token, user });
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const rawPassword = String(password || '');

  if (!cleanEmail || !rawPassword) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const [rows] = await pool.query('SELECT * FROM users WHERE email = ? LIMIT 1', [cleanEmail]);
  const userRow = rows[0];
  if (!userRow || !verifyPassword(rawPassword, userRow.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  const user = formatUser(userRow);
  const token = signToken({ sub: user.id, email: user.email, name: user.name });

  res.json({ token, user });
});

router.get('/me', requireAuth, async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM users WHERE id = ? LIMIT 1', [req.user.id]);
  if (rows.length === 0) {
    return res.status(404).json({ error: 'User not found' });
  }
  res.json(formatUser(rows[0]));
});

router.patch('/me', requireAuth, async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM users WHERE id = ? LIMIT 1', [req.user.id]);
  const existing = rows[0];
  if (!existing) {
    return res.status(404).json({ error: 'User not found' });
  }

  const { name, telegram_chat_id, alerts_enabled, alert_frequency, alert_hour } = req.body || {};
  const nextName = name !== undefined ? String(name).trim() : existing.name;
  if (!nextName) {
    return res.status(400).json({ error: 'Name cannot be empty' });
  }

  const nextTelegram =
    telegram_chat_id !== undefined
      ? String(telegram_chat_id || '').trim() || null
      : existing.telegram_chat_id;
  const nextAlertsEnabled =
    alerts_enabled !== undefined ? (alerts_enabled ? 1 : 0) : existing.alerts_enabled;

  const nextFrequency =
    alert_frequency !== undefined ? String(alert_frequency).trim() : existing.alert_frequency || 'daily';
  if (!VALID_FREQUENCIES.has(nextFrequency)) {
    return res.status(400).json({
      error: 'alert_frequency must be one of: hourly, every_2h, every_6h, twice_daily, daily',
    });
  }

  let nextHour = existing.alert_hour ?? 8;
  if (alert_hour !== undefined) {
    const parsedHour = Number(alert_hour);
    if (!Number.isInteger(parsedHour) || parsedHour < 0 || parsedHour > 23) {
      return res.status(400).json({ error: 'alert_hour must be an integer between 0 and 23' });
    }
    nextHour = parsedHour;
  }

  await pool.query(
    'UPDATE users SET name = ?, telegram_chat_id = ?, alerts_enabled = ?, alert_frequency = ?, alert_hour = ? WHERE id = ?',
    [nextName, nextTelegram, nextAlertsEnabled, nextFrequency, nextHour, req.user.id]
  );

  const [updatedRows] = await pool.query('SELECT * FROM users WHERE id = ?', [req.user.id]);
  res.json(formatUser(updatedRows[0]));
});

router.post('/forgot-password', async (req, res) => {
  const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(cleanEmail)) {
    return res.status(400).json({ error: 'Valid email address is required' });
  }

  const [rows] = await pool.query('SELECT id, name, email FROM users WHERE email = ? LIMIT 1', [
    cleanEmail,
  ]);
  const user = rows[0];

  if (user) {
    const resetCode = String(crypto.randomInt(100000, 1000000));
    const tokenHash = crypto.createHash('sha256').update(resetCode).digest('hex');

    await pool.query(
      'UPDATE users SET reset_token_hash = ?, reset_token_expires_at = DATE_ADD(NOW(), INTERVAL 15 MINUTE) WHERE id = ?',
      [tokenHash, user.id]
    );

    const resetUrl = `${env.clientOrigin.replace(/\/$/, '')}/?reset_token=${resetCode}&email=${encodeURIComponent(user.email)}`;
    const result = await sendPasswordResetEmail({
      to: user.email,
      name: user.name,
      resetCode,
      resetUrl,
    });

    if (!result.sent) {
      console.warn(`[Auth] Password reset email not sent (${result.reason}) for ${user.email}`);
    }
  }

  res.json({
    ok: true,
    message: 'If an account exists for that email, a 6-digit reset code has been sent.',
  });
});

router.post('/reset-password', async (req, res) => {
  const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const newPassword = String(req.body?.new_password || '');

  if (!EMAIL_RE.test(cleanEmail)) {
    return res.status(400).json({ error: 'Valid email address is required' });
  }
  if (!code) {
    return res.status(400).json({ error: 'Reset code is required' });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }

  const tokenHash = crypto.createHash('sha256').update(code).digest('hex');
  const [rows] = await pool.query(
    `
    SELECT id FROM users
    WHERE email = ? AND reset_token_hash = ? AND reset_token_expires_at > NOW()
    LIMIT 1
  `,
    [cleanEmail, tokenHash]
  );

  if (rows.length === 0) {
    return res.status(400).json({ error: 'Invalid or expired reset code' });
  }

  const passwordHash = hashPassword(newPassword);
  await pool.query(
    'UPDATE users SET password_hash = ?, reset_token_hash = NULL, reset_token_expires_at = NULL WHERE id = ?',
    [passwordHash, rows[0].id]
  );

  res.json({ ok: true, message: 'Password updated successfully. You can now sign in.' });
});

export default router;
