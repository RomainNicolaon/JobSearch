import type { RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import { env } from '../config/env';
import type { FtOffer, SavedSearchRow, UserRow } from '../types';
import { queueOffer } from './applyService';
import { processProspects } from './prospectService';
import { searchOffers } from './franceTravail';
import { criteriaOf, toApiParams } from './searchCriteria';
import { renderEmail, sendMail } from './mailer';

interface SearchWithUser extends SavedSearchRow {
  user_email: string;
  user_name: string;
}

interface AlertItem {
  title: string;
  company: string;
  offerId: string;
  searchLabel: string;
}

/** Offres publiées depuis 3 jours pour une recherche, les plus récentes d'abord. */
async function fetchOffersFor(s: SavedSearchRow): Promise<FtOffer[]> {
  const params = toApiParams(criteriaOf(s));
  params.publieeDepuis = '3';
  params.sort = '1';
  const { offers } = await searchOffers(params, 0, 50);
  return offers;
}

async function markAlerted(searchId: number, offerIds: string[]): Promise<void> {
  if (offerIds.length === 0) return;
  await pool.query('INSERT IGNORE INTO alerted_offers (search_id, offer_id) VALUES ?', [
    offerIds.map((id) => [searchId, id]),
  ]);
}

/**
 * Enregistre les offres déjà publiées d'une recherche sans notifier :
 * seules les offres apparues ensuite déclencheront une alerte.
 */
export async function seedSearch(s: SavedSearchRow): Promise<void> {
  const offers = await fetchOffersFor(s);
  await markAlerted(s.id, offers.map((o) => o.id));
  await pool.query('UPDATE saved_searches SET last_run_at = NOW() WHERE id = ?', [s.id]);
}

/**
 * Exécute toutes les recherches sauvegardées avec alertes activées :
 * crée les notifications in-app et envoie un email récapitulatif par utilisateur.
 * La table alerted_offers évite les doublons entre deux exécutions, et un verrou
 * MySQL empêche deux exécutions simultanées (exécution plus longue que l'intervalle du cron, lancement manuel).
 */
export async function runAlerts(): Promise<void> {
  const lockConn = await pool.getConnection();
  try {
    const [[lock]] = await lockConn.query<RowDataPacket[]>("SELECT GET_LOCK('jobsearch_alerts', 0) AS ok");
    if (lock.ok !== 1) {
      console.log('[alerts] déjà en cours dans un autre processus, on passe.');
      return;
    }
    try {
      await runAlertsLocked();
    } finally {
      await lockConn.query("SELECT RELEASE_LOCK('jobsearch_alerts')");
    }
  } finally {
    lockConn.release();
  }
}

async function runAlertsLocked(): Promise<void> {
  console.log('[alerts] démarrage…');
  const [searches] = await pool.query<SearchWithUser[]>(
    `SELECT s.*, u.email AS user_email, u.name AS user_name
     FROM saved_searches s
     JOIN users u ON u.id = s.user_id
     WHERE s.alerts_enabled = 1`,
  );

  const emailQueue = new Map<number, { email: string; name: string; items: AlertItem[] }>();
  const queuedByUser = new Map<number, number>();
  const users = new Map<number, UserRow | null>();
  let lookupsLeft = env.contacts.maxLookupsPerRun;

  async function getUser(id: number): Promise<UserRow | null> {
    if (!users.has(id)) {
      const [rows] = await pool.query<UserRow[]>('SELECT * FROM users WHERE id = ?', [id]);
      users.set(id, rows[0] ?? null);
    }
    return users.get(id)!;
  }

  for (const s of searches) {
    // Jamais exécutée (ex. l'appel API a échoué à la création) : on enregistre sans notifier.
    if (!s.last_run_at) {
      try {
        await seedSearch(s);
      } catch (err) {
        console.error(`[alerts] initialisation de la recherche #${s.id} en échec :`, err);
      }
      continue;
    }

    let offers: FtOffer[];
    try {
      offers = await fetchOffersFor(s);
    } catch (err) {
      console.error(`[alerts] recherche #${s.id} (« ${s.label} ») en échec :`, err);
      continue;
    }
    await pool.query('UPDATE saved_searches SET last_run_at = NOW() WHERE id = ?', [s.id]);
    if (offers.length === 0) continue;

    const ids = offers.map((o) => o.id);
    const [seenRows] = await pool.query<RowDataPacket[]>(
      'SELECT offer_id FROM alerted_offers WHERE search_id = ? AND offer_id IN (?)',
      [s.id, ids],
    );
    const seen = new Set(seenRows.map((r) => r.offer_id as string));
    const fresh = offers.filter((o) => !seen.has(o.id));

    await markAlerted(s.id, fresh.map((o) => o.id));
    for (const o of fresh) {
      await pool.query(
        `INSERT INTO notifications (user_id, type, title, body, offer_id, url)
         VALUES (?, 'offer_alert', ?, ?, ?, ?)`,
        [
          s.user_id,
          `Nouvelle offre : ${o.intitule}`,
          `${o.entreprise?.nom ?? 'Entreprise non précisée'} — ${o.lieuTravail?.libelle ?? ''} (recherche « ${s.label} »)`,
          o.id,
          `/offers/${o.id}`,
        ],
      );
      if (s.email_alerts) {
        if (!emailQueue.has(s.user_id)) {
          emailQueue.set(s.user_id, { email: s.user_email, name: s.user_name, items: [] });
        }
        emailQueue.get(s.user_id)!.items.push({
          title: o.intitule,
          company: o.entreprise?.nom ?? '',
          offerId: o.id,
          searchLabel: s.label,
        });
      }
    }
    if (fresh.length > 0) {
      console.log(`[alerts] recherche « ${s.label} » : ${fresh.length} nouvelle(s) offre(s)`);
    }

    // Candidatures préparées (à valider) pour les nouvelles offres de cette recherche.
    if (s.auto_apply && fresh.length > 0) {
      const user = await getUser(s.user_id);
      if (user) {
        for (const o of fresh) {
          try {
            const r = await queueOffer(user, o, s.id, lookupsLeft > 0);
            if (r.usedLookup) lookupsLeft -= 1;
            if (r.status === 'queued') queuedByUser.set(s.user_id, (queuedByUser.get(s.user_id) ?? 0) + 1);
            if (r.status === 'skipped' && r.reason === 'no_cv') break;
          } catch (err) {
            console.error(`[alerts] préparation de candidature pour l'offre ${o.id} en échec :`, err);
          }
        }
      }
    }
  }

  for (const [userId, count] of queuedByUser) {
    await pool.query(
      `INSERT INTO notifications (user_id, type, title, body, url) VALUES (?, 'auto_apply', ?, ?, '/queue')`,
      [userId, `${count} candidature(s) prête(s) à valider`, 'Lettre remplie et contact trouvé : relisez puis envoyez en un clic.'],
    );
    console.log(`[alerts] utilisateur #${userId} : ${count} candidature(s) préparée(s)`);
  }

  for (const [userId, { email, name, items }] of emailQueue) {
    const queued = queuedByUser.get(userId) ?? 0;
    const queuedText = queued > 0 ? `${queued} candidature(s) prête(s) à valider : ${env.baseUrl}/queue\n\n` : '';
    const lines = items
      .map(
        (i) =>
          `- ${i.title}${i.company ? ` — ${i.company}` : ''} (recherche « ${i.searchLabel} »)\n  ${env.baseUrl}/offers/${i.offerId}`,
      )
      .join('\n\n');
    try {
      await sendMail({
        to: email,
        subject: `JobSearch : ${items.length} nouvelle(s) offre(s) pour vous`,
        text: `Bonjour ${name},\n\n${queuedText}De nouvelles offres correspondent à vos recherches sauvegardées :\n\n${lines}\n\n— JobSearch`,
        html: renderEmail({
          heading: `${items.length} nouvelle(s) offre(s) pour vous`,
          intro: `Bonjour ${name}, de nouvelles offres correspondent à vos recherches sauvegardées :`,
          blocks: items.map((i) => ({
            title: i.title,
            subtitle: `${i.company ? i.company + ' · ' : ''}recherche « ${i.searchLabel} »`,
            url: `${env.baseUrl}/offers/${i.offerId}`,
          })),
          button:
            queued > 0
              ? { label: `Valider mes ${queued} candidature(s) prête(s)`, url: `${env.baseUrl}/queue` }
              : { label: 'Voir toutes les offres', url: `${env.baseUrl}/offers` },
        }),
      });
    } catch (err) {
      console.error(`[alerts] envoi de l'email récapitulatif à ${email} en échec :`, err);
    }
  }
  // Candidatures spontanées restées en attente (serveur web redémarré, etc.).
  const prepared = await processProspects().catch((err) => {
    console.error('[alerts] préparation des candidatures spontanées en échec :', err);
    return 0;
  });
  if (prepared > 0) console.log(`[alerts] ${prepared} candidature(s) spontanée(s) traitée(s)`);
  console.log('[alerts] terminé.');
}
