import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';

// --- CSRF (jeton synchronisé stocké en session) -----------------------------

/** Routes multipart : le corps n'est lu qu'après multer, elles appellent verifyCsrf elles-mêmes. */
const MULTIPART_ROUTES = new Set(['/profile/cv']);

/**
 * Expose csrfToken() aux vues. Le jeton n'est créé (et la session enregistrée)
 * que lorsqu'une vue affiche un formulaire, pas à chaque visite anonyme.
 */
export function csrfLocals(req: Request, res: Response, next: NextFunction): void {
  res.locals.csrfToken = (): string => {
    if (!req.session.csrfToken) {
      req.session.csrfToken = crypto.randomBytes(32).toString('hex');
    }
    return req.session.csrfToken;
  };
  next();
}

/** Vrai si le jeton envoyé (champ _csrf ou en-tête x-csrf-token) correspond à la session. */
export function verifyCsrf(req: Request): boolean {
  const expected = req.session.csrfToken;
  const sent = (req.body as Record<string, unknown> | undefined)?._csrf ?? req.get('x-csrf-token');
  if (!expected || typeof sent !== 'string' || sent.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
}

export function rejectCsrf(res: Response, req?: Request): void {
  if (req && (req.get('accept') ?? '').includes('application/json')) {
    res.status(403).json({ ok: false, message: 'Votre session a expiré : rechargez la page et réessayez.' });
    return;
  }
  res.status(403).render('error', {
    title: 'Requête refusée',
    message: 'Votre session a expiré ou le formulaire est invalide. Rechargez la page et réessayez.',
  });
}

/** Vérifie le jeton sur toute requête qui modifie des données. */
export function csrfProtection(req: Request, res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.is('multipart/form-data')) {
    // Seules les routes prévues acceptent du multipart ; elles vérifient après multer.
    if (MULTIPART_ROUTES.has(req.path)) return next();
    return rejectCsrf(res, req);
  }
  if (!verifyCsrf(req)) return rejectCsrf(res, req);
  next();
}

// --- Limitation de débit (en mémoire, par processus) ------------------------

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}, 60_000).unref();

/** Compte une tentative ; renvoie false si la limite est dépassée sur la fenêtre. */
export function hit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  return bucket.count <= max;
}

export interface LimitRule {
  /** Préfixe de la clé (ex. 'login-ip'). */
  name: string;
  max: number;
  windowMs: number;
  /** Valeur identifiant le client (IP, email…). Ignorée si vide. */
  key: (req: Request) => string;
}

/**
 * Middleware qui applique plusieurs règles ; si l'une est dépassée, onLimit répond
 * (en général en ré-affichant le formulaire avec une erreur, statut 429).
 */
export function rateLimit(rules: LimitRule[], onLimit: (req: Request, res: Response) => void) {
  return (req: Request, res: Response, next: NextFunction): void => {
    for (const rule of rules) {
      const id = rule.key(req);
      if (id && !hit(`${rule.name}:${id}`, rule.max, rule.windowMs)) {
        res.status(429);
        onLimit(req, res);
        return;
      }
    }
    next();
  };
}

export const byIp = (req: Request): string => req.ip ?? '';
export const byEmail = (req: Request): string =>
  String((req.body as Record<string, unknown> | undefined)?.email ?? '').trim().toLowerCase();
