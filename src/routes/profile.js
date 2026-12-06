import { Router } from 'express';
import { pool } from '../config/db.js';

const router = Router();

const PROFILE_FIELDS = [
  'first_name',
  'last_name',
  'email',
  'phone',
  'location',
  'country',
  'linkedin_url',
  'github_url',
  'portfolio_url',
  'current_title',
  'years_experience',
  'work_authorization',
  'requires_sponsorship',
  'salary_expectation',
  'notice_period',
  'cover_letter_template',
  'resume_name',
  'resume_type',
  'resume_data_url',
];

function parseCustomQa(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((item) => ({
        keywords: String(item?.keywords || '').trim(),
        answer: String(item?.answer || '').trim(),
      }))
      .filter((item) => item.keywords && item.answer);
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parseCustomQa(parsed) : [];
  } catch {
    return [];
  }
}

function formatProfile(row, userEmail = '') {
  if (!row) {
    return {
      user_id: null,
      first_name: '',
      last_name: '',
      email: userEmail,
      phone: '',
      location: '',
      country: '',
      linkedin_url: '',
      github_url: '',
      portfolio_url: '',
      current_title: '',
      years_experience: '',
      work_authorization: '',
      requires_sponsorship: 'No',
      salary_expectation: '',
      notice_period: '',
      cover_letter_template: '',
      resume_name: '',
      resume_type: '',
      resume_data_url: '',
      custom_qa: [],
    };
  }
  return {
    ...row,
    custom_qa: parseCustomQa(row.custom_qa),
  };
}

router.get('/', async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM applicant_profiles WHERE user_id = ? LIMIT 1', [
    req.user.id,
  ]);
  res.json(formatProfile(rows[0], req.user.email));
});

router.put('/', async (req, res) => {
  const body = req.body || {};
  const values = PROFILE_FIELDS.map((field) =>
    body[field] !== undefined && body[field] !== null ? String(body[field]).trim() : ''
  );
  const customQaJson = JSON.stringify(parseCustomQa(body.custom_qa));

  const allCols = [...PROFILE_FIELDS, 'custom_qa'];
  const placeholders = allCols.map(() => '?').join(', ');
  const updates = allCols.map((field) => `${field} = VALUES(${field})`).join(', ');

  await pool.query(
    `
    INSERT INTO applicant_profiles (user_id, ${allCols.join(', ')})
    VALUES (?, ${placeholders})
    ON DUPLICATE KEY UPDATE ${updates}
  `,
    [req.user.id, ...values, customQaJson]
  );

  const [rows] = await pool.query('SELECT * FROM applicant_profiles WHERE user_id = ? LIMIT 1', [
    req.user.id,
  ]);
  res.json(formatProfile(rows[0], req.user.email));
});

export default router;
