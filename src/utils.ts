import type { Request } from 'express';
import fs from 'fs';
import path from 'path';
import { env } from './config/env';

export function setFlash(req: Request, type: 'success' | 'error', message: string): void {
  req.session.flash = { type, message };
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
