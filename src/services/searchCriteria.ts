/**
 * Critères de recherche : lus depuis l'URL (formulaire GET), validés, puis
 * convertis en paramètres de l'API France Travail, en URL ou en résumé lisible.
 * Les recherches sauvegardées stockent ces critères en JSON.
 */
import { CONTRACT_TYPES, EXPERIENCE_LEVELS } from '../constants';
import type { SavedSearchRow } from '../types';

export type LieuType = 'commune' | 'departement' | 'region';

export interface SearchCriteria {
  keywords?: string;
  /** Métier choisi dans l'autocomplétion (code ROME d'appellation). */
  appellation?: string;
  lieuType?: LieuType;
  lieuCode?: string;
  /** Texte affiché du lieu (« Lyon (69) »). */
  lieuLabel?: string;
  /** Rayon en km autour de la commune. */
  distance?: number;
  contractTypes?: string[];
  alternance?: boolean;
  experience?: string;
  qualification?: string;
  tempsPlein?: string;
  publishedSince?: number;
  /** Salaire annuel brut minimum, en euros. */
  salaryMin?: number;
  niveauFormation?: string;
  secteur?: string;
  sort?: string;
}

export const QUALIFICATIONS: Record<string, string> = { '0': 'Non cadre', '9': 'Cadre' };
export const TEMPS: Record<string, string> = { true: 'Temps plein', false: 'Temps partiel' };
export const PUBLISHED_SINCE: Record<string, string> = {
  '1': 'Depuis 24 h',
  '3': 'Depuis 3 jours',
  '7': 'Depuis 7 jours',
  '14': 'Depuis 14 jours',
  '31': 'Depuis 1 mois',
};
export const SORTS: Record<string, string> = { '0': 'Pertinence', '1': 'Date de publication', '2': 'Distance' };
export const DISTANCES = [0, 5, 10, 20, 30, 50, 100];

const LIEU_CODE: Record<LieuType, RegExp> = {
  commune: /^[0-9][0-9AB][0-9]{3}$/,
  departement: /^([0-9]{2}|2A|2B|97[1-6])$/,
  region: /^[0-9]{2}$/,
};

type QueryValue = string | string[] | undefined;

function one(v: QueryValue): string {
  return (Array.isArray(v) ? v[0] : v ?? '').toString().trim();
}

function many(v: QueryValue): string[] {
  const list = Array.isArray(v) ? v : v ? [v] : [];
  return list.flatMap((x) => x.toString().split(',')).map((x) => x.trim()).filter(Boolean);
}

/** Lit et valide les critères d'une requête (req.query ou URLSearchParams converti). */
export function criteriaFromQuery(q: Record<string, QueryValue>): SearchCriteria {
  const c: SearchCriteria = {};
  const keywords = one(q.keywords).slice(0, 120);
  if (keywords) c.keywords = keywords;
  const appellation = one(q.appellation);
  if (/^[0-9]{3,6}$/.test(appellation)) c.appellation = appellation;

  const lieuType = one(q.lieuType) as LieuType;
  const lieuCode = one(q.lieuCode).toUpperCase();
  if (lieuType in LIEU_CODE && LIEU_CODE[lieuType].test(lieuCode)) {
    c.lieuType = lieuType;
    c.lieuCode = lieuCode;
    c.lieuLabel = one(q.lieuLabel).slice(0, 100) || lieuCode;
  } else if (LIEU_CODE.departement.test(one(q.department).toUpperCase())) {
    // Anciennes URL / recherches : ?department=69
    c.lieuType = 'departement';
    c.lieuCode = one(q.department).toUpperCase();
    c.lieuLabel = `Département ${c.lieuCode}`;
  }
  const distance = Number(one(q.distance));
  if (c.lieuType === 'commune' && DISTANCES.includes(distance)) c.distance = distance;

  const contracts = many(q.contractType).filter((t) => t in CONTRACT_TYPES);
  if (contracts.length) c.contractTypes = [...new Set(contracts)];
  if (['1', 'true', 'on'].includes(one(q.alternance))) c.alternance = true;
  if (one(q.experience) in EXPERIENCE_LEVELS) c.experience = one(q.experience);
  if (one(q.qualification) in QUALIFICATIONS) c.qualification = one(q.qualification);
  if (one(q.tempsPlein) in TEMPS) c.tempsPlein = one(q.tempsPlein);
  if (one(q.publishedSince) in PUBLISHED_SINCE) c.publishedSince = Number(one(q.publishedSince));
  const salary = Number(one(q.salaryMin));
  if (Number.isFinite(salary) && salary > 0 && salary < 1_000_000) c.salaryMin = Math.round(salary);
  if (/^[A-Z0-9]{2,5}$/.test(one(q.niveauFormation))) c.niveauFormation = one(q.niveauFormation);
  if (/^[0-9]{2}$/.test(one(q.secteur))) c.secteur = one(q.secteur);
  if (one(q.sort) in SORTS && one(q.sort) !== '0') c.sort = one(q.sort);
  return c;
}

/** Vrai si au moins un critère est renseigné (sinon : pas de recherche). */
export function hasCriteria(c: SearchCriteria): boolean {
  return Object.keys(c).some((k) => k !== 'sort');
}

