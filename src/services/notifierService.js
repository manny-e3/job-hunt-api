import nodemailer from 'nodemailer';
import { env } from '../config/env.js';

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

async function sendEmailAlert({ queryLabel, newJobs }) {
  const transporter = getTransporter();
  if (!transporter || !env.smtp.to) {
    return { sent: false, reason: 'smtp_not_configured' };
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
      <p style="margin-top: 0; color: #475569;">${newJobs.length} new listing${newJobs.length === 1 ? '' : 's'} matched your search command:</p>
      <ul style="padding-left: 20px;">${htmlItems}</ul>
    </div>
  `;

  try {
    await transporter.sendMail({
      from: env.smtp.from || env.smtp.user,
      to: env.smtp.to,
      subject,
      text,
      html,
    });
    return { sent: true };
  } catch (err) {
    console.error('Email notification error:', err.message);
    return { sent: false, reason: err.message };
  }
}

async function sendTelegramAlert({ queryLabel, newJobs }) {
  if (!env.telegramBotToken || !env.telegramChatId) {
    return { sent: false, reason: 'telegram_not_configured' };
  }

  const preview = newJobs.slice(0, 8);
  const lines = preview.map((job, idx) => `${idx + 1}. ${job.title}\n${job.url}`);
  const extraCount = newJobs.length - preview.length;
  const footer = extraCount > 0 ? `\n\n...and ${extraCount} more in your Job Hunter dashboard.` : '';

  const text = `New jobs found for "${queryLabel}" (${newJobs.length}):\n\n${lines.join('\n\n')}${footer}`;

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${env.telegramBotToken}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: env.telegramChatId,
          text,
          disable_web_page_preview: true,
        }),
      }
    );

    if (!response.ok) {
      const body = await response.text();
      console.error(`Telegram notification failed (${response.status}): ${body}`);
      return { sent: false, reason: `http_${response.status}` };
    }

    return { sent: true };
  } catch (err) {
    console.error('Telegram notification error:', err.message);
    return { sent: false, reason: err.message };
  }
}

export async function notifyNewJobs({ queryLabel, newJobs }) {
  if (!newJobs || newJobs.length === 0) {
    return { email: { sent: false, reason: 'empty' }, telegram: { sent: false, reason: 'empty' } };
  }

  const [email, telegram] = await Promise.all([
    sendEmailAlert({ queryLabel, newJobs }),
    sendTelegramAlert({ queryLabel, newJobs }),
  ]);

  return { email, telegram };
}
