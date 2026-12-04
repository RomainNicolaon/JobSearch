import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import { env } from '../config/env';
import { DEFAULT_COVER_LETTER, DEFAULT_SPONTANEOUS_LETTER } from '../constants';
import { AppError, type ApplicationRow, type FtOffer, type PendingApplicationRow, type UserRow } from '../types';
import { cvFilePath } from '../utils';
import { salutationFor } from './contactGender';
import { applyGender } from './gender';
import { userSmtp } from './userMailbox';
import { findContactForOffer, type ContactSource, type FoundContact } from './contactService';
import { senderAddress, sendMail } from './mailer';

/** Remplace les variables {{poste}}, {{entreprise}}, {{nom}}, {{contact}}, {{salutation}} du modèle. */
export function renderCoverLetter(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, key: string) => vars[key] ?? '');
}

/** URL externe de candidature/consultation de l'offre, si disponible. */
export function offerUrl(offer: FtOffer): string | null {
  if (offer.spontaneous && offer.siren) return `https://annuaire-entreprises.data.gouv.fr/entreprise/${offer.siren}`;
  return offer.origineOffre?.urlOrigine ?? offer.contact?.urlPostulation ?? null;
}

/** Objet et corps de l'email de candidature, prêts à être relus. */
export function buildDraft(user: UserRow, offer: FtOffer, contact: Pick<FoundContact, 'name'> | null): { subject: string; body: string } {
  const contactName = contact?.name ?? '';
  const template = offer.spontaneous
    ? user.spontaneous_letter_template || DEFAULT_SPONTANEOUS_LETTER
    : user.cover_letter_template || DEFAULT_COVER_LETTER;
  const filled = renderCoverLetter(template, {
    poste: offer.intitule,
    entreprise: offer.entreprise?.nom ?? 'votre entreprise',
    nom: user.name,
    contact: contactName,
    salutation: salutationFor(contactName),
  });
  const body = applyGender(filled, user.gender);
  const subject = offer.spontaneous
    ? `Candidature spontanée — ${offer.intitule}`
    : `Candidature au poste de ${offer.intitule} (offre n°${offer.id})`;
  return { subject, body };
}

/** Candidatures envoyées par email aujourd'hui par cet utilisateur. */
export async function sentToday(userId: number): Promise<number> {
  const [[row]] = await pool.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS c FROM applications WHERE user_id = ? AND method = 'email_auto' AND applied_at >= CURDATE()",
    [userId],
  );
  return row.c as number;
}

