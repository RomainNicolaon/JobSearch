/**
 * Formule d'appel d'une lettre à partir du nom du contact : « Bonjour Monsieur
 * Racouet, » quand le genre est sûr (civilité donnée, ou prénom courant sans
 * ambiguïté), sinon « Madame, Monsieur, ». Un prénom mixte (Camille, Dominique…)
 * ou inconnu ne prend aucun risque.
 */

const MALE = `
aaron abdel abdelkader abdellah abderrahmane abdou abdoulaye adam adel adrien ahmed alain alan alban albert alexandre alexis alfred ali alois alphonse amaury amine anas andre andy anthony antoine antonin antonio armand arnaud arthur augustin aurelien axel aymeric aziz
baptiste barthelemy basile bastien benjamin benoit bernard bertrand bilal blaise boris brahim brice bruno
calvin cedric celestin charles charly christian christophe clement constant corentin cyril cyrille
damien daniel david denis didier dimitri djamel dylan
edgar edmond edouard elias eliott eloi emile emilien emmanuel enzo eric erwan etienne eugene evan
fabien fabrice farid felix ferdinand fernand florent florian francis francisco francois franck frederic
gabriel gael gaetan gaspard gaston gauthier geoffrey georges gerald gerard germain gilbert gilles gregoire gregory guillaume gustave guy
habib hamid hassan hector henri herve hicham hugo hugues
ibrahim idriss ilyes isaac ismael ivan
jacques jean jeremie jeremy jerome joachim joel johan johann jonathan jordan jose joseph josselin jules julien junior justin
kader karim karl kevin kylian
laurent leo leon leonard lilian lionel loic lorenzo louis luc luca lucas lucien ludovic
malik marc marcel marius martin mathias mathieu mathis matteo matthieu maurice max maxence maxime medhi mehdi michael michel mickael mohamed mohammed mourad
nabil nathan nathanael nicolas noah noe norbert
octave olivier omar oscar
pascal patrice patrick paul philippe pierre pierrick
quentin
rachid rafael raoul raphael raymond regis remi remy renaud rene richard robert robin rodolphe rodrigue roger roland romain romuald ronan ruben
said salim samir samuel sebastien serge simon sofiane stephane steve steven sylvain sylvestre
tanguy theo theodore thibault thibaut thierry thomas timothee tom tony tristan
ulysse
valentin valery victor vincent virgile
william willy
xavier
yanis yann yannick yohan yoann younes youssef yves yvon
zacharie
`;

const FEMALE = `
adele adeline adrienne agathe agnes aicha alexandra alexia alice aline alison amandine amelie amina anais anastasia angela angele angelique anne anne-marie annabelle annick annie antoinette ariane armelle audrey aude aurelie aurore axelle
beatrice berengere bernadette blandine brigitte
capucine carine carla carole caroline catherine cecile celia celine chantal charlene charlotte chloe christelle christiane christine claire clara clarisse claudine clemence clementine colette coline coralie corinne cynthia
danielle delphine denise diane dorothee
edith elena eleonore elisa elisabeth elise elodie eloise elsa emilie emma emmanuelle estelle esther eugenie eva eve evelyne
fabienne fanny fatima fatou florence francine francoise frederique
gabrielle genevieve georgette geraldine ghislaine gisele grace gwenaelle
helene henriette hortense
ines ingrid irene isabelle
jacqueline jade jeanne jeannine jennifer jessica joelle josephine josiane juliette julie justine
karima karine katia
laetitia laura laure laurence lea leila lena leonie liliane lina lisa louise lucie lucienne ludivine lydie
madeleine maelle magali manon marceline margaux margot marguerite maria marianne marie marie-claire marie-christine marie-france marielle marine marion marlene marthe martine mathilde maud melanie melissa michele micheline mireille monique morgane muriel myriam
nadege nadia nadine nathalie nelly nicole noemie nora
oceane odette odile olga olivia ophelie
pascale patricia paulette pauline perrine raphaelle rebecca regine renee rose rosine roxane
sabine sabrina salome samia sandra sandrine sara sarah segolene severine sidonie simone solene sonia sophie stephanie suzanne sylvie
tatiana teresa therese tiphaine
valentine valerie vanessa veronique victoire victoria virginie viviane
yasmina yasmine yolande yvette yvonne
zoe
`;

