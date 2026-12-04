import { Router } from 'express';
import { pool } from '../config/db';
import { APPLICATION_STATUSES } from '../constants';
import { applyByEmail, offerUrl } from '../services/applyService';
import { getOffer } from '../services/franceTravail';
import { AppError, ApplicationRow, UserRow } from '../types';
import { reply, setFlash } from '../utils';

const router = Router();

router.get('/', async (req, res) => {
  const requested = String(req.query.status ?? '');
  const filter = requested in APPLICATION_STATUSES ? requested : null;
  const [applications] = filter
    ? await pool.query<ApplicationRow[]>(
        'SELECT * FROM applications WHERE user_id = ? AND status = ? ORDER BY applied_at DESC',
        [req.session.userId, filter],
      )
    : await pool.query<ApplicationRow[]>(
        'SELECT * FROM applications WHERE user_id = ? ORDER BY applied_at DESC',
        [req.session.userId],
      );
  res.render('applications/index', {
    title: 'Mes candidatures',
    applications,
    filter,
    statuses: APPLICATION_STATUSES,
  });
});

router.post('/apply', async (req, res) => {
  const offerId = String(req.body.offerId || '');
  try {
    const offer = await getOffer(offerId);
    if (!offer) throw new AppError('Offre introuvable ou expirée.');
    await applyByEmail(res.locals.currentUser as UserRow, offer);
    setFlash(req, 'success', `Candidature envoyée à ${offer.contact?.courriel} avec votre CV en pièce jointe.`);
    res.redirect('/applications');
  } catch (err) {
    if (err instanceof AppError) {
      setFlash(req, 'error', err.message);
      return res.redirect(offerId ? `/offers/${offerId}` : '/offers');
    }
    throw err;
  }
});

router.post('/manual', async (req, res) => {
  const offerId = String(req.body.offerId || '');
  try {
    const offer = await getOffer(offerId);
    if (!offer) throw new AppError('Offre introuvable ou expirée.');
    await pool.query(
      `INSERT IGNORE INTO applications (user_id, offer_id, offer_title, company, offer_url, contact_email, method, status)
       VALUES (?, ?, ?, ?, ?, ?, 'manual', 'envoyee')`,
      [
        req.session.userId,
        offer.id,
        offer.intitule,
        offer.entreprise?.nom ?? null,
        offerUrl(offer),
        offer.contact?.courriel ?? null,
      ],
    );
    setFlash(req, 'success', 'Candidature enregistrée dans votre suivi.');
    res.redirect('/applications');
  } catch (err) {
    if (err instanceof AppError) {
      setFlash(req, 'error', err.message);
      return res.redirect('/offers');
    }
    throw err;
  }
});

router.post('/:id/update', async (req, res) => {
  const requested = String(req.body.status ?? '');
  const status = requested in APPLICATION_STATUSES ? requested : 'envoyee';
  const notes = String(req.body.notes || '').trim() || null;
  await pool.query('UPDATE applications SET status = ?, notes = ? WHERE id = ? AND user_id = ?', [
    status,
    notes,
    req.params.id,
    req.session.userId,
  ]);
  reply(req, res, 'success', 'Candidature mise à jour.', '/applications', { status, label: APPLICATION_STATUSES[status] });
});

router.post('/:id/delete', async (req, res) => {
  await pool.query('DELETE FROM applications WHERE id = ? AND user_id = ?', [req.params.id, req.session.userId]);
  reply(req, res, 'success', 'Candidature supprimée.', '/applications');
});

export default router;
