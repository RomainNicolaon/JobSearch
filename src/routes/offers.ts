import { Router } from 'express';
import { pool } from '../config/db';
import { APPLICATION_STATUSES, CONTRACT_TYPES, EXPERIENCE_LEVELS } from '../constants';
import { offerUrl } from '../services/applyService';
import { categorizeOffer } from '../services/contactService';
import { getOffer, getReferentiel, searchOffers, type RefItem, type SearchResult } from '../services/franceTravail';
import {
  criteriaFromQuery,
  DISTANCES,
  hasCriteria,
  PUBLISHED_SINCE,
  QUALIFICATIONS,
  SORTS,
  TEMPS,
  toApiParams,
  toQueryString,
} from '../services/searchCriteria';
import { AppError, ApplicationRow } from '../types';
import { setFlash } from '../utils';

const router = Router();

const PAGE_SIZE = 20;

/** Options des listes du formulaire (référentiels France Travail, en cache). */
export async function formOptions() {
  const safe = (p: Promise<RefItem[]>) => p.catch(() => [] as RefItem[]);
  const [niveaux, secteurs] = await Promise.all([safe(getReferentiel('niveauxFormations')), safe(getReferentiel('secteursActivites'))]);
  return {
    contractTypes: CONTRACT_TYPES,
    experienceLevels: EXPERIENCE_LEVELS,
    qualifications: QUALIFICATIONS,
    temps: TEMPS,
    publishedSince: PUBLISHED_SINCE,
    sorts: SORTS,
    distances: DISTANCES,
    niveaux,
    secteurs,
  };
}

const MAX_RESULTS = 3000; // l'API ne pagine pas au-delà

router.get('/', async (req, res) => {
  const criteria = criteriaFromQuery(req.query as Record<string, string | string[] | undefined>);
  const page = Math.max(0, Math.min(Number(req.query.page ?? 0) || 0, MAX_RESULTS / PAGE_SIZE - 1));

  let results: SearchResult | null = null;
  let error: string | null = null;
  let prevUrl: string | null = null;
  let nextUrl: string | null = null;
  const queryString = toQueryString(criteria);

  if (hasCriteria(criteria)) {
    try {
      results = await searchOffers(toApiParams(criteria), page, PAGE_SIZE);
      const makeUrl = (p: number) => `/offers?${queryString}&page=${p}`;
      prevUrl = page > 0 ? makeUrl(page - 1) : null;
      const shown = (page + 1) * PAGE_SIZE;
      nextUrl = shown < results.total && shown < MAX_RESULTS ? makeUrl(page + 1) : null;
    } catch (err) {
      if (err instanceof AppError) {
        error = err.message;
      } else {
        console.error('[offers] recherche en échec :', err);
        error = "Impossible d'interroger l'API France Travail pour le moment. Réessayez plus tard.";
      }
    }
  }

  const advancedKeys: (keyof typeof criteria)[] = [
    'contractTypes', 'alternance', 'experience', 'qualification', 'tempsPlein',
    'publishedSince', 'salaryMin', 'niveauFormation', 'secteur', 'sort',
  ];
  res.render('offers/search', {
    title: 'Offres',
    c: criteria,
    queryString,
    showAdvanced: advancedKeys.some((k) => criteria[k] !== undefined),
    results,
    page,
    error,
    prevUrl,
    nextUrl,
    ...(await formOptions()),
  });
});

router.get('/:id', async (req, res) => {
  let offer;
  try {
    offer = await getOffer(req.params.id);
  } catch (err) {
    if (err instanceof AppError) {
      setFlash(req, 'error', err.message);
      return res.redirect('/offers');
    }
    throw err;
  }
  if (!offer) {
    setFlash(req, 'error', 'Offre introuvable ou expirée.');
    return res.redirect('/offers');
  }
  const [applications] = await pool.query<ApplicationRow[]>(
    'SELECT * FROM applications WHERE user_id = ? AND offer_id = ?',
    [req.session.userId, offer.id],
  );
  res.render('offers/detail', {
    title: offer.intitule,
    offer,
    application: applications[0] ?? null,
    externalUrl: offerUrl(offer),
    canFindContact: Boolean(offer.entreprise?.nom),
    contactCategory: categorizeOffer(offer),
    statuses: APPLICATION_STATUSES,
  });
});

export default router;
