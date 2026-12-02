import { Router } from 'express';
import { normalize } from '../services/contactFinder';
import { getReferentiel } from '../services/franceTravail';

/** Suggestions pour l'autocomplétion du formulaire de recherche (JSON). */
const router = Router();

export interface Suggestion {
  label: string;
  /** Texte placé dans le champ. */
  value: string;
  /** Petit libellé à droite (« Département », « 69001 »…). */
  hint?: string;
  /** Champs cachés remplis par la suggestion. */
  fields: Record<string, string>;
}

// --- Métiers (référentiel des appellations France Travail) ---------------------

interface IndexedMetier {
  code: string;
  label: string;
  words: string[];
  norm: string;
}

let metierIndex: Promise<IndexedMetier[]> | null = null;

function getMetierIndex(): Promise<IndexedMetier[]> {
  metierIndex ??= getReferentiel('appellations')
    .then((items) =>
      items.map((i) => {
        const norm = normalize(i.libelle);
        return { code: i.code, label: i.libelle, norm, words: norm.split(' ') };
      }),
    )
    .catch((err) => {
      metierIndex = null;
      throw err;
    });
  return metierIndex;
}

router.get('/metiers', async (req, res) => {
  const q = normalize(String(req.query.q ?? ''));
  if (q.length < 2) return res.json([]);
  const tokens = q.split(' ');
  let index: IndexedMetier[];
  try {
    index = await getMetierIndex();
  } catch {
    return res.json([]);
  }
  const matches: { m: IndexedMetier; score: number }[] = [];
  for (const m of index) {
    // Chaque mot tapé doit commencer un mot du libellé (« dev web » → « Développeur web »).
    if (!tokens.every((t) => m.words.some((w) => w.startsWith(t)))) continue;
    const score = (m.norm.startsWith(q) ? 0 : m.words[0].startsWith(tokens[0]) ? 1 : 2) * 1000 + m.label.length;
    matches.push({ m, score });
  }
  matches.sort((a, b) => a.score - b.score);
  const out: Suggestion[] = matches.slice(0, 10).map(({ m }) => ({
    label: m.label,
    value: m.label,
    hint: 'Métier',
    fields: { appellation: m.code },
  }));
  res.json(out);
});

// --- Lieux (geo.api.gouv.fr) ------------------------------------------------------

interface GeoArea {
  nom: string;
  code: string;
}

const GEO = 'https://geo.api.gouv.fr';
let areas: Promise<{ departements: GeoArea[]; regions: GeoArea[] }> | null = null;

function getAreas() {
  areas ??= Promise.all([
    fetch(`${GEO}/departements?fields=nom,code`).then((r) => r.json() as Promise<GeoArea[]>),
    fetch(`${GEO}/regions?fields=nom,code`).then((r) => r.json() as Promise<GeoArea[]>),
  ])
    .then(([departements, regions]) => ({ departements, regions }))
    .catch((err) => {
      areas = null;
      throw err;
    });
  return areas;
}

router.get('/lieux', async (req, res) => {
  const raw = String(req.query.q ?? '').trim();
  const q = normalize(raw);
  if (q.length < 2) return res.json([]);
  const out: Suggestion[] = [];

  try {
    const { departements, regions } = await getAreas();
    for (const d of departements) {
      if (d.code.toLowerCase() === q || normalize(d.nom).startsWith(q)) {
        out.push({
          label: `${d.nom} (${d.code})`,
          value: `${d.nom} (${d.code})`,
          hint: 'Département',
          fields: { lieuType: 'departement', lieuCode: d.code, lieuLabel: `${d.nom} (${d.code})` },
        });
      }
    }
    for (const r of regions) {
      if (normalize(r.nom).startsWith(q)) {
        out.push({ label: r.nom, value: r.nom, hint: 'Région', fields: { lieuType: 'region', lieuCode: r.code, lieuLabel: r.nom } });
      }
    }
  } catch {
    /* départements/régions indisponibles : on propose quand même les communes */
  }

  try {
    const isPostal = /^[0-9]{5}$/.test(raw);
    const qs = new URLSearchParams({ fields: 'nom,code,codesPostaux,codeDepartement', boost: 'population', limit: '8' });
    qs.set(isPostal ? 'codePostal' : 'nom', raw);
    const r = await fetch(`${GEO}/communes?${qs.toString()}`, { signal: AbortSignal.timeout(4000) });
    const communes = r.ok ? ((await r.json()) as (GeoArea & { codesPostaux?: string[]; codeDepartement?: string })[]) : [];
    for (const c of communes) {
      const label = `${c.nom} (${c.codeDepartement ?? c.code.slice(0, 2)})`;
      out.push({
        label,
        value: label,
        hint: isPostal ? raw : c.codesPostaux?.length === 1 ? c.codesPostaux[0] : 'Commune',
        fields: { lieuType: 'commune', lieuCode: c.code, lieuLabel: label },
      });
    }
  } catch {
    /* service indisponible */
  }

  // Communes d'abord quand on tape un nom de ville, départements d'abord pour un code.
  const deptFirst = /^[0-9]{2,3}$|^2[ab]$/.test(q);
  out.sort((a, b) => {
    const rank = (s: Suggestion) => (s.fields.lieuType === 'commune' ? (deptFirst ? 1 : 0) : deptFirst ? 0 : 1);
    return rank(a) - rank(b);
  });
  res.json(out.slice(0, 10));
});

export default router;
