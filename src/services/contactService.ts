import type { RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import { env } from '../config/env';
import { AppError, type FtOffer } from '../types';

/** Catégorie de poste : détermine si l'on cherche un contact technique ou RH. */
export type ContactCategory = 'tech' | 'hr';

export interface FoundContact {
  email: string;
  name: string | null;
  position: string | null;
  confidence: number | null;
  source: 'offre' | 'hunter';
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
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\b(sas|sasu|sarl|eurl|sa|sci|snc|groupe|group)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// --- Hunter.io ---------------------------------------------------------------

interface HunterEmail {
  value: string;
  type: 'personal' | 'generic';
  confidence?: number;
  first_name?: string | null;
  last_name?: string | null;
  position?: string | null;
  department?: string | null;
  seniority?: string | null;
  verification?: { status?: string | null } | null;
}

interface HunterResponse {
  data?: { domain?: string | null; organization?: string | null; emails?: HunterEmail[] };
  errors?: { id?: string; code?: number; details?: string }[];
}

/** Départements Hunter interrogés selon la catégorie, du plus pertinent au moins pertinent. */
const DEPARTMENTS: Record<ContactCategory, string> = {
  tech: 'it,executive,management',
  hr: 'hr,management,executive',
};

/** Intitulés recherchés en priorité dans le champ position. */
const PREFERRED_POSITION: Record<ContactCategory, RegExp> = {
  tech: /\b(cto|chief technology|directeur (technique|des syst[èe]mes|informatique)|dsi|head of (engineering|tech)|vp engineering|engineering manager|tech(nical)? lead|lead dev|responsable (technique|informatique|des d[ée]veloppements))\b/i,
  hr: /\b(recrut|recruit|talent|ressources humaines|\brh\b|\bdrh\b|human resources|people|hr )/i,
};

const GENERIC_RECRUITING_RE = /^(recrutement|recruitment|recrute|jobs?|careers?|carrieres?|emploi|rh|hr|talents?|candidatures?)@/i;

async function hunterDomainSearch(params: Record<string, string>): Promise<HunterResponse['data'] | null> {
  const qs = new URLSearchParams({ ...params, limit: '10' });
  const res = await fetch(`https://api.hunter.io/v2/domain-search?${qs.toString()}`, {
    headers: { 'X-API-KEY': env.hunter.apiKey, Accept: 'application/json' },
  });
  const body = (await res.json().catch(() => ({}))) as HunterResponse;
  if (res.ok) return body.data ?? null;
  const details = body.errors?.[0]?.details ?? res.statusText;
  if (res.status === 401) throw new AppError('Clé API Hunter.io invalide (HUNTER_API_KEY).');
  if (res.status === 429) throw new AppError('Quota Hunter.io épuisé pour ce mois-ci.');
  if (res.status === 403) throw new AppError('Trop de requêtes Hunter.io, réessayez dans une minute.');
  throw new Error(`Hunter.io : erreur ${res.status} — ${details}`);
}

function score(e: HunterEmail, category: ContactCategory): number {
  let s = e.confidence ?? 0;
  const primaryDept = category === 'tech' ? 'it' : 'hr';
  if (e.department === primaryDept) s += 60;
  if (e.position && PREFERRED_POSITION[category].test(e.position)) s += 80;
  if (e.seniority === 'executive' || e.seniority === 'senior') s += 15;
  if (e.verification?.status === 'valid') s += 20;
  if (e.verification?.status === 'invalid') s -= 200;
  return s;
}

/**
 * Cherche le meilleur contact d'une entreprise sur Hunter.io.
 * 1er appel : personnes des services pertinents ; s'il ne renvoie rien (gratuit),
 * 2e appel : adresses génériques de recrutement (recrutement@, jobs@…).
 */
async function lookupHunter(company: string, category: ContactCategory) {
  const people = await hunterDomainSearch({ company, type: 'personal', department: DEPARTMENTS[category] });
  const candidates = (people?.emails ?? []).filter((e) => e.verification?.status !== 'invalid');
  if (candidates.length > 0) {
    const best = candidates.sort((a, b) => score(b, category) - score(a, category))[0];
    return { domain: people?.domain ?? null, email: best };
  }
  const generic = await hunterDomainSearch({ company, type: 'generic' });
  const genericEmails = generic?.emails ?? [];
  const best = genericEmails.find((e) => GENERIC_RECRUITING_RE.test(e.value)) ?? null;
  return { domain: generic?.domain ?? people?.domain ?? null, email: best };
}

// --- Cache + point d'entrée ------------------------------------------------------

const POSITIVE_TTL_DAYS = 60;
const NEGATIVE_TTL_DAYS = 30;

interface ContactRow extends RowDataPacket {
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  position: string | null;
  confidence: number | null;
  found_at: Date;
}

function rowToContact(row: ContactRow): FoundContact | null {
  if (!row.email) return null;
  const name = [row.first_name, row.last_name].filter(Boolean).join(' ') || null;
  return { email: row.email, name, position: row.position, confidence: row.confidence, source: 'hunter' };
}

export function hunterConfigured(): boolean {
  return Boolean(env.hunter.apiKey);
}

export interface ContactLookup {
  contact: FoundContact | null;
  /** true si un appel Hunter a été fait (sinon : email de l'offre ou cache). */
  usedApi: boolean;
}

/**
 * Contact à qui envoyer la candidature : email de l'offre en priorité, sinon un
 * contact RH ou tech de l'entreprise (selon le poste) trouvé via Hunter, mis en cache.
 * allowApi=false : n'utilise que l'offre et le cache (aucun crédit consommé).
 */
export async function findContactForOffer(offer: FtOffer, allowApi = true): Promise<ContactLookup> {
  if (offer.contact?.courriel) {
    return {
      contact: { email: offer.contact.courriel, name: offer.contact.nom ?? null, position: null, confidence: null, source: 'offre' },
      usedApi: false,
    };
  }
  const company = offer.entreprise?.nom?.trim();
  if (!company || !hunterConfigured()) return { contact: null, usedApi: false };

  const key = companyKey(company);
  if (!key) return { contact: null, usedApi: false };
  const category = categorizeOffer(offer);

  const [cached] = await pool.query<ContactRow[]>(
    `SELECT * FROM company_contacts
     WHERE company_key = ? AND category = ?
       AND found_at > NOW() - INTERVAL IF(email IS NULL, ?, ?) DAY`,
    [key, category, NEGATIVE_TTL_DAYS, POSITIVE_TTL_DAYS],
  );
  if (cached[0]) return { contact: rowToContact(cached[0]), usedApi: false };
  if (!allowApi) return { contact: null, usedApi: false };

  const { domain, email } = await lookupHunter(company, category);
  await pool.query(
    `INSERT INTO company_contacts
       (company_key, category, company_name, domain, email, first_name, last_name, position, department, confidence)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE company_name = VALUES(company_name), domain = VALUES(domain), email = VALUES(email),
       first_name = VALUES(first_name), last_name = VALUES(last_name), position = VALUES(position),
       department = VALUES(department), confidence = VALUES(confidence), found_at = CURRENT_TIMESTAMP`,
    [
      key,
      category,
      company,
      domain,
      email?.value ?? null,
      email?.first_name ?? null,
      email?.last_name ?? null,
      email?.position ?? null,
      email?.department ?? null,
      email?.confidence ?? null,
    ],
  );
  if (!email) return { contact: null, usedApi: true };
  const name = [email.first_name, email.last_name].filter(Boolean).join(' ') || null;
  return {
    contact: { email: email.value, name, position: email.position ?? null, confidence: email.confidence ?? null, source: 'hunter' },
    usedApi: true,
  };
}
