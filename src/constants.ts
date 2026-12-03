export const CONTRACT_TYPES: Record<string, string> = {
  CDI: 'CDI',
  CDD: 'CDD',
  MIS: 'Intérim',
  SAI: 'Saisonnier',
  LIB: 'Profession libérale',
  FRA: 'Franchise',
};

export const EXPERIENCE_LEVELS: Record<string, string> = {
  '1': "Moins d'un an",
  '2': 'De 1 à 3 ans',
  '3': 'Plus de 3 ans',
};

export const APPLICATION_STATUSES: Record<string, string> = {
  envoyee: 'Envoyée',
  relancee: 'Relancée',
  entretien: 'Entretien',
  refusee: 'Refusée',
  acceptee: 'Acceptée',
};

export const DEFAULT_SPONTANEOUS_LETTER = `{{salutation}}

Je me permets de vous adresser ma candidature spontanée pour un poste de {{poste}} au sein de {{entreprise}}.

Votre activité correspond au domaine dans lequel je souhaite évoluer, et je serais heureux(se) de mettre mes compétences au service de votre équipe, que ce soit pour un besoin actuel ou à venir.

Vous trouverez ci-joint mon CV. Je reste à votre disposition pour échanger lors d'un entretien.

Cordialement,
{{nom}}`;

export const DEFAULT_COVER_LETTER = `{{salutation}}

Je me permets de vous adresser ma candidature au poste de {{poste}} au sein de {{entreprise}}.

Vous trouverez ci-joint mon CV détaillant mon parcours et mes compétences. Mon profil correspond aux attentes de ce poste et je serais ravi(e) de pouvoir vous en dire plus lors d'un entretien.

Je reste à votre entière disposition.

Cordialement,
{{nom}}`;