export interface ApplicationDraft {
  offerId: string;
  offerTitle: string;
  company: string | null;
  offerUrl: string | null;
  to: string;
  contactName: string | null;
  contactPosition: string | null;
  contactSource: ContactSource;
  subject: string;
  body: string;
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * Envoie la candidature (lettre + CV en pièce jointe) et l'ajoute au suivi.
 * Vérifie le CV, le doublon et le plafond quotidien d'envois.
 */
export async function sendApplication(user: UserRow, draft: ApplicationDraft): Promise<void> {
  if (!EMAIL_RE.test(draft.to)) throw new AppError(`Adresse du destinataire invalide : ${draft.to}`);
  const cvPath = cvFilePath(user);
  if (!cvPath) throw new AppError('Ajoutez votre CV à votre profil avant de postuler automatiquement.');

  const [existing] = await pool.query<ApplicationRow[]>(
    'SELECT id FROM applications WHERE user_id = ? AND offer_id = ?',
    [user.id, draft.offerId],
  );
  if (existing.length > 0) throw new AppError('Vous avez déjà postulé à cette offre.');

  if ((await sentToday(user.id)) >= env.autoApply.dailyLimit) {
    throw new AppError(
      `Limite de ${env.autoApply.dailyLimit} candidatures par email atteinte pour aujourd'hui. Réessayez demain.`,
    );
  }

  const attachments = [{ filename: user.cv_filename ?? 'cv.pdf', path: cvPath }];
  const own = userSmtp(user);
  if (own) {
    // Boîte personnelle : le mail part vraiment de l'adresse du candidat. Gmail
    // range lui-même l'envoi dans « Messages envoyés » ; ailleurs, copie cachée.
    await sendMail(
      {
        to: draft.to,
        from: { name: user.name, address: user.smtp_email! },
        bcc: own.host === 'smtp.gmail.com' ? undefined : user.smtp_email!,
        subject: draft.subject,
        text: draft.body,
        attachments,
      },
      own,
    );
  } else {
    // Serveur de l'app : il impose son adresse d'expéditeur. On affiche le nom du
    // candidat, les réponses vont chez lui (replyTo) et il reçoit une copie (bcc).
    await sendMail({
      to: draft.to,
      from: { name: user.name, address: senderAddress() },
      replyTo: user.email,
      bcc: user.email,
      subject: draft.subject,
      text: draft.body,
      attachments,
    });
  }

  await pool.query(
    `INSERT INTO applications
       (user_id, offer_id, offer_title, company, offer_url, contact_email, contact_name, contact_position, contact_source, method, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'email_auto', 'envoyee')`,
    [
      user.id,
      draft.offerId,
      draft.offerTitle,
      draft.company,
      draft.offerUrl,
      draft.to,
      draft.contactName,
      draft.contactPosition,
      draft.contactSource,
    ],
  );
}

/** Candidature directe à l'email fourni par l'offre (bouton de la page offre). */
export async function applyByEmail(user: UserRow, offer: FtOffer): Promise<void> {
  const to = offer.contact?.courriel;
  if (!to) {
    throw new AppError("Cette offre ne fournit pas d'email de contact : préparez une candidature avec un contact trouvé.");
  }
  const contact: FoundContact = { email: to, name: offer.contact?.nom ?? null, position: null, confidence: null, source: 'offre' };
  const { subject, body } = buildDraft(user, offer, contact);
  await sendApplication(user, {
    offerId: offer.id,
    offerTitle: offer.intitule,
    company: offer.entreprise?.nom ?? null,
    offerUrl: offerUrl(offer),
    to,
    contactName: contact.name,
    contactPosition: null,
    contactSource: 'offre',
    subject,
    body,
  });
}

export type QueueResult =
  | { status: 'queued'; usedLookup: boolean }
  | { status: 'skipped'; reason: 'already' | 'no_contact' | 'no_cv'; usedLookup: boolean };

/**
 * Prépare une candidature dans la file « À valider » : trouve le contact,
 * remplit la lettre, sans rien envoyer. allowLookup=false : pas de recherche web.
 */
export async function queueOffer(
  user: UserRow,
  offer: FtOffer,
  searchId: number | null,
  allowLookup = true,
): Promise<QueueResult> {
  if (!cvFilePath(user)) return { status: 'skipped', reason: 'no_cv', usedLookup: false };

  const [dupes] = await pool.query<RowDataPacket[]>(
    `SELECT 1 FROM applications WHERE user_id = ? AND offer_id = ?
     UNION SELECT 1 FROM pending_applications WHERE user_id = ? AND offer_id = ?`,
    [user.id, offer.id, user.id, offer.id],
  );
  if (dupes.length > 0) return { status: 'skipped', reason: 'already', usedLookup: false };

  const { contact, usedLookup } = await findContactForOffer(offer, allowLookup);
  if (!contact) return { status: 'skipped', reason: 'no_contact', usedLookup };

  const { subject, body } = buildDraft(user, offer, contact);
  const [result] = await pool.query<ResultSetHeader>(
    `INSERT IGNORE INTO pending_applications
       (user_id, search_id, offer_id, offer_title, company, offer_url, contact_email, contact_name,
        contact_position, contact_source, contact_confidence, subject, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      user.id,
      searchId,
      offer.id,
      offer.intitule,
      offer.entreprise?.nom ?? null,
      offerUrl(offer),
      contact.email,
      contact.name,
      contact.position,
      contact.source,
      contact.confidence,
      subject,
      body,
    ],
  );
  return result.affectedRows > 0 ? { status: 'queued', usedLookup } : { status: 'skipped', reason: 'already', usedLookup };
}

/** Envoie une candidature de la file, éventuellement avec destinataire / texte modifiés. */
export async function sendPending(
  user: UserRow,
  id: number,
  edits: { to?: string; subject?: string; body?: string } = {},
): Promise<PendingApplicationRow> {
  const [rows] = await pool.query<PendingApplicationRow[]>(
    "SELECT * FROM pending_applications WHERE id = ? AND user_id = ? AND status IN ('pending', 'failed')",
    [id, user.id],
  );
  const item = rows[0];
  if (!item) throw new AppError('Candidature introuvable ou déjà traitée.');

  const to = edits.to?.trim() || item.contact_email;
  const subject = edits.subject?.trim() || item.subject;
  const body = edits.body?.trim() || item.body;
  try {
    await sendApplication(user, {
      offerId: item.offer_id,
      offerTitle: item.offer_title,
      company: item.company,
      offerUrl: item.offer_url,
      to,
      contactName: to === item.contact_email ? item.contact_name : null,
      contactPosition: to === item.contact_email ? item.contact_position : null,
      contactSource: item.contact_source as ContactSource,
      subject,
      body,
    });
  } catch (err) {
    if (!(err instanceof AppError)) console.error(`[apply] envoi de la candidature ${item.id} en échec :`, err);
    const message = err instanceof AppError ? err.message : `L'email n'a pas pu être envoyé : ${String((err as Error)?.message ?? err).slice(0, 200)}`;
    // Doublon ou limite du jour : la candidature reste en attente, sans être marquée en échec.
    const transient = err instanceof AppError && /Limite de|déjà postulé/.test(message);
    if (!transient) {
      await pool.query(
        "UPDATE pending_applications SET status = 'failed', error = ?, contact_email = ?, subject = ?, body = ? WHERE id = ?",
        [message.slice(0, 500), to, subject, body, item.id],
      );
    }
    throw err instanceof AppError ? err : new AppError(message);
  }
  await pool.query(
    "UPDATE pending_applications SET status = 'sent', error = NULL, contact_email = ?, subject = ?, body = ?, processed_at = NOW() WHERE id = ?",
    [to, subject, body, item.id],
  );
  return item;
}
