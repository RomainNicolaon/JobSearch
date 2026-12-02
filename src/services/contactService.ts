import type { RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import type { FtOffer } from '../types';
import { findFreeContact, normalize, type ContactCategory } from './contactFinder';

export type { ContactCategory } from './contactFinder';

export type ContactSource = 'offre' | 'site' | 'devine';

export interface FoundContact {
  email: string;
  name: string | null;
  position: string | null;
  confidence: number | null;
  source: ContactSource;
}

const TECH_TITLE_RE =
  /d[ée]veloppeu|developer|devops|ing[ée]nieur (logiciel|syst[èe]me|r[ée]seau|data|cloud|informatique)|software|fullstack|full[- ]stack|front[- ]?end|back[- ]?end|data (scientist|engineer|analyst)|informatique|\bIT\b|cyber|s[ée]curit[ée] (informatique|des syst)|administrateur (syst[èe]me|r[ée]seau)|sysadmin|architecte (logiciel|cloud|si)|tech lead|\bSRE\b|\bQA\b|testeur|web|mobile|cloud/i;

/** Poste technique : code ROME informatique (M18xx) ou intitulé évocateur. */
export function categorizeOffer(offer: FtOffer): ContactCategory {
  if (offer.romeCode?.startsWith('M18')) return 'tech';
  return TECH_TITLE_RE.test(offer.intitule) ? 'tech' : 'hr';
}

/** Clé de cache d'une entreprise : minuscules, sans accents ni forme juridique. */
export function companyKey(name: string): string {
  return normalize(name)
    .replace(/\b(sas|sasu|sarl|eurl|sa|sci|snc|groupe|group)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// --- Cache + point d'entrée ------------------------------------------------------

const POSITIVE_TTL_DAYS = 60;
const NEGATIVE_TTL_DAYS = 14;

interface ContactRow extends RowDataPacket {
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  position: string | null;
  confidence: number | null;
  source: string;
}

function rowToContact(row: ContactRow): FoundContact | null {
  if (!row.email) return null;
  const name = [row.first_name, row.last_name].filter(Boolean).join(' ') || null;
  const source: ContactSource = row.source === 'devine' ? 'devine' : 'site';
  return { email: row.email, name, position: row.position, confidence: row.confidence, source };
}

export interface ContactLookup {
  contact: FoundContact | null;
  /** true si une recherche sur le web a été faite (sinon : email de l'offre ou cache). */
  usedLookup: boolean;
}

/**
 * Contact à qui envoyer la candidature : email de l'offre en priorité, sinon un
 * contact de l'entreprise trouvé gratuitement (registre + site web), mis en cache.
 * allowLookup=false : n'utilise que l'offre et le cache (aucune requête web).
 */
export async function findContactForOffer(offer: FtOffer, allowLookup = true): Promise<ContactLookup> {
  if (offer.contact?.courriel) {
    return {
      contact: { email: offer.contact.courriel, name: offer.contact.nom ?? null, position: null, confidence: null, source: 'offre' },
      usedLookup: false,
    };
  }
  const company = offer.entreprise?.nom?.trim();
  const key = company ? companyKey(company) : '';
  if (!company || !key) return { contact: null, usedLookup: false };
  const category = categorizeOffer(offer);

  // Les résultats Hunter d'avant (source 'hunter') restent valables.
  const [cached] = await pool.query<ContactRow[]>(
    `SELECT * FROM company_contacts
     WHERE company_key = ? AND category = ?
       AND found_at > NOW() - INTERVAL IF(email IS NULL, ?, ?) DAY`,
    [key, category, NEGATIVE_TTL_DAYS, POSITIVE_TTL_DAYS],
  );
  if (cached[0]) return { contact: rowToContact(cached[0]), usedLookup: false };
  if (!allowLookup) return { contact: null, usedLookup: false };

  const { domain, contact } = await findFreeContact(offer, category);
  await pool.query(
    `INSERT INTO company_contacts
       (company_key, category, company_name, domain, email, first_name, last_name, position, confidence, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE company_name = VALUES(company_name), domain = VALUES(domain), email = VALUES(email),
       first_name = VALUES(first_name), last_name = VALUES(last_name), position = VALUES(position),
       department = NULL, confidence = VALUES(confidence), source = VALUES(source), found_at = CURRENT_TIMESTAMP`,
    [
      key,
      category,
      company,
      domain,
      contact?.email ?? null,
      contact?.firstName ?? null,
      contact?.lastName ?? null,
      contact?.position ?? null,
      contact?.confidence ?? null,
      contact?.source ?? 'site',
    ],
  );
  if (!contact) return { contact: null, usedLookup: true };
  const name = [contact.firstName, contact.lastName].filter(Boolean).join(' ') || null;
  return {
    contact: { email: contact.email, name, position: contact.position, confidence: contact.confidence, source: contact.source },
    usedLookup: true,
  };
}
