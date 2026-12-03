import bcrypt from 'bcryptjs';
import { Router } from 'express';
import fs from 'fs';
import multer from 'multer';
import { pool } from '../config/db';
import { DEFAULT_COVER_LETTER, DEFAULT_SPONTANEOUS_LETTER } from '../constants';
import { AppError, UserRow } from '../types';
import { env } from '../config/env';
import { hit, rejectCsrf, verifyCsrf } from '../middleware/security';
import { hostIsPublic } from '../services/contactFinder';
import { sendMail, verifySmtp } from '../services/mailer';
import {
  ALLOWED_SMTP_PORTS,
  decryptSecret,
  detectPreset,
  encryptSecret,
  hasMailbox,
  MAILBOX_PRESETS,
  userSmtp,
} from '../services/userMailbox';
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
  const user = res.locals.currentUser as UserRow;
  res.render('profile', {
    title: 'Mon profil',
    mailboxPresets: MAILBOX_PRESETS,
    mailboxProvider: user.smtp_host
      ? (Object.entries(MAILBOX_PRESETS).find(([, p]) => p.host === user.smtp_host)?.[0] ?? 'custom')
      : detectPreset(user.email),
    mailboxBroken: hasMailbox(user) && !userSmtp(user),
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

/**
 * Envoie un email de test à l'utilisateur : par sa boîte personnelle si elle est
 * configurée (comme ses candidatures), sinon par le serveur de l'app.
 */
router.post('/test-email', async (req, res) => {
  const user = res.locals.currentUser as UserRow;
  if (!hit(`test-email:${user.id}`, 5, 15 * 60_000)) {
    setFlash(req, 'error', 'Trop de tests d’envoi : réessayez dans quelques minutes.');
    return res.redirect('/profile');
  }
  const own = userSmtp(user);
  if (hasMailbox(user) && !own) {
    setFlash(req, 'error', 'Le mot de passe de votre boîte d’envoi est illisible (clé du serveur changée) : enregistrez-la de nouveau.');
    return res.redirect('/profile');
  }
  const to = own ? user.smtp_email! : user.email;
  const via = own ? `votre boîte ${user.smtp_email}` : `le serveur de l'app (${env.smtp.host})`;
  try {
    await sendMail(
      {
        to,
        from: own ? { name: user.name, address: user.smtp_email! } : undefined,
        subject: 'JobSearch — test d’envoi',
        text: `Bonjour ${user.name},\n\nSi vous lisez ce message, vos candidatures peuvent partir par ${via}.`,
      },
      own ?? undefined,
    );
    setFlash(req, 'success', `Email de test envoyé à ${to} par ${via}. Vérifiez votre boîte (et les spams).`);
  } catch (err) {
    setFlash(req, 'error', err instanceof AppError ? err.message : `Échec du test : ${String(err)}`);
  }
  res.redirect('/profile');
});

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

/**
 * Enregistre la boîte d'envoi personnelle, après avoir vérifié la connexion :
 * une configuration qui ne marche pas n'est jamais enregistrée.
 */
router.post('/mailbox', async (req, res) => {
  const user = res.locals.currentUser as UserRow;
  if (!hit(`mailbox:${user.id}`, 10, 15 * 60_000)) {
    setFlash(req, 'error', 'Trop de tentatives : réessayez dans quelques minutes.');
    return res.redirect('/profile#mailbox');
  }
  const email = String(req.body.smtp_email || '').trim().toLowerCase();
  const providerKey = String(req.body.provider || '');
  const preset = MAILBOX_PRESETS[providerKey];
  const host = (preset?.host ?? String(req.body.smtp_host || '')).trim().toLowerCase();
  const port = preset?.port ?? Number(req.body.smtp_port);
  const secure = preset?.secure ?? req.body.smtp_secure === 'ssl';
  const login = String(req.body.smtp_user || '').trim() || email;
  // Les mots de passe d'application Gmail / Yahoo s'affichent par blocs de 4 lettres.
  let pass = String(req.body.smtp_pass || '');
  pass = providerKey === 'gmail' || providerKey === 'yahoo' ? pass.replace(/\s+/g, '') : pass.trim();
  // Mot de passe laissé vide : on garde celui déjà enregistré (même boîte).
  if (!pass && user.smtp_pass_enc && user.smtp_user === login && user.smtp_host === host) {
    pass = decryptSecret(user.smtp_pass_enc) ?? '';
  }

  const fail = (message: string) => {
    setFlash(req, 'error', message);
    res.redirect('/profile#mailbox');
  };
  if (!EMAIL_RE.test(email) || email.length > 255) return fail('Adresse email invalide.');
  if (!HOST_RE.test(host)) return fail('Serveur d’envoi (SMTP) invalide, par exemple smtp.exemple.fr.');
  if (!ALLOWED_SMTP_PORTS.includes(port)) return fail(`Port non autorisé : utilisez ${ALLOWED_SMTP_PORTS.join(', ')}.`);
  if (!pass) return fail('Indiquez le mot de passe de la boîte.');
  if (!(await hostIsPublic(host))) return fail('Ce serveur d’envoi est introuvable ou n’est pas une adresse publique.');

  const cfg = { host, port, secure, user: login, pass, personal: true };
  try {
    await verifySmtp(cfg);
  } catch (err) {
    return fail(`Boîte non enregistrée — ${err instanceof AppError ? err.message : String(err)}`);
  }
  await pool.query(
    `UPDATE users SET smtp_email = ?, smtp_host = ?, smtp_port = ?, smtp_secure = ?, smtp_user = ?, smtp_pass_enc = ?
     WHERE id = ?`,
    [email, host, port, secure ? 1 : 0, login, encryptSecret(pass), user.id],
  );
  setFlash(req, 'success', `Connexion réussie : vos candidatures partiront désormais de ${email}. Utilisez « Tester l'envoi » pour recevoir un email de contrôle.`);
  res.redirect('/profile#mailbox');
});

router.post('/mailbox/delete', async (req, res) => {
  await pool.query(
    `UPDATE users SET smtp_email = NULL, smtp_host = NULL, smtp_port = NULL, smtp_secure = NULL, smtp_user = NULL, smtp_pass_enc = NULL
     WHERE id = ?`,
    [req.session.userId],
  );
  setFlash(req, 'success', 'Boîte d’envoi retirée : vos candidatures partiront par le serveur de l’app.');
  res.redirect('/profile#mailbox');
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
