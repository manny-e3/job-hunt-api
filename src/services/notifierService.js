import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { pool } from '../config/db.js';

let cachedTransporter = null;

function getTransporter() {
  if (!env.smtp.host || !env.smtp.user || !env.smtp.pass) {
    return null;
  }
  if (!cachedTransporter) {
    cachedTransporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.secure,
      auth: {
        user: env.smtp.user,
        pass: env.smtp.pass,
      },
    });
  }
  return cachedTransporter;
}

function escapeHtml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function resolveRecipients(queryId, userId) {
  const emailSet = new Set();
  const telegramSet = new Set();

  if (userId) {
    const [userRows] = await pool.query(
      'SELECT email, telegram_chat_id, alerts_enabled FROM users WHERE id = ? LIMIT 1',
      [userId]
    );
    const owner = userRows[0];
    if (owner && owner.alerts_enabled) {
      if (owner.email) emailSet.add(String(owner.email).trim());
      if (owner.telegram_chat_id) telegramSet.add(String(owner.telegram_chat_id).trim());
    }
  }

  if (queryId) {
    const [subRows] = await pool.query(
      `
      SELECT DISTINCT s.email, s.telegram_chat_id
      FROM subscribers s
      INNER JOIN subscriber_queries sq ON sq.subscriber_id = s.id
      WHERE sq.query_id = ? AND s.is_active = 1
    `,
      [queryId]
    );
    for (const row of subRows) {
      if (row.email) emailSet.add(String(row.email).trim());
      if (row.telegram_chat_id) telegramSet.add(String(row.telegram_chat_id).trim());
    }
  }

  if (!userId && emailSet.size === 0 && telegramSet.size === 0) {
    const [[countRow]] = await pool.query('SELECT COUNT(*) AS total FROM subscribers');
    if (Number(countRow?.total || 0) === 0) {
      if (env.smtp.to) emailSet.add(env.smtp.to);
      if (env.telegramChatId) telegramSet.add(env.telegramChatId);
    }
  }

  return {
    emails: Array.from(emailSet).filter(Boolean),
    telegramChatIds: Array.from(telegramSet).filter(Boolean),
  };
}

async function sendEmailAlert({ queryLabel, newJobs, recipients }) {
  const transporter = getTransporter();
  if (!transporter || recipients.length === 0) {
    return {
      sent: false,
      count: 0,
      reason: !transporter ? 'smtp_not_configured' : 'no_recipients',
    };
  }

  const subject = `[Job Hunter] ${newJobs.length} new job${newJobs.length === 1 ? '' : 's'} for "${queryLabel}"`;

  const textLines = newJobs.map(
    (job, idx) =>
      `${idx + 1}. ${job.title}\n   ${job.url}${job.snippet ? `\n   ${job.snippet}` : ''}`
  );
  const text = `New jobs found for "${queryLabel}" (${newJobs.length}):\n\n${textLines.join('\n\n')}`;

  const htmlItems = newJobs
    .map(
      (job) => `
      <li style="margin-bottom: 16px;">
        <a href="${escapeHtml(job.url)}" style="font-weight: 600; color: #4f46e5; text-decoration: none;">
          ${escapeHtml(job.title)}
        </a>
        ${
          job.snippet
            ? `<p style="margin: 4px 0 0; color: #475569; font-size: 14px;">${escapeHtml(job.snippet)}</p>`
            : ''
        }
        <p style="margin: 2px 0 0; color: #94a3b8; font-size: 12px;">${escapeHtml(job.url)}</p>
      </li>`
    )
    .join('');

  const html = `
    <div style="font-family: system-ui, -apple-system, sans-serif; max-width: 640px; margin: 0 auto; color: #0f172a;">
      <h2 style="margin-bottom: 8px;">New Jobs Found: ${escapeHtml(queryLabel)}</h2>
      <p style="margin-top: 0; color: #475569;">${newJobs.length} new listing${newJobs.length === 1 ? '' : 's'} matched your alert:</p>
      <ul style="padding-left: 20px;">${htmlItems}</ul>
    </div>
  `;

  let sentCount = 0;
  const errors = [];

  for (const to of recipients) {
    try {
      await transporter.sendMail({
        from: env.smtp.from || env.smtp.user,
        to,
        subject,
        text,
        html,
      });
      sentCount += 1;
    } catch (err) {
      console.error(`Email notification error (${to}):`, err.message);
      errors.push(err.message);
    }
  }

  return {
    sent: sentCount > 0,
    count: sentCount,
    ...(errors.length > 0 ? { errors } : {}),
  };
}

