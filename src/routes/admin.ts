import { Router } from 'express';
import fs from 'fs';
import type { RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import { APPLICATION_STATUSES, CONTRACT_TYPES, EXPERIENCE_LEVELS } from '../constants';
import type { ApplicationRow, NotificationRow, SavedSearchRow, UserRow } from '../types';
import { setFlash } from '../utils';

const router = Router();

interface AdminUserRow extends RowDataPacket {
  id: number;
  name: string;
  email: string;
  is_admin: number;
  has_cv: number;
  created_at: Date;
  app_count: number;
  search_count: number;
  notif_count: number;
  last_application: Date | null;
}

/** Tableau de bord : statistiques globales + liste de tous les utilisateurs. */
router.get('/', async (_req, res) => {
  const [[totals]] = await pool.query<RowDataPacket[]>(
    `SELECT
       (SELECT COUNT(*) FROM users) AS users,
       (SELECT COUNT(*) FROM applications) AS applications,
       (SELECT COUNT(*) FROM saved_searches) AS searches,
       (SELECT COUNT(*) FROM notifications) AS notifications`,
  );

  const [users] = await pool.query<AdminUserRow[]>(
    `SELECT u.id, u.name, u.email, u.is_admin, u.created_at,
            (u.cv_path IS NOT NULL) AS has_cv,
            (SELECT COUNT(*) FROM applications a WHERE a.user_id = u.id) AS app_count,
            (SELECT COUNT(*) FROM saved_searches s WHERE s.user_id = u.id) AS search_count,
            (SELECT COUNT(*) FROM notifications n WHERE n.user_id = u.id) AS notif_count,
            (SELECT MAX(a.applied_at) FROM applications a WHERE a.user_id = u.id) AS last_application
     FROM users u
     ORDER BY u.created_at DESC`,
  );

  res.render('admin/index', { title: 'Administration', totals, users });
});

/** Détail d'un utilisateur : profil + activité (candidatures, recherches, notifications). */
router.get('/users/:id', async (req, res) => {
  const id = Number(req.params.id);
  const [users] = Number.isInteger(id)
    ? await pool.query<UserRow[]>('SELECT * FROM users WHERE id = ?', [id])
    : [[] as UserRow[]];
  const user = users[0];
  if (!user) {
    return res.status(404).render('error', { title: 'Introuvable', message: 'Cet utilisateur n\'existe pas.' });
  }

  const [applications] = await pool.query<ApplicationRow[]>(
    'SELECT * FROM applications WHERE user_id = ? ORDER BY applied_at DESC',
    [id],
  );
  const [searches] = await pool.query<SavedSearchRow[]>(
    'SELECT * FROM saved_searches WHERE user_id = ? ORDER BY created_at DESC',
    [id],
  );
  const [notifications] = await pool.query<NotificationRow[]>(
    'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
    [id],
  );

  res.render('admin/user', {
    title: `Utilisateur — ${user.name}`,
    user,
    applications,
    searches,
    notifications,
    statuses: APPLICATION_STATUSES,
    contractTypes: CONTRACT_TYPES,
    experienceLevels: EXPERIENCE_LEVELS,
  });
});

/** Supprime un utilisateur et toutes ses données (cascade). */
router.post('/users/:id/delete', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    setFlash(req, 'error', 'Utilisateur introuvable.');
    return res.redirect('/admin');
  }
  if (id === req.session.userId) {
    setFlash(req, 'error', 'Vous ne pouvez pas supprimer votre propre compte.');
    return res.redirect(`/admin/users/${id}`);
  }

  const [rows] = await pool.query<UserRow[]>('SELECT cv_path FROM users WHERE id = ?', [id]);
  const user = rows[0];
  if (!user) {
    setFlash(req, 'error', 'Utilisateur introuvable.');
    return res.redirect('/admin');
  }

  await pool.query('DELETE FROM users WHERE id = ?', [id]);
  if (user.cv_path) {
    fs.promises.unlink(user.cv_path).catch(() => undefined);
  }
  setFlash(req, 'success', 'Utilisateur supprimé.');
  res.redirect('/admin');
});

export default router;
