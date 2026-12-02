import { env } from '../config/env';
import { AppError, FtOffer } from '../types';

const TOKEN_URL = 'https://entreprise.francetravail.fr/connexion/oauth2/access_token?realm=%2Fpartenaire';
const API_BASE = 'https://api.francetravail.io/partenaire/offresdemploi/v2';

let cachedToken: { value: string; expiresAt: number } | null = null;

async function getToken(): Promise<string> {
  if (!env.ft.clientId || !env.ft.clientSecret) {
    throw new AppError(
      'API France Travail non configurée : renseignez FT_CLIENT_ID et FT_CLIENT_SECRET dans le fichier .env.',
    );
  }
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.value;
  }
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.ft.clientId,
      client_secret: env.ft.clientSecret,
      scope: 'api_offresdemploiv2 o2dsoffre',
    }),
  });
  if (!res.ok) {
    throw new Error(`Authentification France Travail refusée (${res.status}) : ${await res.text()}`);
  }
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return cachedToken.value;
}

export interface SearchResult {
  offers: FtOffer[];
  total: number;
}

/**
 * Recherche d'offres. apiParams : paramètres de l'API France Travail déjà validés
 * (voir searchCriteria.ts) ; page et pageSize sont convertis en plage « range ».
 */
export async function searchOffers(apiParams: Record<string, string>, page = 0, pageSize = 20): Promise<SearchResult> {
  const token = await getToken();
  const qs = new URLSearchParams(apiParams);
  qs.set('range', `${page * pageSize}-${page * pageSize + pageSize - 1}`);

  const res = await fetch(`${API_BASE}/offres/search?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (res.status === 204) return { offers: [], total: 0 };
  if (res.status === 400) {
    const detail = await res.text();
    console.error('[ft] critères refusés :', qs.toString(), detail);
    throw new AppError('France Travail refuse cette combinaison de critères. Simplifiez la recherche et réessayez.');
  }
  if (!res.ok && res.status !== 206) {
    throw new Error(`API France Travail : erreur ${res.status} lors de la recherche — ${await res.text()}`);
  }
  // Content-Range: "offres 0-19/1234"
  const contentRange = res.headers.get('Content-Range');
  const total = contentRange ? Number(contentRange.split('/')[1]) || 0 : 0;
  const data = (await res.json()) as { resultats?: FtOffer[] };
  return { offers: data.resultats ?? [], total };
}

export async function getOffer(id: string): Promise<FtOffer | null> {
  const token = await getToken();
  const res = await fetch(`${API_BASE}/offres/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (res.status === 204 || res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`API France Travail : erreur ${res.status} sur le détail de l'offre.`);
  }
  return (await res.json()) as FtOffer;
}

export interface RefItem {
  code: string;
  libelle: string;
}

const REF_TTL_MS = 24 * 60 * 60 * 1000;
const refCache = new Map<string, { at: number; items: Promise<RefItem[]> }>();

/** Référentiel France Travail (appellations, secteursActivites…), gardé 24 h en mémoire. */
export function getReferentiel(name: 'appellations' | 'secteursActivites' | 'niveauxFormations'): Promise<RefItem[]> {
  const cached = refCache.get(name);
  if (cached && Date.now() - cached.at < REF_TTL_MS) return cached.items;
  const items = (async () => {
    const token = await getToken();
    const res = await fetch(`${API_BASE}/referentiel/${name}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`API France Travail : référentiel ${name} indisponible (${res.status}).`);
    return (await res.json()) as RefItem[];
  })();
  refCache.set(name, { at: Date.now(), items });
  items.catch(() => refCache.delete(name)); // réessayer au prochain appel
  return items;
}
