import bcrypt from 'bcryptjs';
import { Router, type Request } from 'express';
import type { ResultSetHeader } from 'mysql2';
import { pool } from '../config/db';
import type { UserRow } from '../types';
import { setFlash } from '../utils';

const router = Router();

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function regenerateSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

router.get('/register', (req, res) => {
  if (req.session.userId) return res.redirect('/');
  res.render('auth/register', { title: 'Inscription', error: null, values: {} });
});

router.post('/register', async (req, res) => {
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

router.post('/login', async (req, res) => {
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

export default router;
