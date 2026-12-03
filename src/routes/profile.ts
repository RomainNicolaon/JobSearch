import bcrypt from 'bcryptjs';
import { Router } from 'express';
import fs from 'fs';
import multer from 'multer';
import { pool } from '../config/db';
import { DEFAULT_COVER_LETTER, DEFAULT_SPONTANEOUS_LETTER } from '../constants';
import { AppError, UserRow } from '../types';
import { env } from '../config/env';
import { hit, rejectCsrf, verifyCsrf } from '../middleware/security';
import { sendMail, verifySmtp } from '../services/mailer';
import { cvFilePath, removeCvFile, setFlash } from '../utils';

const router = Router();

fs.mkdirSync(env.uploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: env.uploadDir,
    filename: (req, _file, cb) => cb(null, `cv-${req.session.userId}-${Date.now()}.pdf`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'application/pdf') cb(null, true);
    else cb(new AppError('Seuls les fichiers PDF sont acceptés.'));
  },
});

router.get('/', (_req, res) => {
  res.render('profile', {
    title: 'Mon profil',
    defaultTemplate: DEFAULT_COVER_LETTER,
    defaultSpontaneous: DEFAULT_SPONTANEOUS_LETTER,
  });
});

router.post('/', async (req, res) => {
  const name = String(req.body.name || '').trim();
  const template = String(req.body.cover_letter_template || '').trim() || null;
  const spontaneous = String(req.body.spontaneous_letter_template || '').trim() || null;
  const gender = req.body.gender === 'M' || req.body.gender === 'F' ? req.body.gender : null;
  if (!name || name.length > 100) {
    setFlash(req, 'error', 'Le nom est requis (100 caractères max).');
    return res.redirect('/profile');
  }
  await pool.query('UPDATE users SET name = ?, gender = ?, cover_letter_template = ?, spontaneous_letter_template = ? WHERE id = ?', [
    name,
    gender,
    template,
    spontaneous,
    req.session.userId,
  ]);
  setFlash(req, 'success', 'Profil mis à jour.');
  res.redirect('/profile');
});

/** Change le mot de passe d'un utilisateur connecté. */
/** Envoie un email de test à l'utilisateur pour diagnostiquer la configuration SMTP. */
router.post('/test-email', async (req, res) => {
  const user = res.locals.currentUser as UserRow;
  if (!hit(`test-email:${user.id}`, 5, 15 * 60_000)) {
    setFlash(req, 'error', 'Trop de tests d’envoi : réessayez dans quelques minutes.');
    return res.redirect('/profile');
  }
  try {
    await verifySmtp();
    await sendMail({
      to: user.email,
      subject: 'JobSearch — test d’envoi',
      text: `Bonjour ${user.name},

Si vous lisez ce message, l'envoi d'emails fonctionne (serveur ${env.smtp.host}:${env.smtp.port}).`,
    });
    setFlash(req, 'success', `Email de test envoyé à ${user.email} via ${env.smtp.host}:${env.smtp.port}. Vérifiez votre boîte (et les spams).`);
  } catch (err) {
    setFlash(req, 'error', err instanceof AppError ? err.message : `Échec du test : ${String(err)}`);
  }
  res.redirect('/profile');
});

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
    // Corps multipart : le jeton CSRF n'est lisible qu'après multer.
    if (!verifyCsrf(req)) {
      if (req.file) fs.promises.unlink(req.file.path).catch(() => undefined);
      return rejectCsrf(res);
    }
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
      removeCvFile(user);
      await pool.query('UPDATE users SET cv_path = ?, cv_filename = ? WHERE id = ?', [
        req.file.filename,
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
  const file = cvFilePath(user);
  if (!file) {
    setFlash(req, 'error', 'Aucun CV sur votre profil.');
    return res.redirect('/profile');
  }
  res.download(file, user.cv_filename ?? 'cv.pdf');
});

/** Page lecteur PDF intégré (PDF.js). */
router.get('/cv/view', (req, res) => {
  const user = res.locals.currentUser as UserRow;
  if (!cvFilePath(user)) {
    setFlash(req, 'error', 'Aucun CV sur votre profil.');
    return res.redirect('/profile');
  }
  res.render('cv-viewer', { title: 'Mon CV' });
});

/** Flux PDF brut consommé par le lecteur. */
router.get('/cv/file', (req, res) => {
  const user = res.locals.currentUser as UserRow;
  const file = cvFilePath(user);
  if (!file) {
    setFlash(req, 'error', 'Aucun CV sur votre profil.');
    return res.redirect('/profile');
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'inline; filename="cv.pdf"');
  res.sendFile(file);
});

export default router;
