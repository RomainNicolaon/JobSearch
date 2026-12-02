import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

function str(name: string, fallback = ''): string {
  return process.env[name] ?? fallback;
}

const DEFAULT_SESSION_SECRET = 'dev-secret-a-changer';
const baseUrl = str('BASE_URL', 'http://localhost:3000');

export const env = {
  port: Number(str('PORT', '3000')),
  baseUrl,
  /** Production = NODE_ENV=production ou URL publique en HTTPS. */
  isProd: str('NODE_ENV') === 'production' || baseUrl.startsWith('https://'),
  sessionSecret: str('SESSION_SECRET', DEFAULT_SESSION_SECRET),
  /** Dossier des CV. Les chemins stockés en base sont relatifs à ce dossier. */
  uploadDir: path.resolve(str('UPLOAD_DIR', path.join(process.cwd(), 'uploads'))),

  admin: {
    email: str('ADMIN_EMAIL').trim().toLowerCase(),
  },

  db: {
    host: str('DB_HOST', 'localhost'),
    port: Number(str('DB_PORT', '3306')),
    user: str('DB_USER', 'root'),
    password: str('DB_PASSWORD', ''),
    database: str('DB_NAME', 'jobsearch'),
  },

  ft: {
    clientId: str('FT_CLIENT_ID'),
    clientSecret: str('FT_CLIENT_SECRET'),
  },

  contacts: {
    /** Recherches de contact sur le web au plus par exécution des alertes (durée du cron). */
    maxLookupsPerRun: Number(str('CONTACT_MAX_LOOKUPS_PER_RUN', '20')),
  },

  autoApply: {
    /** Candidatures envoyées par email au plus par jour et par utilisateur. */
    dailyLimit: Number(str('AUTO_APPLY_DAILY_LIMIT', '10')),
  },

  smtp: {
    host: str('SMTP_HOST', 'smtp.gmail.com'),
    port: Number(str('SMTP_PORT', '465')),
    secure: str('SMTP_SECURE', 'true') === 'true',
    user: str('SMTP_USER'),
    pass: str('SMTP_PASS'),
    from: str('MAIL_FROM', str('SMTP_USER')),
  },
};

/** Refuse de démarrer en production avec un secret de session faible ou absent. */
export function assertProductionConfig(): void {
  if (!env.isProd) return;
  if (env.sessionSecret === DEFAULT_SESSION_SECRET || env.sessionSecret.length < 32) {
    throw new Error(
      'SESSION_SECRET absent, par défaut ou trop court (32 caractères minimum) en production. ' +
        'Générez-en un : node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"',
    );
  }
}
