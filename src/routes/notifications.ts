import { Router } from 'express';
import { pool } from '../config/db';
import type { NotificationRow } from '../types';

const router = Router();

router.get('/', async (req, res) => {
  const [notifications] = await pool.query<NotificationRow[]>(
    'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100',
    [req.session.userId],
  );
  res.render('notifications/index', { title: 'Notifications', notifications });
});

router.post('/:id/read', async (req, res) => {
  await pool.query('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [
    req.params.id,
    req.session.userId,
  ]);
  res.redirect('/notifications');
});

router.post('/read-all', async (req, res) => {
  await pool.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.session.userId]);
  res.redirect('/notifications');
});

export default router;
