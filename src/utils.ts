import type { Request } from 'express';

export function setFlash(req: Request, type: 'success' | 'error', message: string): void {
  req.session.flash = { type, message };
}
