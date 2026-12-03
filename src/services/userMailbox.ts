/**
 * Boîte d'envoi personnelle de chaque utilisateur : ses candidatures partent
 * de sa propre adresse. Le mot de passe est chiffré en base (AES-256-GCM) avec
 * une clé tirée de SMTP_SECRET_KEY, ou à défaut de SESSION_SECRET.
 */
import crypto from 'crypto';
import { env } from '../config/env';
import type { UserRow } from '../types';
import type { SmtpConfig } from './mailer';

export interface MailboxPreset {
  label: string;
  host: string;
  port: number;
  secure: boolean;
  /** Domaines d'adresse reconnus automatiquement. */
  domains: string[];
  help?: string;
}

export const MAILBOX_PRESETS: Record<string, MailboxPreset> = {
  gmail: {
    label: 'Gmail',
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    domains: ['gmail.com', 'googlemail.com'],
    help: 'Activez la validation en deux étapes de votre compte Google, puis créez un « mot de passe d\'application » sur myaccount.google.com/apppasswords et collez-le ici (16 lettres). Votre mot de passe Google habituel ne fonctionnera pas.',
  },
  outlook: {
    label: 'Outlook / Hotmail / Live',
    host: 'smtp-mail.outlook.com',
    port: 587,
    secure: false,
    domains: ['outlook.com', 'outlook.fr', 'hotmail.com', 'hotmail.fr', 'live.com', 'live.fr', 'msn.com'],
    help: 'Microsoft désactive progressivement l\'envoi par mot de passe : si le test échoue, utilisez une autre adresse (Gmail, Orange…).',
  },
  yahoo: {
    label: 'Yahoo',
    host: 'smtp.mail.yahoo.com',
    port: 465,
    secure: true,
    domains: ['yahoo.com', 'yahoo.fr'],
    help: 'Créez un mot de passe d\'application dans la sécurité de votre compte Yahoo.',
  },
  orange: { label: 'Orange / Wanadoo', host: 'smtp.orange.fr', port: 465, secure: true, domains: ['orange.fr', 'wanadoo.fr'] },
  free: { label: 'Free', host: 'smtp.free.fr', port: 465, secure: true, domains: ['free.fr'] },
  sfr: { label: 'SFR', host: 'smtp.sfr.fr', port: 465, secure: true, domains: ['sfr.fr', 'neuf.fr'] },
  laposte: { label: 'La Poste', host: 'smtp.laposte.net', port: 465, secure: true, domains: ['laposte.net'] },
};

/** Ports SMTP autorisés (évite d'utiliser l'app pour sonder d'autres services). */
export const ALLOWED_SMTP_PORTS = [465, 587, 25, 2525];

export function detectPreset(email: string): string {
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  return Object.entries(MAILBOX_PRESETS).find(([, p]) => p.domains.includes(domain))?.[0] ?? 'custom';
}

function key(): Buffer {
  const secret = process.env.SMTP_SECRET_KEY || env.sessionSecret;
  return crypto.createHash('sha256').update(`jobsearch-smtp:${secret}`).digest();
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

/** null si la valeur est illisible (clé changée, donnée abîmée). */
export function decryptSecret(value: string): string | null {
  try {
    const [version, iv, tag, data] = value.split(':');
    if (version !== 'v1') return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** Vrai si l'utilisateur a configuré sa boîte d'envoi. */
export function hasMailbox(user: UserRow): boolean {
  return Boolean(user.smtp_email && user.smtp_host && user.smtp_port && user.smtp_user && user.smtp_pass_enc);
}

/** Configuration SMTP personnelle, ou null (non configurée ou mot de passe illisible). */
export function userSmtp(user: UserRow): SmtpConfig | null {
  if (!hasMailbox(user)) return null;
  const pass = decryptSecret(user.smtp_pass_enc!);
  if (!pass) return null;
  return {
    host: user.smtp_host!,
    port: user.smtp_port!,
    secure: Boolean(user.smtp_secure),
    user: user.smtp_user!,
    pass,
    personal: true,
  };
}
