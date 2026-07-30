import type { RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import { env } from '../config/env';
import type { FtOffer, SavedSearchRow } from '../types';
import { searchOffers } from './franceTravail';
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

/**
 * Exécute toutes les recherches sauvegardées avec alertes activées :
 * crée les notifications in-app et envoie un email récapitulatif par utilisateur.
 * La table alerted_offers évite les doublons entre deux exécutions.
 */
export async function runAlerts(): Promise<void> {
  console.log('[alerts] démarrage…');
  const [searches] = await pool.query<SearchWithUser[]>(
    `SELECT s.*, u.email AS user_email, u.name AS user_name
     FROM saved_searches s
     JOIN users u ON u.id = s.user_id
     WHERE s.alerts_enabled = 1`,
  );

  const emailQueue = new Map<number, { email: string; name: string; items: AlertItem[] }>();

  for (const s of searches) {
    let offers: FtOffer[];
    try {
      ({ offers } = await searchOffers({
        keywords: s.keywords ?? undefined,
        contractType: s.contract_type ?? undefined,
        experience: s.experience ?? undefined,
        department: s.location ?? undefined,
        publishedSince: 3,
        pageSize: 50,
      }));
    } catch (err) {
      console.error(`[alerts] recherche #${s.id} (« ${s.label} ») en échec :`, err);
      continue;
    }
    if (offers.length === 0) continue;

    const ids = offers.map((o) => o.id);
    const [seenRows] = await pool.query<RowDataPacket[]>(
      'SELECT offer_id FROM alerted_offers WHERE search_id = ? AND offer_id IN (?)',
      [s.id, ids],
    );
    const seen = new Set(seenRows.map((r) => r.offer_id as string));
    const fresh = offers.filter((o) => !seen.has(o.id));

    for (const o of fresh) {
      await pool.query('INSERT IGNORE INTO alerted_offers (search_id, offer_id) VALUES (?, ?)', [s.id, o.id]);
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
  }

  for (const { email, name, items } of emailQueue.values()) {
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
        text: `Bonjour ${name},\n\nDe nouvelles offres correspondent à vos recherches sauvegardées :\n\n${lines}\n\n— JobSearch`,
        html: renderEmail({
          heading: `${items.length} nouvelle(s) offre(s) pour vous`,
          intro: `Bonjour ${name}, de nouvelles offres correspondent à vos recherches sauvegardées :`,
          blocks: items.map((i) => ({
            title: i.title,
            subtitle: `${i.company ? i.company + ' · ' : ''}recherche « ${i.searchLabel} »`,
            url: `${env.baseUrl}/offers/${i.offerId}`,
          })),
          button: { label: 'Voir toutes les offres', url: `${env.baseUrl}/offers` },
        }),
      });
    } catch (err) {
      console.error(`[alerts] envoi de l'email récapitulatif à ${email} en échec :`, err);
    }
  }
  console.log('[alerts] terminé.');
}
