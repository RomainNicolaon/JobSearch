/**
 * Prospection : entreprises susceptibles de recruter pour un métier, même sans offre
 * publiée. Les secteurs (codes NAF) sont déduits des offres France Travail du métier,
 * puis l'API Recherche d'entreprises liste les entreprises actives de ces secteurs
 * dans la zone choisie. Les candidatures spontanées sont préparées en tâche de fond.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db';
import type { FtOffer, UserRow } from '../types';
import { queueOffer } from './applyService';
import { searchOffers } from './franceTravail';
import { toApiParams, type SearchCriteria } from './searchCriteria';

const API = 'https://recherche-entreprises.api.gouv.fr';
export const PROSPECT_PAGE_SIZE = 25; // maximum de l'API

/**
 * Secteurs écartés : intérim et placement (publient pour d'autres), holdings et
 * sièges sociaux (n'embauchent pas pour le métier lui-même).
 */
const STAFFING_NAF = new Set(['78.10Z', '78.20Z', '78.30Z', '64.20Z', '70.10Z']);

export interface Activity {
  code: string;
  label: string;
  /** Nombre d'offres du métier publiées par des entreprises de ce secteur. */
  count: number;
}

/** Secteurs (NAF) qui recrutent pour ces critères, d'après jusqu'à 150 offres récentes. */
export async function deriveActivities(criteria: SearchCriteria): Promise<Activity[]> {
  const params = toApiParams(criteria);
  delete params.sort;
  const { offers } = await searchOffers(params, 0, 150);
  const counts = new Map<string, Activity>();
  for (const o of offers) {
    if (!o.codeNAF || STAFFING_NAF.has(o.codeNAF)) continue;
    const a = counts.get(o.codeNAF) ?? { code: o.codeNAF, label: o.secteurActiviteLibelle ?? o.codeNAF, count: 0 };
    a.count += 1;
    counts.set(o.codeNAF, a);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 10);
}

/**
 * Secteurs cochés par défaut : le secteur dominant, ceux de la même division NAF
 * (62.01Z, 62.02A, 62.03Z…) et ceux qui pèsent au moins la moitié du dominant (3 offres minimum).
 */
export function defaultActivities(activities: Activity[]): string[] {
  const top = activities[0];
  if (!top) return [];
  const division = top.code.slice(0, 2);
  return activities
    .filter((a) => a === top || a.code.startsWith(division) || a.count >= Math.max(3, top.count * 0.5))
    .map((a) => a.code)
    .slice(0, 5);
}

/** Tranches d'effectif INSEE regroupées. */
export const SIZE_GROUPS: Record<string, { label: string; codes: string[] }> = {
  tpe: { label: '3 à 9 salariés', codes: ['02', '03'] },
  pe: { label: '10 à 49', codes: ['11', '12'] },
  me: { label: '50 à 249', codes: ['21', '22', '31'] },
  ge: { label: '250 et plus', codes: ['32', '41', '42', '51', '52', '53'] },
};
export const DEFAULT_SIZES = ['tpe', 'pe', 'me'];

/**
 * Portée de la recherche : les secteurs qui publient des offres pour ce métier,
 * de grands secteurs choisis (un développeur ou un comptable travaille aussi
 * dans une assurance, une banque, une industrie…), ou tous les secteurs.
 */
export type ProspectScope = 'metier' | 'sections' | 'tous';
export const PROSPECT_SCOPES: Record<ProspectScope, string> = {
  metier: 'Secteurs qui recrutent ce métier',
  sections: 'Grands secteurs au choix',
  tous: 'Tous les secteurs',
};

