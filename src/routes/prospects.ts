import { Router } from 'express';
import { AppError, type UserRow } from '../types';
import {
  annotateCompanies,
  DEFAULT_SIZES,
  defaultActivities,
  deriveActivities,
  PROSPECT_PAGE_SIZE,
  searchCompanies,
  SIZE_GROUPS,
  startProspectWorker,
  type Activity,
  type CompanySearch,
} from '../services/prospectService';
import { pool } from '../config/db';
import { criteriaFromQuery, toQueryString } from '../services/searchCriteria';
import { cvFilePath, setFlash } from '../utils';

const router = Router();

type Query = Record<string, string | string[] | undefined>;

function list(v: string | string[] | undefined): string[] {
  return (Array.isArray(v) ? v : v ? [v] : []).flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean);
}

/** Entreprises des secteurs qui recrutent pour le métier, avec ou sans offre publiée. */
router.get('/', async (req, res) => {
  const q = req.query as Query;
  const criteria = criteriaFromQuery(q);
  const criteriaQs = toQueryString(criteria);
  const page = Math.max(0, Math.min(Number(q.page ?? 0) || 0, 399));
  const sizes = q.sized ? list(q.size).filter((s) => s in SIZE_GROUPS) : DEFAULT_SIZES;

  let activities: Activity[] = [];
  let selected: string[] = [];
  let result: CompanySearch | null = null;
  let error: string | null = null;

  if (!criteria.keywords) {
    error = 'Indiquez d\'abord un métier dans la recherche d\'offres : il sert à trouver les secteurs qui recrutent.';
  } else {
    try {
      activities = await deriveActivities(criteria);
      const known = new Set(activities.map((a) => a.code));
      const chosen = list(q.naf).filter((c) => /^[0-9]{2}\.[0-9]{2}[A-Z]$/.test(c));
      selected = q.sized ? chosen : defaultActivities(activities);
      // Un code passé dans l'URL mais absent des offres du moment reste proposé.
      for (const c of chosen) if (!known.has(c)) activities.push({ code: c, label: c, count: 0 });
      if (activities.length === 0) {
        error = 'Pas assez d\'offres pour ce métier et cette zone pour en déduire des secteurs. Élargissez la recherche.';
      } else if (selected.length > 0) {
        result = await searchCompanies(selected, criteria, sizes, page);
        await annotateCompanies(req.session.userId!, result.companies);
      }
    } catch (err) {
      if (err instanceof AppError) error = err.message;
      else {
        console.error('[prospects] recherche en échec :', err);
        error = 'Impossible d\'interroger les annuaires pour le moment. Réessayez plus tard.';
      }
    }
  }

  const pageQs = new URLSearchParams(criteriaQs);
  pageQs.set('sized', '1');
  for (const c of selected) pageQs.append('naf', c);
  for (const s of sizes) pageQs.append('size', s);
  const makeUrl = (p: number) => `/prospects?${pageQs.toString()}&page=${p}`;

  res.render('prospects/index', {
    title: 'Entreprises à prospecter',
    criteria,
    criteriaQs,
    activities,
    selected,
    sizes,
    sizeGroups: SIZE_GROUPS,
    result,
    page,
    pageSize: PROSPECT_PAGE_SIZE,
    prevUrl: page > 0 ? makeUrl(page - 1) : null,
    nextUrl: result && page + 1 < result.totalPages ? makeUrl(page + 1) : null,
    backUrl: makeUrl(page),
    error,
  });
});

/** Met les entreprises cochées en préparation (contact + lettre spontanée). */
router.post('/prepare', async (req, res) => {
  const user = res.locals.currentUser as UserRow;
  const back = String(req.body.back || '/prospects');
  const safeBack = back.startsWith('/prospects') ? back : '/prospects';
  const poste = String(req.body.poste || '').trim().slice(0, 150);
  if (!cvFilePath(user)) {
    setFlash(req, 'error', 'Ajoutez votre CV à votre profil avant de préparer des candidatures.');
    return res.redirect(safeBack);
  }
  // Chaque case cochée vaut « siren|code postal|nom ».
  const picked = list(req.body.company as string | string[] | undefined)
    .map((v) => {
      const [siren, postal, ...name] = v.split('|');
      return { siren, postal: postal || null, name: name.join('|').trim() };
    })
    .filter((c) => /^[0-9]{9}$/.test(c.siren) && c.name)
    .slice(0, 50);
  if (!poste || picked.length === 0) {
    setFlash(req, 'error', 'Cochez au moins une entreprise.');
    return res.redirect(safeBack);
  }
  // Une entreprise ignorée, en échec ou sans contact peut être relancée : la
  // candidature ignorée est effacée pour que la nouvelle (lettre à jour) la remplace.
  // Celles encore à valider ou déjà envoyées sont écartées par queueOffer.
  for (const c of picked) {
    await pool.query("DELETE FROM pending_applications WHERE user_id = ? AND offer_id = ? AND status = 'dismissed'", [
      user.id,
      `spont-${c.siren}`,
    ]);
    await pool.query(
      `INSERT INTO prospect_requests (user_id, siren, company_name, postal_code, poste) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE status = 'todo', error = NULL, poste = VALUES(poste)`,
      [user.id, c.siren, c.name.slice(0, 255), c.postal, poste],
    );
  }
  startProspectWorker();
  setFlash(
    req,
    'success',
    `${picked.length} entreprise(s) en préparation : contact et lettre arrivent dans « À valider » d'ici quelques minutes.`,
  );
  res.redirect(safeBack);
});

export default router;
