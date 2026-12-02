import { Router } from 'express';
import type { ResultSetHeader } from 'mysql2';
import { pool } from '../config/db';
import { seedSearch } from '../services/alertService';
import { getReferentiel, type RefItem } from '../services/franceTravail';
import { criteriaFromQuery, criteriaOf, describeCriteria, hasCriteria, toQueryString } from '../services/searchCriteria';
import type { SavedSearchRow } from '../types';
import { setFlash } from '../utils';

const router = Router();

router.get('/', async (req, res) => {
  const [rows] = await pool.query<SavedSearchRow[]>(
    'SELECT * FROM saved_searches WHERE user_id = ? ORDER BY created_at DESC',
    [req.session.userId],
  );
  const toMap = (items: RefItem[]) => Object.fromEntries(items.map((i) => [i.code, i.libelle]));
  const [niveaux, secteurs] = await Promise.all([
    getReferentiel('niveauxFormations').catch(() => []),
    getReferentiel('secteursActivites').catch(() => []),
  ]);
  const labels = { niveaux: toMap(niveaux), secteurs: toMap(secteurs) };
  const searches = rows.map((s) => {
    const c = criteriaOf(s);
    return { ...s, queryString: toQueryString(c), summary: describeCriteria(c, labels) };
  });
  res.render('searches/index', { title: 'Mes recherches', searches });
});

/** Sauvegarde la recherche courante : le formulaire envoie sa query string. */
router.post('/', async (req, res) => {
  const params = new URLSearchParams(String(req.body.query || ''));
  const q: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    q[key] = all.length > 1 ? all : all[0];
  }
  const criteria = criteriaFromQuery(q);
  if (!hasCriteria(criteria)) {
    setFlash(req, 'error', 'Renseignez au moins un critère avant de sauvegarder la recherche.');
    return res.redirect('/offers');
  }
  const fallbackLabel = [criteria.keywords, criteria.lieuLabel].filter(Boolean).join(' — ') || 'Ma recherche';
  const label = String(req.body.label || fallbackLabel).trim().slice(0, 100) || 'Ma recherche';
  const [result] = await pool.query<ResultSetHeader>(
    'INSERT INTO saved_searches (user_id, label, keywords, criteria) VALUES (?, ?, ?, ?)',
    [req.session.userId, label, criteria.keywords ?? null, JSON.stringify(criteria)],
  );
  // Les offres déjà publiées ne déclenchent pas d'alerte : seules les nouvelles comptent.
  // En cas d'échec, la prochaine exécution des alertes s'en charge (last_run_at reste NULL).
  const [rows] = await pool.query<SavedSearchRow[]>('SELECT * FROM saved_searches WHERE id = ?', [result.insertId]);
  if (rows[0]) {
    await seedSearch(rows[0]).catch((err) => console.error('[searches] initialisation des alertes en échec :', err));
  }
  setFlash(req, 'success', `Recherche « ${label} » sauvegardée : vous serez alerté des nouvelles offres.`);
  res.redirect('/searches');
});

router.post('/:id/toggle-alerts', async (req, res) => {
  await pool.query('UPDATE saved_searches SET alerts_enabled = 1 - alerts_enabled WHERE id = ? AND user_id = ?', [
    req.params.id,
    req.session.userId,
  ]);
  res.redirect('/searches');
});

router.post('/:id/toggle-email', async (req, res) => {
  await pool.query('UPDATE saved_searches SET email_alerts = 1 - email_alerts WHERE id = ? AND user_id = ?', [
    req.params.id,
    req.session.userId,
  ]);
  res.redirect('/searches');
});

router.post('/:id/toggle-auto-apply', async (req, res) => {
  await pool.query('UPDATE saved_searches SET auto_apply = 1 - auto_apply WHERE id = ? AND user_id = ?', [
    req.params.id,
    req.session.userId,
  ]);
  res.redirect('/searches');
});

router.post('/:id/delete', async (req, res) => {
  await pool.query('DELETE FROM saved_searches WHERE id = ? AND user_id = ?', [req.params.id, req.session.userId]);
  setFlash(req, 'success', 'Recherche supprimée.');
  res.redirect('/searches');
});

export default router;
