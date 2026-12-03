/**
 * Recherche gratuite d'un contact dans une entreprise, sans API payante :
 *  1. registre officiel (API Recherche d'entreprises) : SIREN, ville, dirigeants ;
 *  2. site web : URL de l'offre, sinon recherche Bing, sinon domaines devinés —
 *     un candidat n'est retenu que si le site mentionne le SIREN ou le nom ;
 *  3. emails publiés sur le site (accueil, contact, mentions légales, recrutement…) ;
 *  4. à défaut, adresse devinée d'un dirigeant (prenom.nom@domaine, ou le format
 *     observé sur le site), uniquement si le domaine reçoit des emails (MX).
 */
import dns from 'dns/promises';
import net from 'net';
import type { FtOffer } from '../types';

export type ContactCategory = 'tech' | 'hr';

export interface FreeContact {
  email: string;
  firstName: string | null;
  lastName: string | null;
  position: string | null;
  confidence: number;
  source: 'site' | 'devine';
}

export interface FreeLookupResult {
  domain: string | null;
  contact: FreeContact | null;
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const PAGE_TIMEOUT_MS = 7000;
const MAX_PAGE_BYTES = 1_500_000;
const MAX_PAGES_PER_SITE = 9;
/** Durée maximale d'une recherche de contact (le bouton de la page offre attend la réponse). */
const LOOKUP_BUDGET_MS = 25_000;

// --- Utilitaires texte ---------------------------------------------------------

export function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const LEGAL_FORMS = /\b(sas|sasu|sarl|eurl|sa|sci|snc|scop|selarl|groupe|group|france|societe|ste|ets|etablissements)\b/g;

/** Mots trop courants pour identifier une entreprise à eux seuls. */
const GENERIC_WORDS = new Set(
  (
    'services service solutions solution conseil consulting technologies technology tech informatique digital ' +
    'industries industrie international systems systemes ingenierie engineering partners partenaires dev ' +
    'developpement software logiciels data cloud web agence groupe holding gestion management center centre ' +
    'lyon paris nord sud est ouest marseille toulouse lille bordeaux nantes rennes nice strasbourg ' +
    'des les une pour and the hopital hopitaux clinique association'
  ).split(' '),
);

/** Mots significatifs d'un nom d'entreprise (sans forme juridique). */
function nameTokens(name: string): string[] {
  return normalize(name).replace(LEGAL_FORMS, ' ').split(' ').filter((t) => t.length >= 3);
}

/** Mots distinctifs (hors mots génériques) : au moins l'un doit figurer dans le domaine. */
function distinctiveTokens(name: string): string[] {
  return nameTokens(name).filter((t) => !GENERIC_WORDS.has(t));
}

function slugs(name: string): string[] {
  const tokens = normalize(name).replace(LEGAL_FORMS, ' ').split(' ').filter(Boolean);
  if (tokens.length === 0) return [];
  const joined = tokens.join('');
  const dashed = tokens.join('-');
  const set = new Set([joined, dashed, tokens[0]]);
  return [...set].filter((s) => s.length >= 3 && s.length <= 40);
}

// --- HTTP prudent (pas d'adresses internes) -------------------------------------

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  return v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('::ffff:127.');
}

export async function hostIsPublic(host: string): Promise<boolean> {
  try {
    const addrs = await dns.lookup(host, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch {
    return false;
  }
}

interface Page {
  url: string;
  html: string;
}

async function fetchPage(url: string, deadline = Infinity): Promise<Page | null> {
  const remaining = deadline - Date.now();
  if (remaining < 500) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !(await hostIsPublic(parsed.hostname))) return null;
  try {
    const res = await fetch(parsed, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'fr-FR,fr;q=0.9' },
      redirect: 'follow',
      signal: AbortSignal.timeout(Math.min(PAGE_TIMEOUT_MS, remaining)),
    });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('html')) return null;
    const finalHost = new URL(res.url).hostname;
    if (finalHost !== parsed.hostname && !(await hostIsPublic(finalHost))) return null;
    const buf = await res.arrayBuffer();
    return { url: res.url, html: new TextDecoder('utf-8').decode(buf.slice(0, MAX_PAGE_BYTES)) };
  } catch {
    return null;
  }
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#64;|&commat;/g, '@')
    .replace(/\s+/g, ' ');
}

/** Domaine racine d'un hôte (www.exemple.fr -> exemple.fr). */
export function rootDomain(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, '').split('.');
  if (parts.length > 2 && /^(co|com|org|gouv|asso|net)$/.test(parts[parts.length - 2])) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}