async function sendTelegramAlert({ queryLabel, newJobs, chatIds }) {
  if (!env.telegramBotToken || chatIds.length === 0) {
    return {
      sent: false,
      count: 0,
      reason: !env.telegramBotToken ? 'telegram_not_configured' : 'no_recipients',
    };
  }

  const preview = newJobs.slice(0, 8);
  const lines = preview.map((job, idx) => `${idx + 1}. ${job.title}\n${job.url}`);
  const extraCount = newJobs.length - preview.length;
  const footer = extraCount > 0 ? `\n\n...and ${extraCount} more in your Job Hunter dashboard.` : '';

  const text = `New jobs found for "${queryLabel}" (${newJobs.length}):\n\n${lines.join('\n\n')}${footer}`;

  let sentCount = 0;
  const errors = [];

  for (const chatId of chatIds) {
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${env.telegramBotToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text,
            disable_web_page_preview: true,
          }),
        }
      );

      if (!response.ok) {
        const body = await response.text();
        console.error(`Telegram notification failed (${chatId}, ${response.status}): ${body}`);
        errors.push(`http_${response.status}`);
      } else {
        sentCount += 1;
      }
    } catch (err) {
      console.error(`Telegram notification error (${chatId}):`, err.message);
      errors.push(err.message);
    }
  }

  return {
    sent: sentCount > 0,
    count: sentCount,
    ...(errors.length > 0 ? { errors } : {}),
  };
}

export async function sendPasswordResetEmail({ to, name, resetCode, resetUrl }) {
  const transporter = getTransporter();
  if (!transporter || !to) {
    return { sent: false, reason: !transporter ? 'smtp_not_configured' : 'no_recipient' };
  }

  const subject = '[Job Hunter] Password Reset Code';
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const text = `${greeting}\n\nUse this 6-digit code to reset your Job Hunter password (expires in 15 minutes):\n\n${resetCode}\n\nOr open this link:\n${resetUrl}\n\nIf you did not request this, you can safely ignore this email.`;

  const html = `
    <div style="font-family: system-ui, -apple-system, sans-serif; max-width: 520px; margin: 0 auto; color: #0f172a;">
      <h2 style="margin-bottom: 8px;">Reset Your Password</h2>
      <p style="color: #475569;">${escapeHtml(greeting)}</p>
      <p style="color: #475569;">Use this 6-digit code to reset your Job Hunter password. It expires in <strong>15 minutes</strong>:</p>
      <div style="margin: 20px 0; padding: 14px 20px; background: #f1f5f9; border-radius: 10px; text-align: center; font-size: 28px; font-weight: 700; letter-spacing: 6px; color: #4f46e5;">
        ${escapeHtml(resetCode)}
      </div>
      <p style="margin-bottom: 20px;">
        <a href="${escapeHtml(resetUrl)}" style="display: inline-block; background: #4f46e5; color: #ffffff; text-decoration: none; font-weight: 600; padding: 10px 18px; border-radius: 8px;">
          Reset Password
        </a>
      </p>
      <p style="font-size: 12px; color: #94a3b8;">If you didn't request a password reset, you can safely ignore this email.</p>
    </div>
  `;

  try {
    await transporter.sendMail({
      from: env.smtp.from || env.smtp.user,
      to,
      subject,
      text,
      html,
    });
    return { sent: true };
  } catch (err) {
    console.error('Password reset email error:', err.message);
    return { sent: false, reason: err.message };
  }
}

export async function notifyNewJobs({ queryId, userId, queryLabel, queryString, newJobs }) {
  if (!newJobs || newJobs.length === 0) {
    return { email: { sent: false, reason: 'empty' }, telegram: { sent: false, reason: 'empty' } };
  }

  const { emails, telegramChatIds } = await resolveRecipients(queryId, userId);

  const [email, telegram] = await Promise.all([
    sendEmailAlert({ queryLabel, queryString, newJobs, recipients: emails }),
    sendTelegramAlert({ queryLabel, queryString, newJobs, chatIds: telegramChatIds }),
  ]);

  return { email, telegram };
}
