import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { Router, type Request } from 'express';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import { env } from '../config/env';
import { byEmail, byIp, rateLimit } from '../middleware/security';
import { renderEmail, sendMail } from '../services/mailer';
import { AppError, type UserRow } from '../types';
import { setFlash } from '../utils';

const router = Router();

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const MIN = 60_000;
const TOO_MANY = 'Trop de tentatives. Patientez quelques minutes avant de réessayer.';

const loginLimit = rateLimit(
  [
    { name: 'login-ip', max: 30, windowMs: 15 * MIN, key: byIp },
    { name: 'login-email', max: 10, windowMs: 15 * MIN, key: byEmail },
  ],
  (req, res) => res.render('auth/login', { title: 'Connexion', error: TOO_MANY, values: { email: byEmail(req) } }),
);

const registerLimit = rateLimit(
  [{ name: 'register-ip', max: 10, windowMs: 60 * MIN, key: byIp }],
  (req, res) =>
    res.render('auth/register', {
      title: 'Inscription',
      error: TOO_MANY,
      values: { name: String(req.body.name || ''), email: byEmail(req) },
    }),
);

const forgotLimit = rateLimit(
  [
    { name: 'forgot-ip', max: 5, windowMs: 60 * MIN, key: byIp },
    { name: 'forgot-email', max: 3, windowMs: 60 * MIN, key: byEmail },
  ],
  (_req, res) => res.render('auth/forgot', { title: 'Mot de passe oublié', error: TOO_MANY, done: false }),
);

const resetLimit = rateLimit(
  [{ name: 'reset-ip', max: 10, windowMs: 15 * MIN, key: byIp }],
  (req, res) => res.render('auth/reset', { title: 'Nouveau mot de passe', error: TOO_MANY, token: req.params.token }),
);

/** Hash SHA-256 d'un jeton (on ne stocke jamais le jeton en clair). */
function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function regenerateSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

router.get('/register', (req, res) => {
  if (req.session.userId) return res.redirect('/');
  res.render('auth/register', { title: 'Inscription', error: null, values: {} });
});

router.post('/register', registerLimit, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const values = { name, email };

  if (!name || name.length > 100) {
    return res.status(400).render('auth/register', { title: 'Inscription', error: 'Le nom est requis (100 caractères max).', values });
  }
  if (!EMAIL_RE.test(email)) {
    return res.status(400).render('auth/register', { title: 'Inscription', error: 'Adresse email invalide.', values });
  }
  if (password.length < 8) {
    return res.status(400).render('auth/register', { title: 'Inscription', error: 'Le mot de passe doit contenir au moins 8 caractères.', values });
  }

  const hash = await bcrypt.hash(password, 10);
  try {
    const [result] = await pool.query<ResultSetHeader>(
      'INSERT INTO users (email, password_hash, name) VALUES (?, ?, ?)',
      [email, hash, name],
    );
    await regenerateSession(req);
    req.session.userId = result.insertId;
    setFlash(req, 'success', `Bienvenue ${name} ! Pensez à ajouter votre CV dans votre profil.`);
    res.redirect('/');
  } catch (err) {
    if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
      return res.status(409).render('auth/register', { title: 'Inscription', error: 'Un compte existe déjà avec cet email.', values });
    }
    throw err;
  }
});

router.get('/login', (req, res) => {
  if (req.session.userId) return res.redirect('/');
  res.render('auth/login', { title: 'Connexion', error: null, values: {} });
});

router.post('/login', loginLimit, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  const [rows] = await pool.query<UserRow[]>('SELECT * FROM users WHERE email = ?', [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).render('auth/login', { title: 'Connexion', error: 'Email ou mot de passe incorrect.', values: { email } });
  }

  await regenerateSession(req);
  req.session.userId = user.id;
  setFlash(req, 'success', `Bienvenue ${user.name} !`);
  res.redirect('/');
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// --- Mot de passe oublié ---------------------------------------------------

router.get('/forgot', (req, res) => {
  if (req.session.userId) return res.redirect('/');
  res.render('auth/forgot', { title: 'Mot de passe oublié', error: null, done: false });
});

router.post('/forgot', forgotLimit, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return res.status(400).render('auth/forgot', { title: 'Mot de passe oublié', error: 'Adresse email invalide.', done: false });
  }

  const [rows] = await pool.query<UserRow[]>('SELECT id, name FROM users WHERE email = ?', [email]);
  const user = rows[0];

  if (user) {
    const token = crypto.randomBytes(32).toString('hex');
    await pool.query(
      `INSERT INTO password_resets (user_id, token_hash, expires_at)
       VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))
       ON DUPLICATE KEY UPDATE token_hash = VALUES(token_hash), expires_at = VALUES(expires_at), created_at = CURRENT_TIMESTAMP`,
      [user.id, hashToken(token)],
    );
    const link = `${env.baseUrl}/reset/${token}`;
    try {
      await sendMail({
        to: email,
        subject: 'Réinitialisation de votre mot de passe JobSearch',
        text: [
          `Bonjour ${user.name},`,
          '',
          'Vous avez demandé à réinitialiser votre mot de passe. Cliquez sur le lien ci-dessous (valable 1 heure) :',
          link,
          '',
          "Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.",
        ].join('\n'),
        html: renderEmail({
          heading: 'Réinitialisation de votre mot de passe',
          intro: `Bonjour ${user.name}, vous avez demandé à réinitialiser votre mot de passe. Cliquez sur le bouton ci-dessous pour en choisir un nouveau.`,
          button: { label: 'Réinitialiser mon mot de passe', url: link },
          outro: "Ce lien est valable 1 heure. Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.",
        }),
      });
    } catch (err) {
      console.error('[forgot] envoi email échoué :', err);
      const message = err instanceof AppError ? err.message : "L'email n'a pas pu être envoyé. Réessayez plus tard.";
      return res.status(500).render('auth/forgot', { title: 'Mot de passe oublié', error: message, done: false });
    }
  }

  // Message identique que l'email existe ou non (anti-énumération).
  res.render('auth/forgot', { title: 'Mot de passe oublié', error: null, done: true });
});

router.get('/reset/:token', async (req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > NOW()',
    [hashToken(req.params.token)],
  );
  if (rows.length === 0) {
    return res.status(400).render('error', {
      title: 'Lien invalide',
      message: 'Ce lien de réinitialisation est invalide ou expiré. Refaites une demande.',
    });
  }
  res.render('auth/reset', { title: 'Nouveau mot de passe', error: null, token: req.params.token });
});

router.post('/reset/:token', resetLimit, async (req, res) => {
  const token = String(req.params.token);
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm_password || '');

  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > NOW()',
    [hashToken(token)],
  );
  const reset = rows[0];
  if (!reset) {
    return res.status(400).render('error', {
      title: 'Lien invalide',
      message: 'Ce lien de réinitialisation est invalide ou expiré. Refaites une demande.',
    });
  }

  if (password.length < 8) {
    return res.status(400).render('auth/reset', { title: 'Nouveau mot de passe', error: 'Le mot de passe doit contenir au moins 8 caractères.', token });
  }
  if (password !== confirm) {
    return res.status(400).render('auth/reset', { title: 'Nouveau mot de passe', error: 'La confirmation ne correspond pas.', token });
  }

  const hash = await bcrypt.hash(password, 10);
  await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, reset.user_id]);
  await pool.query('DELETE FROM password_resets WHERE user_id = ?', [reset.user_id]);
  setFlash(req, 'success', 'Mot de passe réinitialisé. Vous pouvez vous connecter.');
  res.redirect('/login');
});

export default router;