// --- 1. Registre officiel ---------------------------------------------------------

interface Dirigeant {
  firstName: string;
  lastName: string;
  role: string;
}

interface CompanyInfo {
  siren: string | null;
  names: string[];
  city: string | null;
  dirigeants: Dirigeant[];
  /** Grande entreprise ou ETI : deviner l'adresse du président n'a pas de sens. */
  large: boolean;
}

const ROLE_PRIORITY = /(president|gerant|directeur general|dirigeant)/;

async function lookupRegistry(name: string, postalCode?: string, siren?: string): Promise<CompanyInfo> {
  // « EDITION DE LOGICIELS (EDILOGIC) » : le sigle entre parenthèses est aussi un nom.
  const inParens = [...name.matchAll(/\(([^)]+)\)/g)].map((m) => m[1].trim());
  const baseName = name.replace(/\([^)]*\)/g, ' ').trim();
  name = baseName || name;
  const empty: CompanyInfo = { siren: null, names: [name, ...inParens], city: null, dirigeants: [], large: false };
  try {
    // SIREN connu (prospection) : recherche exacte, sinon par nom.
    const qs = new URLSearchParams({ q: siren ?? name, per_page: '5' });
    const res = await fetch(`https://recherche-entreprises.api.gouv.fr/search?${qs.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    });
    if (!res.ok) return empty;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = (await res.json()) as { results?: any[] };
    const results = (data.results ?? []).filter((r) => r.etat_administratif !== 'F');
    if (results.length === 0) return empty;
    const dept = postalCode?.slice(0, 2);
    const wanted = normalize(name);
    // Préférence : même nom exact, puis même département (siège ou établissement), puis le premier.
    const scored = results.map((r) => {
      let s = 0;
      if (normalize(r.nom_complet ?? '') === wanted || normalize(r.nom_raison_sociale ?? '') === wanted) s += 2;
      const depts = [r.siege?.departement, ...(r.matching_etablissements ?? []).map((e: { code_postal?: string }) => e.code_postal?.slice(0, 2))];
      if (dept && depts.includes(dept)) s += 1;
      return { r, s };
    });
    const best = scored.sort((a, b) => b.s - a.s)[0].r;
    const dirigeants: Dirigeant[] = (best.dirigeants ?? [])
      .filter((d: { type_dirigeant?: string; nom?: string; prenoms?: string }) => d.type_dirigeant === 'personne physique' && d.nom && d.prenoms)
      .map((d: { nom: string; prenoms: string; qualite?: string }) => ({
        firstName: d.prenoms.split(/[\s,]+/)[0],
        lastName: d.nom,
        role: d.qualite ?? 'Dirigeant',
      }))
      .sort((a: Dirigeant, b: Dirigeant) => Number(ROLE_PRIORITY.test(normalize(b.role))) - Number(ROLE_PRIORITY.test(normalize(a.role))));
    const names = [name, ...inParens, best.nom_complet, best.nom_raison_sociale, best.sigle, best.siege?.nom_commercial, ...(best.siege?.liste_enseignes ?? [])]
      .filter((n): n is string => typeof n === 'string' && n.trim().length > 1);
    return {
      siren: best.siren ?? null,
      names: [...new Set(names)],
      city: best.siege?.libelle_commune ?? null,
      dirigeants,
      large: ['GE', 'ETI'].includes(best.categorie_entreprise),
    };
  } catch {
    return empty;
  }
}

// --- 2. Site web -------------------------------------------------------------------

/** Domaines qui ne sont jamais le site d'une entreprise (réseaux, annuaires, jobboards…). */
const BLOCKED_DOMAINS = new Set(
  (
    'linkedin.com facebook.com instagram.com twitter.com x.com youtube.com tiktok.com pinterest.com wikipedia.org ' +
    'indeed.com indeed.fr welcometothejungle.com hellowork.com francetravail.fr pole-emploi.fr apec.fr monster.fr ' +
    'glassdoor.fr glassdoor.com jobteaser.com meteojob.com regionsjob.com cadremploi.fr keljob.com jobijoba.com ' +
    'societe.com pappers.fr infogreffe.fr verif.com manageo.fr annuaire-entreprises.data.gouv.fr data.gouv.fr ' +
    'pagesjaunes.fr kompass.com corporama.com b-reputation.com societeinfo.com entreprises.lefigaro.fr ' +
    'google.com google.fr bing.com microsoft.com apple.com amazon.fr amazon.com leboncoin.fr mappy.com ' +
    'larousse.fr lerobert.com wiktionary.org veepee.fr tripadvisor.fr yelp.fr trustpilot.com lefigaro.fr ' +
    'ouest-france.fr lesechos.fr bfmtv.com uefa.com github.com medium.com'
  ).split(' '),
);

function candidateFromUrl(raw: string): string | null {
  try {
    const host = new URL(raw.startsWith('http') ? raw : `https://${raw}`).hostname;
    const root = rootDomain(host);
    return BLOCKED_DOMAINS.has(root) || !root.includes('.') ? null : root;
  } catch {
    return null;
  }
}

