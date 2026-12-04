import { Router } from 'express';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { AppError, type UserRow } from '../types';
import {
  annotateCompanies,
  DEFAULT_SIZES,
  defaultActivities,
  deriveActivities,
  NAF_SECTIONS,
  PROSPECT_SCOPES,
  PROSPECT_PAGE_SIZE,
  searchCompanies,
  SIZE_GROUPS,
  startProspectWorker,
  type Activity,
  type ProspectScope,
  type SectorFilter,
  type CompanySearch,
} from '../services/prospectService';
import { pool } from '../config/db';
import { criteriaFromQuery, DISTANCES, toQueryString } from '../services/searchCriteria';
import { cvFilePath, reply } from '../utils';

const router = Router();

type Query = Record<string, string | string[] | undefined>;

function list(v: string | string[] | undefined): string[] {
  return (Array.isArray(v) ? v : v ? [v] : []).flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean);
}

/** Critères saisis dans le formulaire de la page (les autres viennent de la recherche d'offres). */
const FORM_KEYS = new Set(['keywords', 'appellation', 'lieuType', 'lieuCode', 'lieuLabel', 'distance']);

async function ignoredTotal(userId: number): Promise<number> {
  const [[row]] = await pool.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS c FROM prospect_requests WHERE user_id = ? AND status = 'ignored'",
    [userId],
  );
  return Number(row?.c ?? 0);
}