/** Paramètres de l'API France Travail. */
export function toApiParams(c: SearchCriteria): Record<string, string> {
  const p: Record<string, string> = {};
  if (c.appellation) p.appellation = c.appellation;
  else if (c.keywords) p.motsCles = c.keywords;
  if (c.lieuType && c.lieuCode) {
    p[c.lieuType] = c.lieuCode;
    if (c.lieuType === 'commune') p.distance = String(c.distance ?? 10);
  }
  if (c.contractTypes?.length) p.typeContrat = c.contractTypes.join(',');
  // L'API ignore « alternance=true » : on filtre par nature de contrat
  // (E2 apprentissage, FS professionnalisation).
  if (c.alternance) p.natureContrat = 'E2,FS';
  if (c.experience) p.experience = c.experience;
  if (c.qualification) p.qualification = c.qualification;
  if (c.tempsPlein) p.tempsPlein = c.tempsPlein;
  if (c.publishedSince) p.publieeDepuis = String(c.publishedSince);
  if (c.salaryMin) {
    p.salaireMin = String(c.salaryMin);
    p.periodeSalaire = 'A';
  }
  if (c.niveauFormation) p.niveauFormation = c.niveauFormation;
  if (c.secteur) p.secteurActivite = c.secteur;
  if (c.sort) p.sort = c.sort;
  return p;
}

/** URL de la page de recherche (sans la page de résultats). */
export function toQueryString(c: SearchCriteria): string {
  const qs = new URLSearchParams();
  if (c.keywords) qs.set('keywords', c.keywords);
  if (c.appellation) qs.set('appellation', c.appellation);
  if (c.lieuType && c.lieuCode) {
    qs.set('lieuType', c.lieuType);
    qs.set('lieuCode', c.lieuCode);
    if (c.lieuLabel) qs.set('lieuLabel', c.lieuLabel);
  }
  if (c.distance !== undefined) qs.set('distance', String(c.distance));
  for (const t of c.contractTypes ?? []) qs.append('contractType', t);
  if (c.alternance) qs.set('alternance', '1');
  if (c.experience) qs.set('experience', c.experience);
  if (c.qualification) qs.set('qualification', c.qualification);
  if (c.tempsPlein) qs.set('tempsPlein', c.tempsPlein);
  if (c.publishedSince) qs.set('publishedSince', String(c.publishedSince));
  if (c.salaryMin) qs.set('salaryMin', String(c.salaryMin));
  if (c.niveauFormation) qs.set('niveauFormation', c.niveauFormation);
  if (c.secteur) qs.set('secteur', c.secteur);
  if (c.sort) qs.set('sort', c.sort);
  return qs.toString();
}

/** Résumé lisible (« « développeur » · Lyon (69) + 20 km · CDI, CDD · ≥ 40 000 €/an »). */
export function describeCriteria(c: SearchCriteria, labels: { niveaux?: Record<string, string>; secteurs?: Record<string, string> } = {}): string {
  const parts: string[] = [];
  if (c.keywords) parts.push(`« ${c.keywords} »`);
  if (c.lieuLabel) parts.push(c.lieuLabel + (c.lieuType === 'commune' ? ` + ${c.distance ?? 10} km` : ''));
  if (c.contractTypes?.length) parts.push(c.contractTypes.map((t) => CONTRACT_TYPES[t] ?? t).join(', '));
  if (c.alternance) parts.push('Alternance');
  if (c.experience) parts.push(EXPERIENCE_LEVELS[c.experience]);
  if (c.qualification) parts.push(QUALIFICATIONS[c.qualification]);
  if (c.tempsPlein) parts.push(TEMPS[c.tempsPlein]);
  if (c.salaryMin) parts.push(`≥ ${c.salaryMin.toLocaleString('fr-FR')} €/an`);
  if (c.niveauFormation) parts.push(labels.niveaux?.[c.niveauFormation] ?? `Formation ${c.niveauFormation}`);
  if (c.secteur) parts.push(labels.secteurs?.[c.secteur] ?? `Secteur ${c.secteur}`);
  if (c.publishedSince) parts.push(PUBLISHED_SINCE[String(c.publishedSince)]);
  return parts.join(' · ') || 'Tous critères';
}

/** Critères d'une recherche sauvegardée (JSON, ou anciennes colonnes). */
export function criteriaOf(s: SavedSearchRow): SearchCriteria {
  if (s.criteria) {
    try {
      const raw = JSON.parse(s.criteria) as Record<string, unknown>;
      // Re-valide le JSON stocké en passant par le même chemin que l'URL.
      const q: Record<string, QueryValue> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (k === 'contractTypes') q.contractType = (v as string[]) ?? [];
        else if (typeof v === 'boolean') q[k] = v ? '1' : '';
        else if (v !== undefined && v !== null) q[k] = String(v);
      }
      return criteriaFromQuery(q);
    } catch {
      /* JSON invalide : on retombe sur les colonnes */
    }
  }
  return criteriaFromQuery({
    keywords: s.keywords ?? undefined,
    contractType: s.contract_type ?? undefined,
    experience: s.experience ?? undefined,
    department: s.location ?? undefined,
    salaryMin: s.salary_min ? String(s.salary_min) : undefined,
  });
}