function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

function toSet(list: string): Set<string> {
  return new Set(list.split(/\s+/).filter(Boolean));
}

const MALE_NAMES = toSet(MALE);
const FEMALE_NAMES = toSet(FEMALE);

export type ContactGender = 'M' | 'F';

/** Genre d'un prénom (« Jean-Pierre » → M, « Marie-Claire » → F), ou null si inconnu/mixte. */
export function genderOfFirstName(firstName: string): ContactGender | null {
  const n = normalize(firstName);
  if (!n) return null;
  if (MALE_NAMES.has(n)) return 'M';
  if (FEMALE_NAMES.has(n)) return 'F';
  // Prénom composé : le premier élément décide (Jean-Marie, Marie-Laure).
  const first = n.split('-')[0];
  if (first !== n) {
    if (MALE_NAMES.has(first)) return 'M';
    if (FEMALE_NAMES.has(first)) return 'F';
  }
  return null;
}

const CIVILITY: [RegExp, ContactGender][] = [
  [/^(m|mr|monsieur)\.?$/i, 'M'],
  [/^(mme|madame|mlle|mademoiselle)\.?$/i, 'F'],
];

/** « DUPONT » → « Dupont », « LE GOFF » → « Le Goff », « DE LA FONTAINE » → « de La Fontaine ». */
function properName(s: string): string {
  return s
    .toLowerCase()
    .split(/(\s+|-|'|’)/)
    .map((part, i) => (i > 0 && /^(de|du|des|d)$/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('')
    .replace(/^(De|Du|Des) /, (m) => m.toLowerCase());
}

export interface ParsedContact {
  gender: ContactGender;
  lastName: string;
}

/**
 * Lit « Gilles Racouet », « RACOUET Gilles », « Mme Sophie MARTIN » ou « M. Durand ».
 * Renvoie le genre et le nom de famille, ou null si le genre n'est pas sûr.
 */
export function parseContactName(full: string | null | undefined): ParsedContact | null {
  if (!full) return null;
  const tokens = full
    .replace(/[,;()]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return null;

  // Civilité explicite : elle prime sur le prénom.
  for (const [re, gender] of CIVILITY) {
    if (re.test(tokens[0])) {
      const rest = tokens.slice(1);
      if (rest.length === 0) return null;
      // « Mme Sophie Martin » : on enlève le prénom s'il est reconnu.
      const lastName = rest.length > 1 && genderOfFirstName(rest[0]) ? rest.slice(1) : rest;
      return { gender, lastName: properName(lastName.join(' ')) };
    }
  }
  if (tokens.length < 2) return null;

  // Nom écrit en majuscules et prénom en minuscules (« MARTIN Paul », « Paul MARTIN ») :
  // la casse tranche, même quand le nom est aussi un prénom (Martin, Bernard, Thomas…).
  const isUpper = (t: string) => t.length > 1 && t === t.toUpperCase() && t !== t.toLowerCase();
  const upper = tokens.filter(isUpper);
  const mixed = tokens.filter((t) => !isUpper(t));
  if (upper.length > 0 && mixed.length > 0) {
    const gender = genderOfFirstName(mixed[0]);
    return gender ? { gender, lastName: properName(upper.join(' ')) } : null;
  }

  // Sinon « Prénom Nom » d'abord, puis « Nom Prénom » (format fréquent des annuaires).
  const g1 = genderOfFirstName(tokens[0]);
  if (g1) return { gender: g1, lastName: properName(tokens.slice(1).join(' ')) };
  const g2 = genderOfFirstName(tokens[tokens.length - 1]);
  if (g2) return { gender: g2, lastName: properName(tokens.slice(0, -1).join(' ')) };
  return null;
}

/** « Bonjour Monsieur Racouet, » ou, si le genre n'est pas sûr, « Madame, Monsieur, ». */
export function salutationFor(contactName: string | null | undefined): string {
  const parsed = parseContactName(contactName);
  if (!parsed || !parsed.lastName) return 'Madame, Monsieur,';
  return `Bonjour ${parsed.gender === 'M' ? 'Monsieur' : 'Madame'} ${parsed.lastName},`;
}
