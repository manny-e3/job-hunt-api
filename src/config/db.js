import mysql from 'mysql2/promise';
import { env } from './env.js';

export const pool = mysql.createPool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.database,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  timezone: 'Z',
});

export async function initDb() {
  const bootstrapConn = await mysql.createConnection({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
  });

  try {
    await bootstrapConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${env.db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await bootstrapConn.end();
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS search_queries (
      id INT AUTO_INCREMENT PRIMARY KEY,
      label VARCHAR(255) NOT NULL,
      query_string TEXT NOT NULL,
      time_filter VARCHAR(32) NOT NULL DEFAULT 'qdr:d',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      last_run_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS jobs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      query_id INT NOT NULL,
      title VARCHAR(512) NOT NULL,
      url VARCHAR(512) NOT NULL UNIQUE,
      snippet TEXT,
      status ENUM('new', 'saved', 'applied', 'dismissed') NOT NULL DEFAULT 'new',
      found_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_jobs_status (status),
      INDEX idx_jobs_query_id (query_id),
      CONSTRAINT fk_jobs_query FOREIGN KEY (query_id) REFERENCES search_queries(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS run_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      query_id INT NOT NULL,
      jobs_found INT NOT NULL DEFAULT 0,
      new_jobs_added INT NOT NULL DEFAULT 0,
      status ENUM('success', 'failed') NOT NULL,
      error_message TEXT NULL,
      executed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_run_logs_executed_at (executed_at DESC),
      CONSTRAINT fk_run_logs_query FOREIGN KEY (query_id) REFERENCES search_queries(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS subscribers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) NULL,
      telegram_chat_id VARCHAR(128) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS subscriber_queries (
      subscriber_id INT NOT NULL,
      query_id INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (subscriber_id, query_id),
      CONSTRAINT fk_sq_subscriber FOREIGN KEY (subscriber_id) REFERENCES subscribers(id) ON DELETE CASCADE,
      CONSTRAINT fk_sq_query FOREIGN KEY (query_id) REFERENCES search_queries(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS applicant_profiles (
      id INT PRIMARY KEY DEFAULT 1,
      first_name VARCHAR(120) NOT NULL DEFAULT '',
      last_name VARCHAR(120) NOT NULL DEFAULT '',
      email VARCHAR(255) NOT NULL DEFAULT '',
      phone VARCHAR(64) NOT NULL DEFAULT '',
      location VARCHAR(255) NOT NULL DEFAULT '',
      country VARCHAR(120) NOT NULL DEFAULT '',
      linkedin_url VARCHAR(512) NOT NULL DEFAULT '',
      github_url VARCHAR(512) NOT NULL DEFAULT '',
      portfolio_url VARCHAR(512) NOT NULL DEFAULT '',
      current_title VARCHAR(255) NOT NULL DEFAULT '',
      years_experience VARCHAR(32) NOT NULL DEFAULT '',
      work_authorization VARCHAR(255) NOT NULL DEFAULT '',
      requires_sponsorship VARCHAR(16) NOT NULL DEFAULT 'No',
      salary_expectation VARCHAR(120) NOT NULL DEFAULT '',
      notice_period VARCHAR(120) NOT NULL DEFAULT '',
      cover_letter_template TEXT NULL,
      custom_qa TEXT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await ensureColumn('search_queries', 'must_include', 'TEXT NULL');
  await ensureColumn('search_queries', 'exclude_keywords', 'TEXT NULL');
  await ensureColumn('jobs', 'applied_at', 'DATETIME NULL');
  await ensureColumn('jobs', 'notes', 'TEXT NULL');
  await ensureColumn('applicant_profiles', 'custom_qa', 'TEXT NULL');
  await ensureColumn('applicant_profiles', 'resume_name', 'VARCHAR(255) NULL');
  await ensureColumn('applicant_profiles', 'resume_type', 'VARCHAR(128) NULL');
  await ensureColumn('applicant_profiles', 'resume_data_url', 'MEDIUMTEXT NULL');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      telegram_chat_id VARCHAR(128) NULL,
      alerts_enabled TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await ensureColumn('search_queries', 'user_id', 'INT NULL');
  await ensureColumn('jobs', 'user_id', 'INT NULL');
  await ensureColumn('subscribers', 'user_id', 'INT NULL');
  await ensureColumn('applicant_profiles', 'user_id', 'INT NULL');
  await ensureColumn('users', 'alert_frequency', "VARCHAR(32) NOT NULL DEFAULT 'daily'");
  await ensureColumn('users', 'alert_hour', 'TINYINT NOT NULL DEFAULT 8');
  await ensureColumn('users', 'last_auto_run_at', 'DATETIME NULL');
  await ensureColumn('users', 'reset_token_hash', 'VARCHAR(255) NULL');
  await ensureColumn('users', 'reset_token_expires_at', 'DATETIME NULL');

  // Allow multiple users to track the same job URL independently
  await ensureIndex('jobs', 'uq_jobs_user_url', 'UNIQUE KEY uq_jobs_user_url (user_id, url)', 'url');
  await ensureIndex('applicant_profiles', 'uq_profiles_user_id', 'UNIQUE KEY uq_profiles_user_id (user_id)');

  // Ensure applicant_profiles.id is AUTO_INCREMENT for multi-user rows
  await pool.query(
    'ALTER TABLE applicant_profiles MODIFY COLUMN id INT NOT NULL AUTO_INCREMENT'
  );
}

async function ensureIndex(tableName, indexName, createSql, dropOldUniqueCol = null) {
  if (dropOldUniqueCol) {
    const [oldIndexes] = await pool.query(
      `
      SELECT DISTINCT INDEX_NAME
      FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? AND NON_UNIQUE = 0 AND INDEX_NAME != 'PRIMARY' AND INDEX_NAME != ?
    `,
      [env.db.database, tableName, dropOldUniqueCol, indexName]
    );
    for (const row of oldIndexes) {
      await pool.query(`ALTER TABLE \`${tableName}\` DROP INDEX \`${row.INDEX_NAME}\``);
    }
  }

  const [existing] = await pool.query(
    `
    SELECT 1
    FROM INFORMATION_SCHEMA.STATISTICS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ?
    LIMIT 1
  `,
    [env.db.database, tableName, indexName]
  );
  if (existing.length === 0) {
    await pool.query(`ALTER TABLE \`${tableName}\` ADD ${createSql}`);
  }
}

async function ensureColumn(tableName, columnName, definition) {
  const [rows] = await pool.query(
    `
    SELECT 1
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?
    LIMIT 1
  `,
    [env.db.database, tableName, columnName]
  );
  if (rows.length === 0) {
    await pool.query(`ALTER TABLE \`${tableName}\` ADD COLUMN \`${columnName}\` ${definition}`);
  }
}