/** Entreprises à prospecter (avec ou sans offre publiée), selon le métier et la zone. */
router.get('/', async (req, res) => {
  const q = req.query as Query;
  const criteria = criteriaFromQuery(q);
  const criteriaQs = toQueryString(criteria);
  const page = Math.max(0, Math.min(Number(q.page ?? 0) || 0, 399));
  const sizes = q.sized ? list(q.size).filter((s) => s in SIZE_GROUPS) : DEFAULT_SIZES;
  const scope: ProspectScope = String(q.scope ?? '') in PROSPECT_SCOPES ? (String(q.scope) as ProspectScope) : 'metier';
  const sections = list(q.section).filter((s) => s in NAF_SECTIONS);
  // Nouveau métier saisi : les secteurs cochés pour l'ancien ne valent plus.
  const keywordsChanged = q.prevKeywords !== undefined && String(q.prevKeywords) !== (criteria.keywords ?? '');

  let activities: Activity[] = [];
  let selected: string[] = [];
  let result: CompanySearch | null = null;
  let error: string | null = null;
  let notice: string | null = null;
  let ignoredCount = 0;
  const showIgnored = q.ignored === '1';

  if (criteria.keywords) {
    try {
      // Les secteurs du métier restent proposés quel que soit le mode, pour pouvoir y revenir.
      activities = await deriveActivities(criteria).catch((err) => {
        if (scope === 'metier') throw err;
        return [];
      });
      const known = new Set(activities.map((a) => a.code));
      const chosen = keywordsChanged ? [] : list(q.naf).filter((c) => /^[0-9]{2}\.[0-9]{2}[A-Z]$/.test(c));
      selected = q.sized && !keywordsChanged ? chosen : defaultActivities(activities);
      // Un code passé dans l'URL mais absent des offres du moment reste proposé.
      for (const c of chosen) if (!known.has(c)) activities.push({ code: c, label: c, count: 0 });

      let sector: SectorFilter | null = null;
      if (scope === 'metier') {
        if (activities.length === 0) {
          error = 'Pas assez d\'offres pour ce métier et cette zone pour en déduire des secteurs. Choisissez « Grands secteurs » ou « Tous les secteurs ».';
        } else if (selected.length > 0) sector = { naf: selected };
        else notice = 'Cochez au moins un secteur.';
      } else if (scope === 'sections') {
        if (sections.length > 0) sector = { sections };
        else notice = 'Cochez au moins un grand secteur.';
      } else {
        sector = {};
      }
      if (sector) {
        result = await searchCompanies(sector, criteria, sizes, page);
        await annotateCompanies(req.session.userId!, result.companies);
        ignoredCount = result.companies.filter((c) => c.ignored).length;
        if (!showIgnored) result.companies = result.companies.filter((c) => !c.ignored);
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
  pageQs.set('scope', scope);
  for (const c of selected) pageQs.append('naf', c);
  for (const s of sections) pageQs.append('section', s);
  for (const s of sizes) pageQs.append('size', s);
  if (showIgnored) pageQs.set('ignored', '1');
  const makeUrl = (p: number) => `/prospects?${pageQs.toString()}&page=${p}`;
  const toggleQs = new URLSearchParams(pageQs);
  if (showIgnored) toggleQs.delete('ignored');
  else toggleQs.set('ignored', '1');
  // Critères de la recherche d'offres (contrat, salaire…) gardés tels quels.
  const extraCriteria = [...new URLSearchParams(criteriaQs)].filter(([key]) => !FORM_KEYS.has(key));

  res.render('prospects/index', {
    title: 'Entreprises à prospecter',
    criteria,
    criteriaQs,
    extraCriteria,
    distances: DISTANCES,
    prospectScope: scope,
    scopes: PROSPECT_SCOPES,
    activities,
    selected,
    nafSections: NAF_SECTIONS,
    sections,
    sizes,
    sizeGroups: SIZE_GROUPS,
    result,
    page,
    pageSize: PROSPECT_PAGE_SIZE,
    prevUrl: page > 0 ? makeUrl(page - 1) : null,
    nextUrl: result && page + 1 < result.totalPages ? makeUrl(page + 1) : null,
    backUrl: makeUrl(page),
    error,
    notice,
    ignoredCount,
    ignoredTotal: await ignoredTotal(req.session.userId!),
    showIgnored,
    toggleIgnoredUrl: `/prospects?${toggleQs.toString()}&page=${page}`,
  });
});

/** Toutes les entreprises ignorées, toutes recherches confondues. */
router.get('/ignored', async (req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT siren, company_name, postal_code, poste, created_at FROM prospect_requests
     WHERE user_id = ? AND status = 'ignored' ORDER BY company_name`,
    [req.session.userId],
  );
  res.render('prospects/ignored', { title: 'Entreprises ignorées', companies: rows });
});

interface Picked {
  siren: string;
  postal: string | null;
  name: string;
}

/**
 * Entreprises visées par une action : le bouton d'une ligne (« target ») ou les
 * cases cochées (« company »). Chaque valeur vaut « siren|code postal|nom » ; le
 * nom peut contenir des virgules, on ne découpe donc pas dessus.
 */
function pickedCompanies(body: Record<string, unknown>): Picked[] {
  const raw = body.target ? [body.target] : Array.isArray(body.company) ? body.company : body.company ? [body.company] : [];
  return raw
    .map((v) => {
      const [siren, postal, ...name] = String(v).split('|');
      return { siren: siren.trim(), postal: postal?.trim() || null, name: name.join('|').trim().slice(0, 255) };
    })
    .filter((c) => /^[0-9]{9}$/.test(c.siren) && c.name)
    .slice(0, 50);
}

function backOf(body: Record<string, unknown>): string {
  const back = String(body.back || '/prospects');
  return back.startsWith('/prospects') ? back : '/prospects';
}

/** Écarte des entreprises de la liste (masquées ensuite par défaut). */
router.post('/ignore', async (req, res) => {
  const picked = pickedCompanies(req.body);
  if (picked.length === 0) return reply(req, res, 'error', 'Cochez au moins une entreprise.', backOf(req.body));
  const poste = String(req.body.poste || '').trim().slice(0, 150) || 'Candidature spontanée';
  for (const c of picked) {
    await pool.query(
      `INSERT INTO prospect_requests (user_id, siren, company_name, postal_code, poste, status) VALUES (?, ?, ?, ?, ?, 'ignored')
       ON DUPLICATE KEY UPDATE status = 'ignored', error = NULL`,
      [req.session.userId, c.siren, c.name, c.postal, poste],
    );
  }
  reply(req, res, 'success', `${picked.length} entreprise(s) ignorée(s).`, backOf(req.body), {
    sirens: picked.map((c) => c.siren),
    ignoredTotal: await ignoredTotal(req.session.userId!),
  });
});

router.post('/unignore', async (req, res) => {
  const picked = pickedCompanies(req.body);
  for (const c of picked) {
    await pool.query("DELETE FROM prospect_requests WHERE user_id = ? AND siren = ? AND status = 'ignored'", [req.session.userId, c.siren]);
  }
  reply(req, res, 'success', `${picked.length} entreprise(s) de nouveau proposée(s).`, backOf(req.body), {
    sirens: picked.map((c) => c.siren),
    ignoredTotal: await ignoredTotal(req.session.userId!),
  });
});

/**
 * Enregistre dans le suivi une candidature déjà faite hors de l'app (site,
 * email perso, en personne…). Une candidature en attente pour cette entreprise
 * est écartée pour ne pas postuler deux fois.
 */
router.post('/applied', async (req, res) => {
  const picked = pickedCompanies(req.body);
  if (picked.length === 0) return reply(req, res, 'error', 'Cochez au moins une entreprise.', backOf(req.body));
  const poste = String(req.body.poste || '').trim().slice(0, 150);
  let added = 0;
  for (const c of picked) {
    const offerId = `spont-${c.siren}`;
    const [r] = await pool.query<ResultSetHeader>(
      `INSERT IGNORE INTO applications (user_id, offer_id, offer_title, company, offer_url, method, status)
       VALUES (?, ?, ?, ?, ?, 'manual', 'envoyee')`,
      [req.session.userId, offerId, poste || 'Candidature spontanée', c.name, `https://annuaire-entreprises.data.gouv.fr/entreprise/${c.siren}`],
    );
    added += r.affectedRows;
    await pool.query(
      "UPDATE pending_applications SET status = 'dismissed', processed_at = NOW() WHERE user_id = ? AND offer_id = ? AND status IN ('pending', 'failed')",
      [req.session.userId, offerId],
    );
    await pool.query("DELETE FROM prospect_requests WHERE user_id = ? AND siren = ? AND status <> 'queued'", [req.session.userId, c.siren]);
  }
  reply(req, res, 'success', `${added} candidature(s) ajoutée(s) à votre suivi (statut « Envoyée »).`, backOf(req.body), {
    sirens: picked.map((c) => c.siren),
  });
});

/** Met les entreprises cochées en préparation (contact + lettre spontanée). */
router.post('/prepare', async (req, res) => {
  const user = res.locals.currentUser as UserRow;
  const safeBack = backOf(req.body);
  const poste = String(req.body.poste || '').trim().slice(0, 150);
  if (!cvFilePath(user)) {
    return reply(req, res, 'error', 'Ajoutez votre CV à votre profil avant de préparer des candidatures.', safeBack);
  }
  const picked = pickedCompanies(req.body);
  if (!poste || picked.length === 0) return reply(req, res, 'error', 'Cochez au moins une entreprise.', safeBack);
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
      [user.id, c.siren, c.name, c.postal, poste],
    );
  }
  startProspectWorker();
  reply(
    req,
    res,
    'success',
    `${picked.length} entreprise(s) en préparation : contact et lettre arrivent dans « À valider » d'ici quelques minutes.`,
    safeBack,
    { sirens: picked.map((c) => c.siren) },
  );
});

export default router;