async function bingCandidates(query: string, deadline: number): Promise<string[]> {
  const page = await fetchPage(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=fr&cc=FR`, deadline);
  if (!page) return [];
  const cites = [...page.html.matchAll(/<cite[^>]*>([^<]+)<\/cite>/g)].map((m) => htmlToText(m[1]).split(' ')[0]);
  return cites.map(candidateFromUrl).filter((d): d is string => Boolean(d));
}

interface VerifiedSite {
  domain: string;
  base: string;
  pages: Page[];
  score: number;
}

/** Charge l'accueil et note la correspondance avec l'entreprise (SIREN = certitude). */
/** Mots tolérés dans un domaine en plus du nom (groupe-acme.fr, acme-france.com…). */
const DOMAIN_FILLERS = ['groupe', 'group', 'france', 'fr', 'officiel', 'sas', 'sa', 'hq', 'the', 'le', 'la', 'les'];

async function verifySite(domain: string, info: CompanyInfo, deadline: number, fromSearch: boolean): Promise<VerifiedSite | null> {
  let home: Page | null = null;
  for (const base of [`https://${domain}/`, `https://www.${domain}/`, `http://${domain}/`]) {
    home = await fetchPage(base, deadline);
    if (home) break;
  }
  if (!home) return null;
  const text = normalize(htmlToText(home.html));
  const compact = text.replace(/ /g, '');
  const root = rootDomain(new URL(home.url).hostname);
  const rootLabel = root.split('.')[0].replace(/-/g, '');
  let score = 0;
  if (info.siren && compact.includes(info.siren)) score += 100;
  // Sans SIREN : les mots distinctifs du nom doivent figurer sur la page ET dans le domaine
  // (un mot seul doit faire au moins 5 lettres), sauf domaine identique au nom complet
  // (ex. md2industries.com). Écarte les homonymes.
  for (const n of info.names) {
    const tokens = nameTokens(n);
    const distinctive = distinctiveTokens(n);
    if (tokens.length === 0 || distinctive.length === 0) continue;
    const fullSlug = normalize(n).replace(LEGAL_FORMS, ' ').replace(/ /g, '');
    const exactDomain = fullSlug.length >= 6 && rootLabel === fullSlug;
    // Sigle court (ldc.fr) : seulement s'il est proposé par le moteur de recherche.
    const shortExact = fromSearch && distinctive.length >= 1 && rootLabel === distinctive[0];
    if (!exactDomain && !shortExact && distinctive.length === 1 && distinctive[0].length < 5) continue;
    // Le domaine ne doit contenir (presque) que des mots du nom : écarte edition999.info, etc.
    let leftover = rootLabel;
    for (const t of [...normalize(n).split(' '), ...DOMAIN_FILLERS].sort((a, b) => b.length - a.length)) {
      if (t.length >= 2) leftover = leftover.replace(t, '');
    }
    // Sigle court : le nom complet (mots génériques compris) doit être sur la page.
    const inPage = (shortExact ? tokens : distinctive).every((t) => text.includes(t));
    const inDomain =
      exactDomain || shortExact || (leftover.length <= 2 && distinctive.some((t) => t.length >= 4 && rootLabel.includes(t)));
    if (inPage && inDomain) {
      const s = shortExact && !exactDomain ? 60 : 60 + Math.min(20, distinctive.join('').length) + (exactDomain ? 15 : 0);
      score = Math.max(score, s);
    }
  }
  return score >= 60 ? { domain: root, base: new URL(home.url).origin, pages: [home], score } : null;
}

