import { Router } from 'express';
import { pool } from '../config/db.js';

const router = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeContact({ email, telegram_chat_id }) {
  const cleanEmail = email !== undefined && email !== null ? String(email).trim() : '';
  const cleanTelegram =
    telegram_chat_id !== undefined && telegram_chat_id !== null
      ? String(telegram_chat_id).trim()
      : '';

  return {
    email: cleanEmail || null,
    telegram_chat_id: cleanTelegram || null,
  };
}

function normalizeQueryIds(queryIds) {
  if (!Array.isArray(queryIds)) return [];
  const unique = new Set();
  for (const id of queryIds) {
    const num = Number(id);
    if (Number.isInteger(num) && num > 0) {
      unique.add(num);
    }
  }
  return Array.from(unique);
}

async function fetchSubscribersWithQueries(userId, subscriberId = null) {
  const params = [userId];
  let whereClause = 'WHERE s.user_id = ?';
  if (subscriberId !== null) {
    whereClause += ' AND s.id = ?';
    params.push(subscriberId);
  }

  const [subscribers] = await pool.query(
    `SELECT s.* FROM subscribers s ${whereClause} ORDER BY s.created_at DESC, s.id DESC`,
    params
  );

  if (subscribers.length === 0) {
    return [];
  }

  const ids = subscribers.map((s) => s.id);
  const [links] = await pool.query(
    `
    SELECT sq.subscriber_id, q.id AS query_id, q.label, q.query_string, q.is_active
    FROM subscriber_queries sq
    INNER JOIN search_queries q ON q.id = sq.query_id
    WHERE sq.subscriber_id IN (?)
    ORDER BY q.label ASC, q.id ASC
  `,
    [ids]
  );

  const queriesBySubscriber = new Map();
  for (const link of links) {
    if (!queriesBySubscriber.has(link.subscriber_id)) {
      queriesBySubscriber.set(link.subscriber_id, []);
    }
    queriesBySubscriber.get(link.subscriber_id).push({
      id: link.query_id,
      label: link.label,
      query_string: link.query_string,
      is_active: Boolean(link.is_active),
    });
  }

  return subscribers.map((sub) => {
    const queries = queriesBySubscriber.get(sub.id) || [];
    return {
      ...sub,
      is_active: Boolean(sub.is_active),
      query_ids: queries.map((q) => q.id),
      queries,
    };
  });
}

async function syncSubscriberQueries(conn, userId, subscriberId, queryIds) {
  await conn.query('DELETE FROM subscriber_queries WHERE subscriber_id = ?', [subscriberId]);

  if (queryIds.length === 0) return;

  const [existingQueries] = await conn.query(
    'SELECT id FROM search_queries WHERE user_id = ? AND id IN (?)',
    [userId, queryIds]
  );
  const validIds = existingQueries.map((row) => row.id);
  if (validIds.length === 0) return;

  const values = validIds.map((queryId) => [subscriberId, queryId]);
  await conn.query('INSERT IGNORE INTO subscriber_queries (subscriber_id, query_id) VALUES ?', [
    values,
  ]);
}

router.get('/', async (req, res) => {
  const subscribers = await fetchSubscribersWithQueries(req.user.id);
  res.json(subscribers);
});

