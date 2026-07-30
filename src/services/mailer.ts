import nodemailer from 'nodemailer';
import { env } from '../config/env';
import { AppError } from '../types';

const transporter = nodemailer.createTransport({
  host: env.smtp.host,
  port: env.smtp.port,
  secure: env.smtp.secure,
  auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
});

export interface MailOptions {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  attachments?: { filename: string; path: string }[];
}

export async function sendMail(opts: MailOptions): Promise<void> {
  if (!env.smtp.user || !env.smtp.pass) {
    throw new AppError('Envoi d\'email non configuré : renseignez SMTP_USER et SMTP_PASS dans le fichier .env.');
  }
  await transporter.sendMail({ from: env.smtp.from, ...opts });
}
