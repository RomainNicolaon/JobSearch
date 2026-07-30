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

export interface SearchParams {
  keywords?: string;
  contractType?: string;
  experience?: string;
  department?: string;
  publishedSince?: number;
  page?: number;
  pageSize?: number;
}

export interface SearchResult {
  offers: FtOffer[];
  total: number;
}

export async function searchOffers(params: SearchParams): Promise<SearchResult> {
  const token = await getToken();
  const page = params.page ?? 0;
  const pageSize = params.pageSize ?? 20;

  const qs = new URLSearchParams();
  if (params.keywords) qs.set('motsCles', params.keywords);
  if (params.contractType) qs.set('typeContrat', params.contractType);
  if (params.experience) qs.set('experience', params.experience);
  if (params.department) qs.set('departement', params.department);
  if (params.publishedSince) qs.set('publieeDepuis', String(params.publishedSince));
  qs.set('range', `${page * pageSize}-${page * pageSize + pageSize - 1}`);

  const res = await fetch(`${API_BASE}/offres/search?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (res.status === 204) return { offers: [], total: 0 };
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

/**
 * Filtre indicatif : l'API FT ne permet pas de filtrer par salaire.
 * On tente d'interpréter le libellé (« Annuel de 35 000 € », « Mensuel de 2 500 € »...).
 * Les offres sans salaire interprétable sont conservées.
 */
export function matchesSalary(offer: FtOffer, salaryMinAnnual: number): boolean {
  const label = offer.salaire?.libelle;
  if (!label) return true;
  const normalized = label.replace(/\s/g, ' ');
  const matches = normalized.match(/\d[\d ]*(?:[.,]\d+)?/g);
  if (!matches) return true;
  const amounts = matches
    .map((m) => parseFloat(m.replace(/ /g, '').replace(',', '.')))
    .filter((n) => !Number.isNaN(n) && n > 0);
  if (amounts.length === 0) return true;
  let annual = Math.max(...amounts);
  if (/mensuel/i.test(normalized)) annual *= 12;
  else if (/horaire/i.test(normalized)) annual *= 35 * 52;
  return annual >= salaryMinAnnual;
}