router.post('/', async (req, res) => {
  const { name, email, telegram_chat_id, is_active = true, query_ids = [], new_query } =
    req.body || {};

  const cleanName = name !== undefined && name !== null ? String(name).trim() : '';
  if (!cleanName) {
    return res.status(400).json({ error: 'name is required' });
  }

  const contact = normalizeContact({ email, telegram_chat_id });
  if (!contact.email && !contact.telegram_chat_id) {
    return res
      .status(400)
      .json({ error: 'Provide at least an email address or a Telegram chat ID' });
  }
  if (contact.email && !EMAIL_RE.test(contact.email)) {
    return res.status(400).json({ error: 'Invalid email address format' });
  }

  const normalizedQueryIds = normalizeQueryIds(query_ids);

  const conn = await pool.getConnection();
  let subscriberId;
  try {
    await conn.beginTransaction();

    if (new_query && String(new_query.query_string || '').trim()) {
      const qLabel =
        String(new_query.label || '').trim() ||
        `${cleanName} Alert`;
      const qString = String(new_query.query_string).trim();
      const qTimeFilter = String(new_query.time_filter ?? 'qdr:d').trim();
      const [qInfo] = await conn.query(
        'INSERT INTO search_queries (user_id, label, query_string, time_filter, is_active) VALUES (?, ?, ?, ?, 1)',
        [req.user.id, qLabel, qString, qTimeFilter]
      );
      normalizedQueryIds.push(qInfo.insertId);
    }

    const [info] = await conn.query(
      'INSERT INTO subscribers (user_id, name, email, telegram_chat_id, is_active) VALUES (?, ?, ?, ?, ?)',
      [req.user.id, cleanName, contact.email, contact.telegram_chat_id, is_active ? 1 : 0]
    );
    subscriberId = info.insertId;

    await syncSubscriberQueries(
      conn,
      req.user.id,
      subscriberId,
      Array.from(new Set(normalizedQueryIds))
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  const [created] = await fetchSubscribersWithQueries(req.user.id, subscriberId);
  res.status(201).json(created);
});

router.patch('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const [existingRows] = await pool.query(
    'SELECT * FROM subscribers WHERE id = ? AND user_id = ?',
    [id, req.user.id]
  );
  const existing = existingRows[0];
  if (!existing) {
    return res.status(404).json({ error: 'Subscriber not found' });
  }

  const { name, email, telegram_chat_id, is_active, query_ids, new_query } = req.body || {};

  const nextName = name !== undefined ? String(name).trim() : existing.name;
  if (!nextName) {
    return res.status(400).json({ error: 'name cannot be empty' });
  }

  const nextContact = normalizeContact({
    email: email !== undefined ? email : existing.email,
    telegram_chat_id:
      telegram_chat_id !== undefined ? telegram_chat_id : existing.telegram_chat_id,
  });

  if (!nextContact.email && !nextContact.telegram_chat_id) {
    return res
      .status(400)
      .json({ error: 'Provide at least an email address or a Telegram chat ID' });
  }
  if (nextContact.email && !EMAIL_RE.test(nextContact.email)) {
    return res.status(400).json({ error: 'Invalid email address format' });
  }

  const nextIsActive = is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    await conn.query(
      'UPDATE subscribers SET name = ?, email = ?, telegram_chat_id = ?, is_active = ? WHERE id = ?',
      [nextName, nextContact.email, nextContact.telegram_chat_id, nextIsActive, id]
    );

    const hasNewQuery = new_query && String(new_query.query_string || '').trim();
    if (query_ids !== undefined || hasNewQuery) {
      let nextIds =
        query_ids !== undefined
          ? normalizeQueryIds(query_ids)
          : (
              await conn.query(
                'SELECT query_id FROM subscriber_queries WHERE subscriber_id = ?',
                [id]
              )
            )[0].map((r) => r.query_id);

      if (hasNewQuery) {
        const qLabel = String(new_query.label || '').trim() || `${nextName} Alert`;
        const qString = String(new_query.query_string).trim();
        const qTimeFilter = String(new_query.time_filter ?? 'qdr:d').trim();
        const [qInfo] = await conn.query(
          'INSERT INTO search_queries (user_id, label, query_string, time_filter, is_active) VALUES (?, ?, ?, ?, 1)',
          [req.user.id, qLabel, qString, qTimeFilter]
        );
        nextIds.push(qInfo.insertId);
      }

      await syncSubscriberQueries(conn, req.user.id, id, Array.from(new Set(nextIds)));
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  const [updated] = await fetchSubscribersWithQueries(req.user.id, id);
  res.json(updated);
});

router.delete('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const [info] = await pool.query('DELETE FROM subscribers WHERE id = ? AND user_id = ?', [
    id,
    req.user.id,
  ]);
  if (info.affectedRows === 0) {
    return res.status(404).json({ error: 'Subscriber not found' });
  }
  res.json({ deleted: true, id });
});

export default router;