/** Sections de la nomenclature NAF (filtre section_activite_principale). */
export const NAF_SECTIONS: Record<string, string> = {
  A: 'Agriculture, sylviculture, pêche',
  B: 'Industries extractives',
  C: 'Industrie manufacturière',
  D: 'Énergie (électricité, gaz)',
  E: 'Eau, déchets, dépollution',
  F: 'Construction, BTP',
  G: 'Commerce, réparation auto',
  H: 'Transports, logistique',
  I: 'Hôtellerie, restauration',
  J: 'Information, communication, informatique',
  K: 'Banque, finance, assurance',
  L: 'Immobilier',
  M: 'Conseil, ingénierie, activités techniques',
  N: 'Services administratifs et de soutien',
  O: 'Administration publique',
  P: 'Enseignement',
  Q: 'Santé, action sociale',
  R: 'Arts, spectacles, loisirs',
  S: 'Associations, autres services',
};

/** Filtre de secteur d'une recherche d'entreprises (aucun = tous les secteurs). */
export interface SectorFilter {
  naf?: string[];
  sections?: string[];
}

const EFFECTIF_LABELS: Record<string, string> = {
  '01': '1 ou 2 salariés', '02': '3 à 5 salariés', '03': '6 à 9 salariés', '11': '10 à 19 salariés',
  '12': '20 à 49 salariés', '21': '50 à 99 salariés', '22': '100 à 199 salariés', '31': '200 à 249 salariés',
  '32': '250 à 499 salariés', '41': '500 à 999 salariés', '42': '1 000 à 1 999 salariés',
  '51': '2 000 à 4 999 salariés', '52': '5 000 à 9 999 salariés', '53': '10 000 salariés et plus',
};

export interface Company {
  siren: string;
  name: string;
  naf: string | null;
  /** Grand secteur (section NAF), en clair. */
  sector: string | null;
  effectif: string | null;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  /** État pour l'utilisateur : envoyée, à valider, en préparation… */
  status?: string;
  /** Vrai si la candidature peut être préparée de nouveau (ignorée, sans contact, en échec). */
  retryable?: boolean;
  /** Écartée par l'utilisateur (masquée par défaut). */
  ignored?: boolean;
}

export interface CompanySearch {
  companies: Company[];
  total: number;
  totalPages: number;
}

// --- Communes dans un rayon ------------------------------------------------------
// near_point de l'API ignore les filtres (taille, état) : on calcule nous-mêmes les
// communes proches à partir des centres de toutes les communes (cache 24 h).

interface CommuneCentre {
  code: string;
  lat: number;
  lon: number;
}

const MAX_COMMUNES = 300;
let communesCache: { at: number; list: Promise<CommuneCentre[]> } | null = null;

function allCommunes(): Promise<CommuneCentre[]> {
  if (communesCache && Date.now() - communesCache.at < 24 * 3600 * 1000) return communesCache.list;
  const list = fetch('https://geo.api.gouv.fr/communes?fields=code,centre&format=json', { signal: AbortSignal.timeout(20000) })
    .then((r) => r.json() as Promise<{ code: string; centre?: { coordinates?: [number, number] } }[]>)
    .then((rows) =>
      rows
        .filter((r) => r.centre?.coordinates)
        .map((r) => ({ code: r.code, lon: r.centre!.coordinates![0], lat: r.centre!.coordinates![1] })),
    );
  communesCache = { at: Date.now(), list };
  list.catch(() => (communesCache = null));
  return list;
}

