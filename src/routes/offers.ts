import { Router } from 'express';
import { pool } from '../config/db';
import { APPLICATION_STATUSES, CONTRACT_TYPES, EXPERIENCE_LEVELS } from '../constants';
import { offerUrl } from '../services/applyService';
import { categorizeOffer, hunterConfigured } from '../services/contactService';
import { getOffer, searchOffers, searchOffersBySalary, type SearchResult } from '../services/franceTravail';
import { AppError, ApplicationRow } from '../types';
import { setFlash } from '../utils';

const router = Router();

const PAGE_SIZE = 20;

router.get('/', async (req, res) => {
  const q = req.query as Record<string, string | undefined>;
  const page = Math.max(0, Number(q.page ?? 0) || 0);
  const hasSearch = Boolean(q.keywords || q.contractType || q.experience || q.department || q.salaryMin);

  let results: SearchResult | null = null;
  let error: string | null = null;
  let prevUrl: string | null = null;
  let nextUrl: string | null = null;

  if (hasSearch) {
    try {
      const params = {
        keywords: q.keywords,
        contractType: q.contractType,
        experience: q.experience,
        department: q.department,
      };
      const salaryMin = Number(q.salaryMin) || 0;
      results =
        salaryMin > 0
          ? await searchOffersBySalary(params, salaryMin, page, PAGE_SIZE)
          : await searchOffers({ ...params, page, pageSize: PAGE_SIZE });
      const qsBase = new URLSearchParams();
      for (const key of ['keywords', 'contractType', 'experience', 'department', 'salaryMin']) {
        if (q[key]) qsBase.set(key, q[key]!);
      }
      const makeUrl = (p: number) => `/offers?${qsBase.toString()}&page=${p}`;
      prevUrl = page > 0 ? makeUrl(page - 1) : null;
      const hasMore = results.hasMore ?? (page + 1) * PAGE_SIZE < results.total;
      nextUrl = hasMore ? makeUrl(page + 1) : null;
    } catch (err) {
      if (err instanceof AppError) {
        error = err.message;
      } else {
        console.error('[offers] recherche en échec :', err);
        error = "Impossible d'interroger l'API France Travail pour le moment. Réessayez plus tard.";
      }
    }
  }

  res.render('offers/search', {
    title: 'Offres',
    q,
    results,
    error,
    prevUrl,
    nextUrl,
    contractTypes: CONTRACT_TYPES,
    experienceLevels: EXPERIENCE_LEVELS,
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
    canFindContact: hunterConfigured() && Boolean(offer.entreprise?.nom),
    contactCategory: categorizeOffer(offer),
    statuses: APPLICATION_STATUSES,
  });
});

export default router;
