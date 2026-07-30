import bcrypt from 'bcryptjs';
import { Router } from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { pool } from '../config/db';
import { DEFAULT_COVER_LETTER } from '../constants';
import { AppError, UserRow } from '../types';
import { setFlash } from '../utils';

const router = Router();

const uploadDir = path.join(process.cwd(), 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, _file, cb) => cb(null, `cv-${req.session.userId}-${Date.now()}.pdf`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'application/pdf') cb(null, true);
    else cb(new AppError('Seuls les fichiers PDF sont acceptés.'));
  },
});

router.get('/', (_req, res) => {
  res.render('profile', { title: 'Mon profil', defaultTemplate: DEFAULT_COVER_LETTER });
});

router.post('/', async (req, res) => {
  const name = String(req.body.name || '').trim();
  const template = String(req.body.cover_letter_template || '').trim() || null;
  if (!name || name.length > 100) {
    setFlash(req, 'error', 'Le nom est requis (100 caractères max).');
    return res.redirect('/profile');
  }
  await pool.query('UPDATE users SET name = ?, cover_letter_template = ? WHERE id = ?', [
    name,
    template,
    req.session.userId,
  ]);
  setFlash(req, 'success', 'Profil mis à jour.');
  res.redirect('/profile');
});

/** Change le mot de passe d'un utilisateur connecté. */
router.post('/password', async (req, res) => {
  const current = String(req.body.current_password || '');
  const next = String(req.body.new_password || '');
  const confirm = String(req.body.confirm_password || '');
  const user = res.locals.currentUser as UserRow;

  if (!(await bcrypt.compare(current, user.password_hash))) {
    setFlash(req, 'error', 'Mot de passe actuel incorrect.');
    return res.redirect('/profile');
  }
  if (next.length < 8) {
    setFlash(req, 'error', 'Le nouveau mot de passe doit contenir au moins 8 caractères.');
    return res.redirect('/profile');
  }
  if (next !== confirm) {
    setFlash(req, 'error', 'La confirmation ne correspond pas au nouveau mot de passe.');
    return res.redirect('/profile');
  }

  const hash = await bcrypt.hash(next, 10);
  await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, user.id]);
  setFlash(req, 'success', 'Mot de passe mis à jour.');
  res.redirect('/profile');
});

router.post('/cv', (req, res, next) => {
  upload.single('cv')(req, res, async (err?: unknown) => {
    if (err) {
      const message =
        err instanceof AppError
          ? err.message
          : "Échec de l'upload : fichier PDF de 5 Mo maximum attendu.";
      setFlash(req, 'error', message);
      return res.redirect('/profile');
    }
    if (!req.file) {
      setFlash(req, 'error', 'Aucun fichier sélectionné.');
      return res.redirect('/profile');
    }
    try {
      const user = res.locals.currentUser as UserRow;
      if (user.cv_path) {
        fs.promises.unlink(user.cv_path).catch(() => undefined);
      }
      await pool.query('UPDATE users SET cv_path = ?, cv_filename = ? WHERE id = ?', [
        req.file.path,
        req.file.originalname,
        user.id,
      ]);
      setFlash(req, 'success', 'CV mis à jour.');
      res.redirect('/profile');
    } catch (dbErr) {
      next(dbErr);
    }
  });
});

router.get('/cv', (req, res) => {
  const user = res.locals.currentUser as UserRow;
  if (!user.cv_path || !fs.existsSync(user.cv_path)) {
    setFlash(req, 'error', 'Aucun CV sur votre profil.');
    return res.redirect('/profile');
  }
  res.download(user.cv_path, user.cv_filename ?? 'cv.pdf');
});

/** Page lecteur PDF intégré (PDF.js). */
router.get('/cv/view', (req, res) => {
  const user = res.locals.currentUser as UserRow;
  if (!user.cv_path || !fs.existsSync(user.cv_path)) {
    setFlash(req, 'error', 'Aucun CV sur votre profil.');
    return res.redirect('/profile');
  }
  res.render('cv-viewer', { title: 'Mon CV' });
});

/** Flux PDF brut consommé par le lecteur. */
router.get('/cv/file', (req, res) => {
  const user = res.locals.currentUser as UserRow;
  if (!user.cv_path || !fs.existsSync(user.cv_path)) {
    setFlash(req, 'error', 'Aucun CV sur votre profil.');
    return res.redirect('/profile');
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'inline; filename="cv.pdf"');
  res.sendFile(path.resolve(user.cv_path));
});

export default router;