function km(a: CommuneCentre, b: CommuneCentre): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** Codes INSEE des communes à moins de radius km (les plus proches d'abord). */
export async function communesAround(code: string, radius: number): Promise<string[]> {
  const list = await allCommunes();
  const centre = list.find((c) => c.code === code);
  if (!centre) return [code];
  return list
    .map((c) => ({ code: c.code, d: km(centre, c) }))
    .filter((c) => c.d <= radius)
    .sort((a, b) => a.d - b.d)
    .slice(0, MAX_COMMUNES)
    .map((c) => c.code);
}

/** Entreprises actives des secteurs choisis, dans la zone des critères. */
export async function searchCompanies(
  sector: SectorFilter,
  criteria: SearchCriteria,
  sizes: string[],
  page: number,
): Promise<CompanySearch> {
  const qs = new URLSearchParams({
    etat_administratif: 'A',
    per_page: String(PROSPECT_PAGE_SIZE),
    page: String(page + 1),
  });
  if (sector.naf?.length) qs.set('activite_principale', sector.naf.join(','));
  else if (sector.sections?.length) qs.set('section_activite_principale', sector.sections.join(','));
  const effectifs = sizes.flatMap((s) => SIZE_GROUPS[s]?.codes ?? []);
  if (effectifs.length) qs.set('tranche_effectif_salarie', effectifs.join(','));

  if (criteria.lieuType === 'commune' && criteria.lieuCode) {
    const radius = criteria.distance ?? 10;
    const communes = radius > 0 ? await communesAround(criteria.lieuCode, radius).catch(() => [criteria.lieuCode!]) : [criteria.lieuCode];
    qs.set('code_commune', communes.join(','));
  } else if (criteria.lieuType === 'departement' && criteria.lieuCode) {
    qs.set('departement', criteria.lieuCode);
  } else if (criteria.lieuType === 'region' && criteria.lieuCode) {
    qs.set('region', criteria.lieuCode);
  }

  const res = await fetch(`${API}/search?${qs.toString()}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (res.status === 429) throw new Error('API Recherche d\'entreprises : trop de requêtes, réessayez dans un instant.');
  if (!res.ok) throw new Error(`API Recherche d'entreprises : erreur ${res.status} — ${(await res.text()).slice(0, 200)}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json()) as { results?: any[]; total_results?: number; total_pages?: number };

  const companies: Company[] = (data.results ?? []).map((r) => {
    // Établissement situé dans la zone recherchée, sinon le siège.
    const place = r.matching_etablissements?.[0] ?? r.siege ?? {};
    return {
      siren: r.siren,
      name: r.nom_complet ?? r.nom_raison_sociale ?? r.siren,
      naf: r.activite_principale ?? null,
      sector: NAF_SECTIONS[r.section_activite_principale] ?? null,
      effectif: EFFECTIF_LABELS[r.tranche_effectif_salarie] ?? null,
      address: place.adresse ?? null,
      city: place.libelle_commune ?? null,
      postalCode: place.code_postal ?? null,
    };
  });
  return { companies, total: data.total_results ?? companies.length, totalPages: data.total_pages ?? 1 };
}

/** Ajoute l'état de chaque entreprise pour cet utilisateur (déjà contactée, en cours…). */
export async function annotateCompanies(userId: number, companies: Company[]): Promise<void> {
  if (companies.length === 0) return;
  const ids = companies.map((c) => `spont-${c.siren}`);
  const sirens = companies.map((c) => c.siren);
  const status = new Map<string, string>();
  const [prospects] = await pool.query<RowDataPacket[]>(
    'SELECT siren, status FROM prospect_requests WHERE user_id = ? AND siren IN (?)',
    [userId, sirens],
  );
  const prospectLabels: Record<string, string> = { todo: 'En préparation', no_contact: 'Aucun contact trouvé', error: 'Échec de la préparation' };
  const retry = new Set<string>();
  const ignored = new Set<string>();
  for (const p of prospects) {
    if (p.status === 'ignored') ignored.add(p.siren);
    if (prospectLabels[p.status]) status.set(p.siren, prospectLabels[p.status]);
    if (p.status === 'no_contact' || p.status === 'error') retry.add(p.siren);
  }
  const [pending] = await pool.query<RowDataPacket[]>(
    'SELECT offer_id, status FROM pending_applications WHERE user_id = ? AND offer_id IN (?)',
    [userId, ids],
  );
  const pendingLabels: Record<string, string> = { pending: 'À valider', failed: 'À valider (échec d\'envoi)', dismissed: 'Écartée dans « À valider »', sent: 'Candidature envoyée' };
  for (const p of pending) {
    const siren = String(p.offer_id).slice(6);
    status.set(siren, pendingLabels[p.status] ?? p.status);
    if (p.status === 'dismissed') retry.add(siren);
    else retry.delete(siren);
  }
  const [sent] = await pool.query<RowDataPacket[]>(
    'SELECT offer_id FROM applications WHERE user_id = ? AND offer_id IN (?)',
    [userId, ids],
  );
  for (const a of sent) {
    const siren = String(a.offer_id).slice(6);
    status.set(siren, 'Candidature envoyée');
    retry.delete(siren);
  }
  for (const c of companies) {
    c.status = status.get(c.siren);
    c.retryable = retry.has(c.siren);
    c.ignored = ignored.has(c.siren) && c.status !== 'Candidature envoyée';
    if (c.ignored) {
      c.status = 'Ignorée';
      c.retryable = false;
    }
  }
}

// --- Préparation en tâche de fond ----------------------------------------------------

interface ProspectRow extends RowDataPacket {
  id: number;
  user_id: number;
  siren: string;
  company_name: string;
  postal_code: string | null;
  poste: string;
}

let running = false;

/**
 * Prépare les candidatures spontanées en attente (contact + lettre), une par une.
 * Un verrou MySQL évite que le serveur web et le cron traitent les mêmes en même temps.
 */
export async function processProspects(maxCount = 100): Promise<number> {
  if (running) return 0;
  running = true;
  let lockConn: PoolConnection | null = null;
  const queuedByUser = new Map<number, number>();
  let done = 0;
  try {
    lockConn = await pool.getConnection();
    const [[lock]] = await lockConn.query<RowDataPacket[]>("SELECT GET_LOCK('jobsearch_prospects', 0) AS ok");
    if (lock.ok !== 1) return 0;
    try {
      const users = new Map<number, UserRow | null>();
      while (done < maxCount) {
        const [rows] = await pool.query<ProspectRow[]>("SELECT * FROM prospect_requests WHERE status = 'todo' ORDER BY id LIMIT 1");
        const p = rows[0];
        if (!p) break;
        done += 1;
        if (!users.has(p.user_id)) {
          const [u] = await pool.query<UserRow[]>('SELECT * FROM users WHERE id = ?', [p.user_id]);
          users.set(p.user_id, u[0] ?? null);
        }
        const user = users.get(p.user_id);
        let status: 'queued' | 'no_contact' | 'error' = 'error';
        let error: string | null = null;
        try {
          if (!user) throw new Error('Utilisateur introuvable.');
          const offer: FtOffer = {
            id: `spont-${p.siren}`,
            intitule: p.poste,
            spontaneous: true,
            siren: p.siren,
            entreprise: { nom: p.company_name },
            lieuTravail: { codePostal: p.postal_code ?? undefined },
          };
          const r = await queueOffer(user, offer, null, true);
          if (r.status === 'queued') {
            status = 'queued';
            queuedByUser.set(p.user_id, (queuedByUser.get(p.user_id) ?? 0) + 1);
          } else if (r.reason === 'no_contact') status = 'no_contact';
          else if (r.reason === 'already') status = 'queued';
          else error = 'Ajoutez votre CV à votre profil.';
        } catch (err) {
          error = (err as Error).message.slice(0, 500);
          console.error(`[prospects] ${p.company_name} (${p.siren}) :`, err);
        }
        await pool.query('UPDATE prospect_requests SET status = ?, error = ?, processed_at = NOW() WHERE id = ?', [status, error, p.id]);
      }
    } finally {
      await lockConn.query("SELECT RELEASE_LOCK('jobsearch_prospects')");
    }
  } finally {
    lockConn?.release();
    running = false;
    for (const [userId, count] of queuedByUser) {
      await pool
        .query(`INSERT INTO notifications (user_id, type, title, body, url) VALUES (?, 'auto_apply', ?, ?, '/queue')`, [
          userId,
          `${count} candidature(s) spontanée(s) prête(s) à valider`,
          'Contact trouvé et lettre remplie pour les entreprises sélectionnées.',
        ])
        .catch(() => undefined);
    }
  }
  return done;
}

/** Lance la préparation sans attendre (la page répond tout de suite). */
export function startProspectWorker(): void {
  processProspects().catch((err) => console.error('[prospects] tâche de fond en échec :', err));
}
