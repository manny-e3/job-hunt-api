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
}
