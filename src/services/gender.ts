/**
 * Accord des formes inclusives d'une lettre selon le genre du candidat :
 * « heureux(se) », « ravi(e) », « motivé·e·s », « directeur(rice) »…
 * Sans genre renseigné, le texte reste tel quel.
 */
export type Gender = 'M' | 'F';

/** Forme féminine d'un mot à partir de sa base masculine et du suffixe noté. */
function feminine(base: string, suffix: string): string {
  const s = suffix.toLowerCase();
  if (s === 'se' && /x$/i.test(base)) return base.slice(0, -1) + suffix; // heureux → heureuse
  if (s === 'se' && /eur$/i.test(base)) return base.slice(0, -1) + suffix; // travailleur → travailleuse
  if (s === 've' && /f$/i.test(base)) return base.slice(0, -1) + suffix; // actif → active
  if ((s === 'rice' || s === 'trice') && /teur$/i.test(base)) return base.slice(0, -(s === 'rice' ? 3 : 4)) + suffix; // directeur → directrice
  if (s === 'ère' && /er$/i.test(base)) return base.slice(0, -2) + suffix; // premier → première
  if (s === 'le' && /l$/i.test(base)) return base + 'le'; // professionnel → professionnelle
  return base + suffix; // ravi → ravie, ancien → ancienne
}

const SUFFIX = '(?:e|se|ve|ne|le|rice|trice|ère)';
// mot(e) mot(e)s mot·e mot·e·s mot.e (le point seul est trop ambigu : on ne le gère pas)
const INCLUSIVE = new RegExp(
  `([A-Za-zÀ-ÖØ-öø-ÿ]+)(?:\\((${SUFFIX})\\)(s?)|[·•](${SUFFIX})(?:[·•]?(s))?)(?![A-Za-zÀ-ÖØ-öø-ÿ])`,
  'giu',
);

export function applyGender(text: string, gender: Gender | null | undefined): string {
  if (gender !== 'M' && gender !== 'F') return text;
  return text.replace(INCLUSIVE, (_m, base: string, s1?: string, pl1?: string, s2?: string, pl2?: string) => {
    const suffix = s1 ?? s2 ?? '';
    const plural = pl1 || pl2 || '';
    const word = gender === 'F' ? feminine(base, suffix) : base;
    // « heureux » reste invariable au pluriel masculin.
    return word + (plural && !(gender === 'M' && /x$/i.test(word)) ? plural : '');
  });
}
