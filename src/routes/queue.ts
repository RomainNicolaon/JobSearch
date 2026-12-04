import { Router } from 'express';
import { pool } from '../config/db';
import { env } from '../config/env';
import { buildDraft, queueOffer, sendPending, sentToday } from '../services/applyService';
import { getOffer } from '../services/franceTravail';
import { AppError, type FtOffer, type PendingApplicationRow, type UserRow } from '../types';
import { reply, setFlash } from '../utils';

const router = Router();

/** File « À valider » : candidatures préparées + celles en échec. */
router.get('/', async (req, res) => {
  const [items] = await pool.query<PendingApplicationRow[]>(
    `SELECT * FROM pending_applications
     WHERE user_id = ? AND status IN ('pending', 'failed')
     ORDER BY status = 'failed', created_at DESC`,
    [req.session.userId],
  );
  const sent = await sentToday(req.session.userId!);
  res.render('queue/index', {
    title: 'À valider',
    items,
    sentToday: sent,
    dailyLimit: env.autoApply.dailyLimit,
  });
});

/** Prépare une candidature pour une offre (bouton de la page offre). */
router.post('/prepare', async (req, res) => {
  const offerId = String(req.body.offerId || '');
  const user = res.locals.currentUser as UserRow;
  try {
    const offer = await getOffer(offerId);
    if (!offer) throw new AppError('Offre introuvable ou expirée.');
    const r = await queueOffer(user, offer, null, true);
    if (r.status === 'skipped') {
      const messages = {
        no_cv: 'Ajoutez votre CV à votre profil avant de préparer une candidature.',
        already: 'Une candidature existe déjà pour cette offre (envoyée ou à valider).',
        no_contact: "Aucun contact RH ou technique trouvé pour cette entreprise. Postulez via le site de l'offre.",
      };
      throw new AppError(messages[r.reason]);
    }
    setFlash(req, 'success', 'Candidature préparée : relisez-la puis envoyez-la.');
    res.redirect('/queue');
  } catch (err) {
    if (err instanceof AppError) {
      setFlash(req, 'error', err.message);
      return res.redirect(offerId ? `/offers/${offerId}` : '/offers');
    }
    throw err;
  }
});

/** Envoie une candidature, avec les modifications éventuelles du formulaire. */
router.post('/:id/send', async (req, res) => {
  const user = res.locals.currentUser as UserRow;
  try {
    const item = await sendPending(user, Number(req.params.id), {
      to: req.body.contact_email,
      subject: req.body.subject,
      body: req.body.body,
    });
    reply(req, res, 'success', `Candidature « ${item.company ?? item.offer_title} » envoyée.`, '/queue', {
      sentToday: await sentToday(user.id),
    });
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    // L'échec est enregistré sur la candidature (sauf limite du jour / doublon) : la page l'affiche.
    reply(req, res, 'error', err.message, '/queue', { error: err.message });
  }
});

/** Envoie toutes les candidatures en attente, dans la limite du jour. */
router.post('/send-all', async (req, res) => {
  const user = res.locals.currentUser as UserRow;
  const [items] = await pool.query<PendingApplicationRow[]>(
    "SELECT id FROM pending_applications WHERE user_id = ? AND status = 'pending' ORDER BY created_at",
    [user.id],
  );
  let sent = 0;
  let failed = 0;
  let stopReason: string | null = null;
  for (const { id } of items) {
    try {
      await sendPending(user, id);
      sent += 1;
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      if (/Limite de|CV/.test(err.message)) {
        stopReason = err.message;
        break;
      }
      failed += 1;
    }
  }
  const parts = [`${sent} candidature(s) envoyée(s)`];
  if (failed) parts.push(`${failed} en échec`);
  if (stopReason) parts.push(stopReason);
  reply(req, res, sent > 0 && !failed && !stopReason ? 'success' : 'error', parts.join(' · '), '/queue', { reload: true });
});

/** Refait objet et lettre avec le modèle et le genre actuels du profil (même contact). */
router.post('/:id/regenerate', async (req, res) => {
  const user = res.locals.currentUser as UserRow;
  const [[item]] = await pool.query<PendingApplicationRow[]>(
    "SELECT * FROM pending_applications WHERE id = ? AND user_id = ? AND status IN ('pending', 'failed')",
    [req.params.id, user.id],
  );
  if (item) {
    const spontaneous = item.offer_id.startsWith('spont-');
    const { subject, body } = buildDraft(
      user,
      {
        id: item.offer_id,
        intitule: item.offer_title,
        entreprise: { nom: item.company ?? undefined },
        spontaneous,
        siren: spontaneous ? item.offer_id.slice(6) : undefined,
      } as FtOffer,
      { name: item.contact_name },
    );
    await pool.query('UPDATE pending_applications SET subject = ?, body = ? WHERE id = ?', [subject, body, item.id]);
    return reply(req, res, 'success', 'Lettre regénérée avec votre modèle actuel.', '/queue', { subject, body });
  }
  reply(req, res, 'error', 'Candidature introuvable ou déjà traitée.', '/queue');
});

router.post('/:id/dismiss', async (req, res) => {
  await pool.query(
    "UPDATE pending_applications SET status = 'dismissed', processed_at = NOW() WHERE id = ? AND user_id = ? AND status IN ('pending', 'failed')",
    [req.params.id, req.session.userId],
  );
  reply(req, res, 'success', 'Candidature ignorée.', '/queue');
});

export default router;
