import { pool } from '../config/db';
import { DEFAULT_COVER_LETTER } from '../constants';
import { AppError, ApplicationRow, FtOffer, UserRow } from '../types';
import { cvFilePath } from '../utils';
import { senderAddress, sendMail } from './mailer';

/** Remplace les variables {{poste}}, {{entreprise}}, {{nom}} dans le modèle. */
export function renderCoverLetter(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, key: string) => vars[key] ?? '');
}

/** URL externe de candidature/consultation de l'offre, si disponible. */
export function offerUrl(offer: FtOffer): string | null {
  return offer.origineOffre?.urlOrigine ?? offer.contact?.urlPostulation ?? null;
}

/** Candidature automatique : email avec lettre générée + CV en pièce jointe. */
export async function applyByEmail(user: UserRow, offer: FtOffer): Promise<void> {
  const to = offer.contact?.courriel;
  if (!to) {
    throw new AppError("Cette offre ne fournit pas d'email de contact : postulez via le site de l'offre.");
  }
  const cvPath = cvFilePath(user);
  if (!cvPath) {
    throw new AppError('Ajoutez votre CV à votre profil avant de postuler automatiquement.');
  }

  const [existing] = await pool.query<ApplicationRow[]>(
    'SELECT id FROM applications WHERE user_id = ? AND offer_id = ?',
    [user.id, offer.id],
  );
  if (existing.length > 0) {
    throw new AppError('Vous avez déjà postulé à cette offre.');
  }

  const letter = renderCoverLetter(user.cover_letter_template || DEFAULT_COVER_LETTER, {
    poste: offer.intitule,
    entreprise: offer.entreprise?.nom ?? 'votre entreprise',
    nom: user.name,
  });

  // Le SMTP (Gmail…) impose sa propre adresse d'expéditeur : on affiche le nom du
  // candidat, les réponses vont chez lui (replyTo) et il reçoit une copie (bcc).
  await sendMail({
    to,
    from: { name: `${user.name} (via JobSearch)`, address: senderAddress() },
    replyTo: user.email,
    bcc: user.email,
    subject: `Candidature au poste de ${offer.intitule} (offre n°${offer.id})`,
    text: letter,
    attachments: [{ filename: user.cv_filename ?? 'cv.pdf', path: cvPath }],
  });

  await pool.query(
    `INSERT INTO applications (user_id, offer_id, offer_title, company, offer_url, contact_email, method, status)
     VALUES (?, ?, ?, ?, ?, ?, 'email_auto', 'envoyee')`,
    [user.id, offer.id, offer.intitule, offer.entreprise?.nom ?? null, offerUrl(offer), to],
  );
}