async function findSite(offer: FtOffer, info: CompanyInfo, deadline: number): Promise<VerifiedSite | null> {
  const candidates: string[] = [];
  const add = (d: string | null) => {
    if (d && !candidates.includes(d)) candidates.push(d);
  };
  add(offer.entreprise?.url ? candidateFromUrl(offer.entreprise.url) : null);
  for (const m of (offer.description ?? '').matchAll(/\b(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+\.(?:fr|com|io|eu|net|org|tech|co))\b/gi)) {
    add(candidateFromUrl(m[0]));
  }
  const query = [info.names[0], info.city].filter(Boolean).join(' ');
  const fromSearch = new Set((await bingCandidates(query, deadline)).slice(0, 6));
  for (const d of fromSearch) add(d);
  for (const n of info.names.slice(0, 4)) for (const s of slugs(n)) for (const tld of ['fr', 'com']) add(`${s}.${tld}`);

  let best: VerifiedSite | null = null;
  for (const d of candidates.slice(0, 10)) {
    if (Date.now() > deadline) break;
    const site = await verifySite(d, info, deadline, fromSearch.has(d));
    if (site && (!best || site.score > best.score)) best = site;
    if (best && best.score >= 100) break; // SIREN trouvé : inutile de continuer
  }
  if (best && info.siren && best.score < 100) {
    // Confirmation par les mentions légales, souvent seules à citer le SIREN.
    const legal = await fetchPage(`${best.base}/mentions-legales`, deadline);
    if (legal) {
      best.pages.push(legal);
      if (normalize(htmlToText(legal.html)).replace(/ /g, '').includes(info.siren)) best.score += 100;
    }
  }
  return best;
}

// --- 3. Emails publiés sur le site ---------------------------------------------------

const PAGE_HINT = /contact|mention|legal|recrut|carriere|career|job|emploi|rejoindre|join|equipe|team|a-propos|about|qui-sommes/i;
const DEFAULT_PATHS = ['/contact', '/nous-contacter', '/mentions-legales', '/recrutement', '/carrieres', '/careers', '/nous-rejoindre', '/equipe', '/a-propos'];

