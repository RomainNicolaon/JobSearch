import dotenv from 'dotenv';

dotenv.config();

function str(name: string, fallback = ''): string {
  return process.env[name] ?? fallback;
}

export const env = {
  port: Number(str('PORT', '3000')),
  baseUrl: str('BASE_URL', 'http://localhost:3000'),
  sessionSecret: str('SESSION_SECRET', 'dev-secret-a-changer'),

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

  smtp: {
    host: str('SMTP_HOST', 'smtp.gmail.com'),
    port: Number(str('SMTP_PORT', '465')),
    secure: str('SMTP_SECURE', 'true') === 'true',
    user: str('SMTP_USER'),
    pass: str('SMTP_PASS'),
    from: str('MAIL_FROM', str('SMTP_USER')),
  },

  alerts: {
    enabled: str('ALERTS_ENABLED', 'true') === 'true',
    cron: str('ALERTS_CRON', '0 */2 * * *'),
  },
};
