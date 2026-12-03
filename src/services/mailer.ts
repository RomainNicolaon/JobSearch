import nodemailer from 'nodemailer';
import { env } from '../config/env';
import { AppError } from '../types';

/** Serveur SMTP : celui de l'app (.env) ou la boîte personnelle d'un utilisateur. */
export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  /** Boîte personnelle (messages d'erreur adressés à l'utilisateur, pas à l'admin). */
  personal?: boolean;
}

const appSmtp: SmtpConfig = {
  host: env.smtp.host,
  port: env.smtp.port,
  secure: env.smtp.secure,
  user: env.smtp.user,
  pass: env.smtp.pass,
};

const appTransporter = nodemailer.createTransport({
  host: appSmtp.host,
  port: appSmtp.port,
  secure: appSmtp.secure,
  auth: appSmtp.user ? { user: appSmtp.user, pass: appSmtp.pass } : undefined,
});

function transportFor(cfg?: SmtpConfig) {
  if (!cfg) return appTransporter;
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    requireTLS: !cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
}

function assertAppSmtp(cfg?: SmtpConfig): void {
  if (!cfg && (!env.smtp.user || !env.smtp.pass)) {
    throw new AppError("Envoi d'email non configuré : renseignez SMTP_USER et SMTP_PASS dans le fichier .env.");
  }
}

export interface MailOptions {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Remplace MAIL_FROM (l'adresse doit rester celle du compte SMTP). */
  from?: { name: string; address: string };
  replyTo?: string;
  bcc?: string;
  attachments?: { filename: string; path: string }[];
}

/** Envoie un email, par le serveur de l'app ou par la boîte personnelle donnée. */
export async function sendMail(opts: MailOptions, cfg?: SmtpConfig): Promise<void> {
  assertAppSmtp(cfg);
  const transporter = transportFor(cfg);
  try {
    await transporter.sendMail({ ...opts, from: opts.from ?? env.smtp.from });
  } catch (err) {
    const c = cfg ?? appSmtp;
    console.error(`[mailer] échec d'envoi à ${opts.to} via ${c.host}:${c.port} :`, err);
    throw new AppError(explainSmtpError(err, cfg));
  } finally {
    if (cfg) transporter.close();
  }
}

/** Message lisible pour une erreur SMTP (nodemailer), avec le détail technique. */
export function explainSmtpError(err: unknown, cfg?: SmtpConfig): string {
  const e = err as { code?: string; responseCode?: number; response?: string; message?: string };
  const detail = (e.response || e.message || String(err)).slice(0, 200);
  const c = cfg ?? appSmtp;
  const where = `${c.host}:${c.port}`;
  if (e.code === 'EAUTH' || e.responseCode === 535) {
    return cfg?.personal
      ? `Votre messagerie (${where}) refuse l'identifiant ou le mot de passe. Pour Gmail ou Yahoo, il faut un « mot de passe d'application », pas votre mot de passe habituel. (${detail})`
      : `Le serveur d'envoi (${where}) refuse l'identifiant ou le mot de passe : vérifiez SMTP_USER et SMTP_PASS dans le .env du serveur. (${detail})`;
  }
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'EDNS', 'ENOTFOUND'].includes(e.code ?? '')) {
    return cfg?.personal
      ? `Impossible de joindre votre serveur d'envoi ${where} : vérifiez le serveur, le port et la sécurité (465 = SSL, 587 = STARTTLS). (${detail})`
      : `Impossible de joindre le serveur d'envoi ${where} : vérifiez SMTP_HOST, SMTP_PORT et SMTP_SECURE (465 = true, 587 = false). (${detail})`;
  }
  if (e.responseCode && e.responseCode >= 500) {
    return `Le serveur d'envoi a refusé le message (adresse destinataire ou expéditeur, pièce jointe…) : ${detail}`;
  }
  return `L'email n'a pas pu être envoyé : ${detail}`;
}

/** Vérifie la connexion et l'identification SMTP, sans rien envoyer. */
export async function verifySmtp(cfg?: SmtpConfig): Promise<void> {
  assertAppSmtp(cfg);
  const transporter = transportFor(cfg);
  try {
    await transporter.verify();
  } catch (err) {
    const c = cfg ?? appSmtp;
    console.error(`[mailer] vérification SMTP en échec (${c.host}:${c.port}) :`, err);
    throw new AppError(explainSmtpError(err, cfg));
  } finally {
    if (cfg) transporter.close();
  }
}

/** Adresse email nue de l'expéditeur configuré (MAIL_FROM peut être « Nom <adresse> »). */
export function senderAddress(): string {
  const match = env.smtp.from.match(/<([^>]+)>/);
  return (match ? match[1] : env.smtp.from).trim() || env.smtp.user;
}

// --- Gabarit d'email aux couleurs de l'app --------------------------------

export interface EmailBlock {
  title: string;
  subtitle?: string;
  url?: string;
}

export interface RenderEmailOptions {
  heading: string;
  intro?: string;
  blocks?: EmailBlock[];
  button?: { label: string; url: string };
  outro?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Construit un email HTML sombre « tech » cohérent avec l'interface. */
export function renderEmail(opts: RenderEmailOptions): string {
  const { heading, intro, blocks = [], button, outro } = opts;

  const introHtml = intro
    ? `<p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#cbd5e1;">${escapeHtml(intro)}</p>`
    : '';

  const blocksHtml = blocks
    .map((b) => {
      const title = b.url
        ? `<a href="${escapeHtml(b.url)}" style="color:#a5b4fc;text-decoration:none;font-weight:600;">${escapeHtml(b.title)}</a>`
        : `<span style="color:#f1f5f9;font-weight:600;">${escapeHtml(b.title)}</span>`;
      const subtitle = b.subtitle
        ? `<div style="margin-top:4px;font-size:13px;color:#94a3b8;">${escapeHtml(b.subtitle)}</div>`
        : '';
      return `<tr><td style="padding:14px 16px;background:#0f1526;border:1px solid #1e293b;border-radius:12px;">
        <div style="font-size:15px;">${title}</div>${subtitle}
      </td></tr><tr><td style="height:10px;line-height:10px;">&nbsp;</td></tr>`;
    })
    .join('');

  const buttonHtml = button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 4px;">
        <tr><td style="border-radius:12px;background:linear-gradient(90deg,#6366f1,#8b5cf6);">
          <a href="${escapeHtml(button.url)}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:12px;">${escapeHtml(button.label)}</a>
        </td></tr>
      </table>`
    : '';

  const outroHtml = outro
    ? `<p style="margin:20px 0 0;font-size:13px;line-height:1.6;color:#94a3b8;">${escapeHtml(outro)}</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="fr">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#05070f;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#05070f;padding:32px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#0b1120;border:1px solid #1e293b;border-radius:20px;overflow:hidden;">
        <tr><td style="padding:24px 28px;background:linear-gradient(90deg,#6366f1,#22d3ee);">
          <span style="font-size:20px;font-weight:700;color:#ffffff;letter-spacing:-0.3px;">💼 JobSearch</span>
        </td></tr>
        <tr><td style="padding:28px;">
          <h1 style="margin:0 0 16px;font-size:20px;font-weight:700;color:#ffffff;">${escapeHtml(heading)}</h1>
          ${introHtml}
          ${blocksHtml ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${blocksHtml}</table>` : ''}
          ${buttonHtml}
          ${outroHtml}
        </td></tr>
        <tr><td style="padding:18px 28px;border-top:1px solid #1e293b;">
          <span style="font-size:12px;color:#64748b;">JobSearch · propulsé par l'API France Travail · Trouvez, postulez, suivez.</span>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}
