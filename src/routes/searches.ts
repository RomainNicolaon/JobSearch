import { Router } from 'express';
import type { ResultSetHeader } from 'mysql2';
import { pool } from '../config/db';
import { CONTRACT_TYPES, EXPERIENCE_LEVELS } from '../constants';
import { seedSearch } from '../services/alertService';
import type { SavedSearchRow } from '../types';
import { setFlash } from '../utils';

const router = Router();

router.get('/', async (req, res) => {
  const [rows] = await pool.query<SavedSearchRow[]>(
    'SELECT * FROM saved_searches WHERE user_id = ? ORDER BY created_at DESC',
    [req.session.userId],
  );
  const searches = rows.map((s) => {
    const qs = new URLSearchParams();
    if (s.keywords) qs.set('keywords', s.keywords);
    if (s.contract_type) qs.set('contractType', s.contract_type);
    if (s.experience) qs.set('experience', s.experience);
    if (s.location) qs.set('department', s.location);
    if (s.salary_min) qs.set('salaryMin', String(s.salary_min));
    return { ...s, queryString: qs.toString() };
  });
  res.render('searches/index', {
    title: 'Mes recherches',
    searches,
    contractTypes: CONTRACT_TYPES,
    experienceLevels: EXPERIENCE_LEVELS,
  });
});

router.post('/', async (req, res) => {
  const b = req.body as Record<string, string | undefined>;
  const label = String(b.label || b.keywords || 'Ma recherche').trim().slice(0, 100) || 'Ma recherche';
  const [result] = await pool.query<ResultSetHeader>(
    `INSERT INTO saved_searches (user_id, label, keywords, contract_type, experience, salary_min, location)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      req.session.userId,
      label,
      b.keywords?.trim() || null,
      b.contract_type || null,
      b.experience || null,
      Number(b.salary_min) || null,
      b.location?.trim() || null,
    ],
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