function decodeCfEmail(hex: string): string {
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

function extractEmails(html: string): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(/data-cfemail="([0-9a-f]+)"/gi)) found.add(decodeCfEmail(m[1]));
  for (const m of html.matchAll(/mailto:([^"'?>\s]+)/gi)) found.add(decodeURIComponent(m[1]));
  const text = htmlToText(html)
    .replace(/\s*[[(]\s*(at|arobase)\s*[\])]\s*/gi, '@')
    .replace(/\s+arobase\s+/gi, '@')
    .replace(/\s*[[(]\s*(dot|point)\s*[\])]\s*/gi, '.');
  for (const m of text.matchAll(/[a-z0-9][a-z0-9._%+-]*@[a-z0-9.-]+\.[a-z]{2,}/gi)) found.add(m[0]);
  return [...found]
    .map((e) => e.trim().toLowerCase().replace(/[.,;:]+$/, ''))
    .filter((e) => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e) && !/\.(png|jpe?g|gif|svg|webp)$/.test(e));
}

async function crawlEmails(site: VerifiedSite, deadline: number): Promise<{ email: string; page: string }[]> {
  const pages = [...site.pages];
  const seen = new Set(pages.map((p) => p.url.replace(/\/$/, '')));
  const queue: string[] = [];
  for (const m of pages[0].html.matchAll(/href="([^"#]+)"/gi)) {
    try {
      const u = new URL(m[1], site.base);
      if (rootDomain(u.hostname) === site.domain && PAGE_HINT.test(u.pathname)) queue.push(u.href);
    } catch {
      /* lien invalide */
    }
  }
  for (const p of DEFAULT_PATHS) queue.push(site.base + p);
  for (const url of queue) {
    if (pages.length >= MAX_PAGES_PER_SITE) break;
    const key = url.replace(/\/$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    const page = await fetchPage(url, deadline);
    if (page) pages.push(page);
  }
  const out: { email: string; page: string }[] = [];
  for (const p of pages) for (const email of extractEmails(p.html)) if (!out.some((o) => o.email === email)) out.push({ email, page: p.url });
  return out;
}

const RECRUIT_LOCAL = /^(recrutement|recrute|recruitment|recruiting|rh|hr|drh|jobs?|careers?|carrieres?|emploi|candidatures?|talents?|join|rejoindre)/;
const TECH_LOCAL = /^(cto|tech|dev|it|dsi|informatique|engineering)/;
const GENERAL_LOCAL = /^(contact|info|infos|bonjour|hello|accueil|direction|agence|secretariat)/;
const BAD_LOCAL = /^(no-?reply|ne-?pas-?repondre|dpo|rgpd|gdpr|privacy|donnees|compta|comptabilite|facturation|factures?|invoice|sav|support|abuse|postmaster|webmaster|admin|presse|press|newsletter|commande|order)/;

function rankEmail(email: string, page: string, category: ContactCategory, domain: string): number {
  const [local, host] = email.split('@');
  if (rootDomain(host) !== domain) return -1;
  if (BAD_LOCAL.test(local)) return 5;
  let s = 30;
  if (RECRUIT_LOCAL.test(local)) s = category === 'hr' ? 95 : 85;
  else if (category === 'tech' && TECH_LOCAL.test(local)) s = 95;
  else if (GENERAL_LOCAL.test(local)) s = 50;
  else if (/^[a-z]+[._-][a-z]+$/.test(local)) s = 60; // adresse nominative
  if (/recrut|carriere|career|job|emploi|rejoindre/i.test(page)) s += 10;
  return s;
}

// --- 4. Adresse devinée d'un dirigeant ------------------------------------------------

type Pattern = (first: string, last: string) => string;

const PATTERNS: Record<string, Pattern> = {
  'prenom.nom': (f, l) => `${f}.${l}`,
  'p.nom': (f, l) => `${f[0]}.${l}`,
  pnom: (f, l) => `${f[0]}${l}`,
  prenom: (f) => f,
  'prenom-nom': (f, l) => `${f}-${l}`,
  prenomnom: (f, l) => `${f}${l}`,
  'nom.prenom': (f, l) => `${l}.${f}`,
};

const emailPart = (s: string) => normalize(s).replace(/ /g, '');

/** Format d'adresse de l'entreprise, déduit d'une adresse nominative trouvée sur le site. */
function inferPattern(emails: string[], dirigeants: Dirigeant[]): Pattern {
  for (const e of emails) {
    const local = e.split('@')[0];
    for (const d of dirigeants) {
      const f = emailPart(d.firstName);
      const l = emailPart(d.lastName);
      for (const p of Object.values(PATTERNS)) if (p(f, l) === local) return p;
    }
    if (/^[a-z]+\.[a-z]+$/.test(local)) return PATTERNS['prenom.nom'];
    if (/^[a-z]\.[a-z]+$/.test(local)) return PATTERNS['p.nom'];
  }
  return PATTERNS['prenom.nom'];
}

async function hasMx(domain: string): Promise<boolean> {
  try {
    return (await dns.resolveMx(domain)).length > 0;
  } catch {
    return false;
  }
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase());
}

// --- Point d'entrée -----------------------------------------------------------------

export async function findFreeContact(offer: FtOffer, category: ContactCategory): Promise<FreeLookupResult> {
  const name = offer.entreprise?.nom?.trim();
  if (!name) return { domain: null, contact: null };

  const deadline = Date.now() + LOOKUP_BUDGET_MS;
  const info = await lookupRegistry(name, offer.lieuTravail?.codePostal, offer.siren);
  const site = await findSite(offer, info, deadline);
  if (!site) return { domain: null, contact: null };

  const found = await crawlEmails(site, deadline);
  const ranked = found
    .map((f) => ({ ...f, score: rankEmail(f.email, f.page, category, site.domain) }))
    .filter((f) => f.score >= 20)
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];

  // Adresse dédiée au recrutement (ou tech) publiée : on la prend.
  if (best && best.score >= 85) {
    return {
      domain: site.domain,
      contact: { email: best.email, firstName: null, lastName: null, position: 'Adresse publiée sur le site', confidence: Math.min(95, best.score), source: 'site' },
    };
  }

  // Poste tech, ou rien de mieux qu'une adresse générale : dirigeant, adresse devinée.
  const boss = info.large ? undefined : info.dirigeants[0];
  const preferBoss = boss && (category === 'tech' || !best || best.score < 50);
  if (preferBoss && (await hasMx(site.domain))) {
    const pattern = inferPattern(found.map((f) => f.email), info.dirigeants);
    const local = pattern(emailPart(boss.firstName), emailPart(boss.lastName));
    if (local) {
      return {
        domain: site.domain,
        contact: {
          email: `${local}@${site.domain}`,
          firstName: titleCase(boss.firstName),
          lastName: titleCase(boss.lastName),
          position: `${boss.role} (registre des entreprises) — adresse devinée`,
          confidence: site.score >= 100 ? 40 : 25,
          source: 'devine',
        },
      };
    }
  }

  if (best) {
    return {
      domain: site.domain,
      contact: { email: best.email, firstName: null, lastName: null, position: 'Adresse publiée sur le site', confidence: Math.min(80, best.score), source: 'site' },
    };
  }
  return { domain: site.domain, contact: null };
}
