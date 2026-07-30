import type { NextFunction, Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import type { UserRow } from '../types';

/** Redirige vers /login si l'utilisateur n'est pas connecté. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.session.userId) {
    res.redirect('/login');
    return;
  }
  next();
}

/** Charge l'utilisateur courant, le compteur de notifications et le flash dans res.locals. */
export async function loadLocals(req: Request, res: Response, next: NextFunction): Promise<void> {
  res.locals.currentUser = null;
  res.locals.unreadCount = 0;
  res.locals.flash = req.session.flash ?? null;
  delete req.session.flash;

  if (req.session.userId) {
    const [users] = await pool.query<UserRow[]>('SELECT * FROM users WHERE id = ?', [req.session.userId]);
    const user = users[0];
    if (user) {
      res.locals.currentUser = user;
      const [counts] = await pool.query<RowDataPacket[]>(
        'SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0',
        [user.id],
      );
      res.locals.unreadCount = counts[0].c as number;
    } else {
      req.session.userId = undefined;
    }
  }
  next();
}
