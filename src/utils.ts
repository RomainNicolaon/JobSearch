import type { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { env } from './config/env';

export function setFlash(req: Request, type: 'success' | 'error', message: string): void {
  req.session.flash = { type, message };
}

/** Vrai pour une action envoyée par public/js/actions.js (fetch, sans rechargement). */
export function wantsJson(req: Request): boolean {
  return (req.get('accept') ?? '').includes('application/json');
}

/**
 * Fin d'une action : réponse JSON pour un appel fetch (message + données pour
 * mettre la page à jour), sinon message flash et redirection classique.
 */
export function reply(
  req: Request,
  res: Response,
  type: 'success' | 'error',
  message: string,
  redirect: string,
  data: Record<string, unknown> = {},
): void {
  if (wantsJson(req)) {
    res.json({ ok: type === 'success', message, ...data });
    return;
  }
  setFlash(req, type, message);
  res.redirect(redirect);
}

/** Chemin absolu du CV (cv_path est relatif à UPLOAD_DIR), ou null s'il n'existe pas. */
export function cvFilePath(user: { cv_path: string | null }): string | null {
  if (!user.cv_path) return null;
  const file = path.resolve(env.uploadDir, user.cv_path);
  return fs.existsSync(file) ? file : null;
}

/** Supprime le fichier CV d'un utilisateur, sans erreur s'il n'existe plus. */
export function removeCvFile(user: { cv_path: string | null }): void {
  if (!user.cv_path) return;
  fs.promises.unlink(path.resolve(env.uploadDir, user.cv_path)).catch(() => undefined);
}
